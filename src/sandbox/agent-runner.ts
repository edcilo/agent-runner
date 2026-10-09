import type { PullRequestFinder } from "../github/pulls.js";
import type { Task } from "../github/task.js";
import type { AgentResult, AgentRunner } from "../orchestrator/agent.js";
import type { CommandResult } from "../system/command.js";
import { parseClaudeOutput } from "./claude-output.js";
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
        return await interpret(execution, deps.pulls, agentBranch(task.number), options.timeoutMs);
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
    return failure(`El agente superó el tiempo límite (${Math.round(timeoutMs / 60_000)} min)`, rawLog);
  }

  const output = parseClaudeOutput(execution.stdout);
  if (!output) {
    return failure(`La salida de Claude no es válida (código ${execution.exitCode})`, rawLog);
  }
  if (!output.ok) {
    return failure(`Claude terminó con error (${output.subtype})`, output.result, output.usage);
  }

  const pr = await pulls.findOpen(branch);
  if (!pr) {
    return failure(`El agente terminó sin abrir un PR para \`${branch}\``, output.result, output.usage);
  }
  return { status: "success", prUrl: pr.url, draft: pr.draft, summary: output.result, usage: output.usage };
}

function failure(reason: string, log: string, usage?: AgentResult["usage"]): AgentResult {
  return {
    status: "failure",
    reason,
    ...(log ? { log } : {}),
    ...(usage ? { usage } : {}),
  };
}
