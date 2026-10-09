import type { BranchCommit, MainGuard } from "../github/main-guard.js";
import type { PullRequestFinder } from "../github/pulls.js";
import type { Task } from "../github/task.js";
import type { AgentResult, AgentRunner } from "../orchestrator/agent.js";
import type { CommandResult } from "../system/command.js";
import { parseClaudeOutput, type AgentUsage } from "./claude-output.js";
import { classifyClaudeFailure, FAILURE_HINTS } from "./failures.js";
import type { Mirror } from "./mirror.js";
import { AGENT_GIT_IDENTITY, agentBranch, buildClaudeCommand, type PromptContext } from "./prompts.js";
import type { SbxClient } from "./sbx.js";

export interface SandboxAgentOptions {
  owner: string;
  repo: string;
  base: string;
  maxTurns: number;
  timeoutMs: number;
  /** Conserva el sandbox al terminar, para depurar. */
  keepSandbox: boolean;
  /** Token fine-grained del agente; se inyecta por el proxy de sbx, limitado al sandbox. */
  sandboxToken: string;
}

export interface SandboxAgentDeps {
  sbx: SbxClient;
  syncMirror(): Promise<Mirror>;
  pulls: PullRequestFinder;
  modelFor(task: Task): string;
  /** Capa 3: detecta commits del agente en la rama base. */
  mainGuard: MainGuard;
  log(message: string): void;
}

/** Ruta de TASK.md dentro del sandbox: fuera del repositorio, para que no acabe en un commit. */
const REMOTE_TASK_FILE = "/home/agent/task/TASK.md";

/** Agente real: Claude Code en un Docker Sandbox (clone mode) que entrega un PR. */
export function createSandboxAgent(deps: SandboxAgentDeps, options: SandboxAgentOptions): AgentRunner {
  const { sbx, log } = deps;

  return {
    async run({ task, taskFile }) {
      await sbx.checkReady();
      const mirror = await deps.syncMirror();
      log(`#${task.number}: copia espejo en ${mirror.headSha.slice(0, 7)}`);

      const name = `agent-issue-${task.number}`;
      if ((await sbx.list()).includes(name)) {
        log(`#${task.number}: se elimina un sandbox huérfano (${name})`);
        await sbx.remove(name);
      }

      const ctx: PromptContext = {
        owner: options.owner,
        repo: options.repo,
        issueNumber: task.number,
        base: options.base,
        workspace: mirror.path,
        taskFile: REMOTE_TASK_FILE,
      };
      const model = deps.modelFor(task);

      try {
        await sbx.create(name, mirror.path);
        await sbx.setGitHubToken(name, options.sandboxToken);
        await configureGitIdentity(sbx, name);
        await sbx.copyIn(name, taskFile, REMOTE_TASK_FILE);

        log(`#${task.number}: agente en ejecución (${model})`);
        const execution = await sbx.exec(name, buildClaudeCommand(ctx, { model, maxTurns: options.maxTurns }), {
          timeoutMs: options.timeoutMs,
        });
        const result = await interpret(execution, deps.pulls, agentBranch(task.number), options.timeoutMs);

        // Capa 3: se verifica siempre, con cualquier desenlace. Si la verificación falla, se propaga:
        // sin poder comprobar la rama base, la tarea no se da por buena.
        const agentCommits = await deps.mainGuard.check(options.base, mirror.headSha);
        if (agentCommits.length > 0) {
          const shas = agentCommits.map((commit) => commit.sha.slice(0, 7)).join(", ");
          log(`#${task.number}: ⚠️ commits del agente en ${options.base}: ${shas}`);
          return mainPushFailure(options.base, agentCommits, result.usage);
        }
        return result;
      } finally {
        if (options.keepSandbox) {
          log(`#${task.number}: sandbox conservado (${name})`);
        } else {
          // Un fallo al limpiar no debe ocultar el resultado; el huérfano se elimina en la próxima ejecución.
          await sbx.remove(name).catch((error: unknown) =>
            log(`#${task.number}: no se pudo eliminar ${name}: ${(error as Error).message}`),
          );
        }
      }
    },
  };
}

async function configureGitIdentity(sbx: SbxClient, name: string): Promise<void> {
  for (const [key, value] of [
    ["user.name", AGENT_GIT_IDENTITY.name],
    ["user.email", AGENT_GIT_IDENTITY.email],
  ] as const) {
    const result = await sbx.exec(name, ["git", "config", "--global", key, value], { timeoutMs: 30_000 });
    if (result.exitCode !== 0) throw new Error(`No se pudo configurar git ${key} en el sandbox: ${result.stderr}`);
  }
}

async function interpret(
  execution: CommandResult,
  pulls: PullRequestFinder,
  branch: string,
  timeoutMs: number,
): Promise<AgentResult> {
  const rawLog = [execution.stderr, execution.stdout].filter(Boolean).join("\n");

  if (execution.timedOut) {
    const minutes = Math.round(timeoutMs / 60_000);
    return failure({
      kind: "timeout",
      reason: `El agente superó el tiempo límite (${minutes} min)`,
      hint: FAILURE_HINTS.timeout,
      log: rawLog,
    });
  }

  const output = parseClaudeOutput(execution.stdout);
  if (!output) {
    return failure({
      kind: "invalid_output",
      reason: `La salida de Claude no es válida (código ${execution.exitCode})`,
      hint: FAILURE_HINTS.invalid_output,
      log: rawLog,
    });
  }
  if (!output.ok) {
    return failure({ ...classifyClaudeFailure(output), log: output.result || rawLog, usage: output.usage });
  }

  const pr = await pulls.findOpen(branch);
  if (!pr) {
    return failure({
      kind: "no_pr",
      reason: `El agente terminó sin abrir un PR para \`${branch}\``,
      hint: FAILURE_HINTS.no_pr,
      log: output.result,
      usage: output.usage,
    });
  }
  if (pr.draft) {
    // El agente abre el PR en borrador cuando la verificación no pasa (regla 4 del prompt).
    return failure({
      kind: "draft_pr",
      reason: "El agente abrió el PR en **borrador**: la verificación no pasó.",
      hint: FAILURE_HINTS.draft_pr,
      log: output.result,
      usage: output.usage,
      prUrl: pr.url,
    });
  }
  return { status: "success", prUrl: pr.url, draft: false, summary: output.result, usage: output.usage };
}

function mainPushFailure(base: string, commits: BranchCommit[], usage?: AgentUsage): AgentResult {
  const list = commits.map((commit) => `${commit.sha.slice(0, 7)} ${commit.message} — ${commit.url}`).join("\n");
  return failure({
    kind: "main_push",
    reason: `⚠️ El agente escribió directamente en \`${base}\` (${commits.length} commit(s)).`,
    hint: FAILURE_HINTS.main_push,
    log: list,
    ...(usage ? { usage } : {}),
  });
}

type Failure = Extract<AgentResult, { status: "failure" }>;

/** Crea un fallo omitiendo los campos opcionales vacíos. */
function failure(fields: Omit<Failure, "status">): AgentResult {
  const entries = Object.entries(fields).filter(([, value]) => value !== undefined && value !== "");
  return { status: "failure", ...(Object.fromEntries(entries) as Omit<Failure, "status">) };
}
