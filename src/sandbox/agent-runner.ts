import type { SandboxSettings } from "../config/repo-config.js";
import type { BranchFinder } from "../github/branches.js";
import type { BranchCommit, MainGuard } from "../github/main-guard.js";
import type { PullRequestFinder } from "../github/pulls.js";
import type { Task } from "../github/task.js";
import type { AgentResult, AgentRunner } from "../orchestrator/agent.js";
import type { CommandResult } from "../system/command.js";
import { extractProgress, parseClaudeOutput, type AgentUsage } from "./claude-output.js";
import { classifyClaudeFailure, failureHints } from "./failures.js";
import { buildReleaseCommand, buildResetCommand, recreateReason, type SandboxState } from "./lifecycle.js";
import type { Mirror } from "./mirror.js";
import { syncMcp } from "./mcp.js";
import { syncNetwork } from "./network.js";
import { agentBranch, buildClaudeCommand, buildSetupCommand, type GitIdentity, type PromptContext } from "./prompts.js";
import type { RunLog, RunRecord } from "./run-log.js";
import type { SbxClient } from "./sbx.js";
import type { SlotLease } from "./slots.js";
import { repoMessages } from "../orchestrator/messages.js";

export interface SandboxAgentOptions {
  owner: string;
  repo: string;
  /** Rama destino del repositorio (`pullRequest.base`); una tarea puede indicar otra. */
  base: string;
  maxTurns: number;
  timeoutMs: number;
  /** Conserva el sandbox al terminar, para depurar. */
  keepSandbox: boolean;
  /** Sandbox del repositorio (`agent-<slug>`); se reutiliza entre tareas. */
  sandboxName: string;
  /** Días tras los que el sandbox se recrea en lugar de reutilizarse. */
  maxAgeDays: number;
  /** Ramas que vigila la capa 3, además de `base`. */
  protectedBranches: string[];
  /** Rutas que el agente no debe modificar salvo petición explícita (`agent.protectedPaths`). */
  protectedPaths: string[];
  /** Entorno del repositorio (`sandbox.setup`, `verify`, `image`, `network`). */
  sandbox: Pick<SandboxSettings, "setup" | "verify" | "image" | "network" | "mcp">;
  /** Límite global de agentes, solo para el mensaje del fallo `busy`. */
  maxConcurrent: number;
  slotWaitMinutes: number;
  /** Plantilla propia de sbx (`sandbox.template`); sin ella, la imagen estándar. */
  template?: string | undefined;
  /** Token fine-grained del agente; se inyecta por el proxy de sbx, limitado al sandbox. */
  sandboxToken: string;
}

export interface SandboxAgentDeps {
  sbx: SbxClient;
  /** Sincroniza la copia espejo con `origin/<branch>`. */
  syncMirror(branch: string): Promise<Mirror>;
  pulls: PullRequestFinder;
  modelFor(task: Task): string;
  /** Identidad de git del agente (noreply de la cuenta dueña de su token). */
  gitIdentity(): Promise<GitIdentity>;
  /** Capa 3: detecta commits del agente en la rama base. */
  mainGuard: MainGuard;
  /** Para enlazar la rama del agente en los fallos. */
  branches: Pick<BranchFinder, "find">;
  /** Log completo de cada ejecución (salida de Claude sin recortar). */
  runLog: RunLog;
  /** Metadatos del sandbox del repositorio (fecha de creación y plantilla). */
  sandboxState: SandboxState;
  /** Toma un lugar del límite global (esperando si hace falta); undefined si no hubo lugar. */
  acquireSlot(issue: number): Promise<SlotLease | undefined>;
  now(): number;
  log(message: string): void;
}

/** Ruta de TASK.md dentro del sandbox: fuera del repositorio, para que no acabe en un commit. */
const REMOTE_TASK_FILE = "/home/agent/task/TASK.md";
const RESET_TIMEOUT_MS = 5 * 60_000;
const SETUP_TIMEOUT_MS = 20 * 60_000;
/** Caracteres finales de la salida de `setup` que se guardan en el fallo. */
const SETUP_LOG_CHARS = 4_000;

/** Agente real: Claude Code en un Docker Sandbox (clone mode) que entrega un PR. */
export function createSandboxAgent(deps: SandboxAgentDeps, options: SandboxAgentOptions): AgentRunner {
  const { sbx, log } = deps;

  return {
    async run({ task, taskFile, base = options.base }) {
      await sbx.checkReady();
      const mirror = await deps.syncMirror(base);
      log(repoMessages().log.mirror(task.number, mirror.headSha.slice(0, 7)));

      const name = options.sandboxName;

      const ctx: PromptContext = {
        owner: options.owner,
        repo: options.repo,
        issueNumber: task.number,
        base,
        protectedBranches: options.protectedBranches,
        protectedPaths: options.protectedPaths,
        sandbox: options.sandbox,
        workspace: mirror.path,
        taskFile: REMOTE_TASK_FILE,
      };
      const model = deps.modelFor(task);
      // Antes del lugar y del sandbox: con un token inválido la tarea falla sin tocar nada.
      const identity = await deps.gitIdentity();

      // El lugar se toma justo antes de usar el sandbox y se suelta después de detenerlo.
      const lease = await deps.acquireSlot(task.number);
      if (!lease) {
        log(repoMessages().log.noSlot(task.number, options.slotWaitMinutes));
        return failure({
          kind: "busy",
          reason: repoMessages().reasons.busy(options.maxConcurrent, options.slotWaitMinutes),
          hint: failureHints().busy,
        });
      }

      try {
        await prepareSandbox(deps, options, { name, workspace: mirror.path, issue: task.number, base, identity });
        const networkFailure = await applyNetwork(deps, name, options.sandbox.network, task.number);
        if (networkFailure) return networkFailure;
        const mcpFailure = await applyMcp(deps, name, options.sandbox.mcp, task.number);
        if (mcpFailure) return mcpFailure;
        const setupFailure = await runSetup(deps, name, mirror.path, options.sandbox.setup, task.number);
        if (setupFailure) return setupFailure;
        await sbx.copyIn(name, taskFile, REMOTE_TASK_FILE);
        // Capa 3: SHA de cada rama vigilada justo antes del agente. Sin él no se puede verificar.
        const watched = [...new Set([base, ...options.protectedBranches])];
        const before = await deps.mainGuard.snapshot(watched);

        log(repoMessages().log.agentRunning(task.number, model));
        const startedAt = new Date();
        // Los eventos se escriben a medida que llegan: si el job se cancela, el progreso queda guardado.
        const events = await deps.runLog.openEvents(task.number, startedAt.toISOString()).catch((error: unknown) => {
          log(repoMessages().log.eventsLog(task.number, (error as Error).message));
          return undefined;
        });
        let execution: CommandResult;
        try {
          execution = await sbx.exec(name, buildClaudeCommand(ctx, { model, maxTurns: options.maxTurns }), {
            timeoutMs: options.timeoutMs,
            onStdout: (chunk) => events?.write(chunk),
          });
        } finally {
          await events?.close().catch(() => undefined);
        }
        const branch = agentBranch(task.number);
        let result = await interpret(execution, deps.pulls, { branch, base }, options.timeoutMs, ctx.workspace);

        // Capa 3: se verifica siempre, con cualquier desenlace. Si la verificación falla, se propaga:
        // sin poder comprobar la rama base, la tarea no se da por buena.
        const pushed: { branch: string; commits: BranchCommit[] }[] = [];
        for (const [branch, sha] of Object.entries(before)) {
          const commits = await deps.mainGuard.check(branch, sha, identity);
          if (commits.length > 0) pushed.push({ branch, commits });
        }
        if (pushed.length > 0) {
          for (const { branch, commits } of pushed) {
            log(repoMessages().log.protectedCommits(task.number, branch, commits.map((c) => c.sha.slice(0, 7)).join(", ")));
          }
          result = protectedPushFailure(pushed, result.usage);
        }
        if (result.status === "failure") result = await withContext(result, deps, branch);

        const finishedAt = new Date();
        await writeRunLog(deps, task.number, {
          issue: task.number,
          startedAt: startedAt.toISOString(),
          finishedAt: finishedAt.toISOString(),
          durationMs: finishedAt.getTime() - startedAt.getTime(),
          model,
          sandbox: name,
          mirrorSha: mirror.headSha,
          result,
          claude: {
            exitCode: execution.exitCode,
            timedOut: execution.timedOut,
            stderr: execution.stderr,
            events: execution.stdout.split("\n").filter((line) => line.trim()).length,
            ...(events ? { eventsFile: events.path } : {}),
          },
        });
        return result;
      } finally {
        if (options.keepSandbox) {
          log(repoMessages().log.sandboxKept(task.number, name));
        } else {
          await releaseSandbox(sbx, name, (message) => log(`#${task.number}: ${message}`));
        }
        await lease.release().catch((error: unknown) => log(repoMessages().log.releaseSlot(task.number, (error as Error).message)));
      }
    },
  };
}

/**
 * Deja listo el sandbox del repositorio: lo reutiliza (reiniciado) si es reciente y con la misma
 * plantilla; si no, o si el reinicio falla, lo crea de nuevo. Siempre registra el token y la identidad.
 */
async function prepareSandbox(
  deps: SandboxAgentDeps,
  options: SandboxAgentOptions,
  {
    name,
    workspace,
    issue,
    base,
    identity,
  }: { name: string; workspace: string; issue: number; base: string; identity: GitIdentity },
): Promise<void> {
  const { sbx, sandboxState, log } = deps;
  const create = async () => {
    await sbx.create(name, workspace, options.template);
    await sandboxState.write({
      createdAt: new Date(deps.now()).toISOString(),
      mcp: "static",
      ...(options.template ? { template: options.template } : {}),
    });
    await sbx.setGitHubToken(name, options.sandboxToken);
    await configureGitIdentity(sbx, name, identity);
  };

  if (!(await sbx.list()).includes(name)) {
    await create();
    return;
  }
  const reason = recreateReason(await sandboxState.read(), {
    now: deps.now(),
    maxAgeDays: options.maxAgeDays,
    template: options.template,
  });
  if (reason) {
    log(repoMessages().log.recreating(issue, name, reason));
    await sbx.remove(name);
    await create();
    return;
  }

  // El token va antes del reinicio: `git fetch` de origin (GitHub) lo necesita.
  await sbx.setGitHubToken(name, options.sandboxToken);
  await configureGitIdentity(sbx, name, identity);
  const reset = await sbx.exec(name, buildResetCommand(workspace, base), { timeoutMs: RESET_TIMEOUT_MS });
  if (reset.exitCode !== 0) {
    log(repoMessages().log.recreate(issue, name, reset.exitCode, reset.stderr.trim().slice(0, 300)));
    await sbx.remove(name);
    await create();
    return;
  }
  log(repoMessages().log.reusing(issue, name));
}

/** Reglas de `sandbox.network`, antes del setup (que también puede necesitarlas). Devuelve el fallo, si lo hubo. */
async function applyNetwork(
  deps: SandboxAgentDeps,
  name: string,
  network: string[] | undefined,
  issue: number,
): Promise<AgentResult | undefined> {
  const m = repoMessages();
  try {
    const changes = await syncNetwork(deps.sbx, name, network);
    if (changes && changes.added.length + changes.removed.length > 0) {
      deps.log(m.log.network(issue, changes.added.join(", "), changes.removed.join(", ")));
    }
    return undefined;
  } catch (error) {
    const detail = (error as Error).message;
    deps.log(m.log.networkFailed(issue, detail));
    return failure({ kind: "setup_failed", reason: m.reasons.networkFailed(detail), hint: m.reasons.networkHint });
  }
}

/** Servidores de `sandbox.mcp`, después de la red y antes del setup. Devuelve el fallo, si lo hubo. */
async function applyMcp(
  deps: SandboxAgentDeps,
  name: string,
  mcp: string[] | undefined,
  issue: number,
): Promise<AgentResult | undefined> {
  const m = repoMessages();
  try {
    const changes = await syncMcp(deps.sbx, name, mcp);
    if (changes && changes.loaded.length + changes.unloaded.length > 0) {
      deps.log(m.log.mcp(issue, changes.loaded.join(", "), changes.unloaded.join(", ")));
    }
    return undefined;
  } catch (error) {
    const detail = (error as Error).message;
    deps.log(m.log.mcpFailed(issue, detail));
    return failure({ kind: "setup_failed", reason: m.reasons.mcpFailed(detail), hint: m.reasons.mcpHint });
  }
}

/** `sandbox.setup` en el workspace, tras crear o reiniciar el sandbox. Devuelve el fallo, si lo hubo. */
async function runSetup(
  deps: SandboxAgentDeps,
  name: string,
  workspace: string,
  setup: string | undefined,
  issue: number,
): Promise<AgentResult | undefined> {
  if (!setup) return undefined;
  deps.log(`#${issue}: setup: ${setup}`);
  const execution = await deps.sbx.exec(name, buildSetupCommand(workspace, setup), { timeoutMs: SETUP_TIMEOUT_MS });
  if (execution.exitCode === 0 && !execution.timedOut) return undefined;

  const r = repoMessages().reasons;
  const why = execution.timedOut ? r.setupTimeout(SETUP_TIMEOUT_MS / 60_000) : r.setupExit(execution.exitCode);
  deps.log(repoMessages().log.setupFailed(issue, why));
  return failure({
    kind: "setup_failed",
    reason: r.setupFailed(setup, why),
    hint: failureHints().setup_failed,
    log: [execution.stdout, execution.stderr].filter(Boolean).join("\n").slice(-SETUP_LOG_CHARS),
  });
}

/** Al terminar: sin contenedores, sin token y detenido (conserva archivos e imágenes). */
async function releaseSandbox(sbx: SbxClient, name: string, log: (message: string) => void): Promise<void> {
  // Un fallo al liberar no debe ocultar el resultado; el mantenimiento lo vuelve a intentar.
  await sbx.exec(name, buildReleaseCommand(), { timeoutMs: 60_000 }).catch(() => undefined);
  await sbx.removeSecret(name);
  await sbx.stop(name).catch((error: unknown) => log(repoMessages().log.stopFailed(name, (error as Error).message)));
}

async function configureGitIdentity(sbx: SbxClient, name: string, identity: GitIdentity): Promise<void> {
  for (const [key, value] of [
    ["user.name", identity.name],
    ["user.email", identity.email],
  ] as const) {
    const result = await sbx.exec(name, ["git", "config", "--global", key, value], { timeoutMs: 30_000 });
    if (result.exitCode !== 0) throw new Error(repoMessages().reasons.gitConfig(key, result.stderr));
  }
}

async function interpret(
  execution: CommandResult,
  pulls: PullRequestFinder,
  { branch, base }: { branch: string; base: string },
  timeoutMs: number,
  workspace: string,
): Promise<AgentResult> {
  const rawLog = [execution.stderr, execution.stdout].filter(Boolean).join("\n");
  const r = repoMessages().reasons;
  const progress = extractProgress(execution.stdout, workspace);

  if (execution.timedOut) {
    const minutes = Math.round(timeoutMs / 60_000);
    // stdout son eventos JSON (están completos en el log de eventos); el comentario muestra el progreso.
    return failure({
      kind: "timeout",
      reason: r.timeout(minutes),
      hint: failureHints().timeout,
      log: execution.stderr,
      progress,
    });
  }

  const output = parseClaudeOutput(execution.stdout);
  if (!output) {
    return failure({
      kind: "invalid_output",
      reason: r.invalidOutput(execution.exitCode),
      hint: failureHints().invalid_output,
      log: rawLog,
      progress,
    });
  }
  if (!output.ok) {
    return failure({ ...classifyClaudeFailure(output), log: output.result || rawLog, usage: output.usage });
  }

  const pr = await pulls.findOpen(branch);
  if (!pr) {
    return failure({
      kind: "no_pr",
      reason: r.noPr(branch),
      hint: failureHints().no_pr,
      log: output.result,
      usage: output.usage,
    });
  }
  if (pr.base !== base) {
    return failure({
      kind: "wrong_base",
      reason: r.wrongBase(pr.base, base),
      hint: failureHints().wrong_base,
      log: output.result,
      usage: output.usage,
      prUrl: pr.url,
    });
  }
  if (pr.draft) {
    // El agente abre el PR en borrador cuando la verificación no pasa (regla 4 del prompt).
    return failure({
      kind: "draft_pr",
      reason: r.draftPr,
      hint: failureHints().draft_pr,
      log: output.result,
      usage: output.usage,
      prUrl: pr.url,
    });
  }
  return { status: "success", prUrl: pr.url, draft: false, summary: output.result, usage: output.usage };
}

function protectedPushFailure(pushed: { branch: string; commits: BranchCommit[] }[], usage?: AgentUsage): AgentResult {
  const list = pushed
    .flatMap(({ branch, commits }) =>
      commits.map((commit) => `${branch}: ${commit.sha.slice(0, 7)} ${commit.message} — ${commit.url}`),
    )
    .join("\n");
  const r = repoMessages().reasons;
  const where = pushed.map(({ branch, commits }) => `\`${branch}\` (${commits.length} commit(s))`).join(r.and);
  return failure({
    kind: "main_push",
    reason: r.mainPush(where),
    hint: failureHints().main_push,
    log: list,
    ...(usage ? { usage } : {}),
  });
}

type Failure = Extract<AgentResult, { status: "failure" }>;

/** Un fallo al escribir el log se registra y no afecta el resultado. */
async function writeRunLog(deps: SandboxAgentDeps, issue: number, record: RunRecord): Promise<void> {
  try {
    deps.log(repoMessages().log.fullLog(issue, await deps.runLog.write(record)));
  } catch (error) {
    deps.log(repoMessages().log.fullLogFailed(issue, (error as Error).message));
  }
}

/**
 * Agrega a un fallo la rama y el PR que el agente alcanzó a dejar, para ver hasta dónde llegó.
 * Un error al consultarlos se registra y no oculta el fallo original.
 */
async function withContext(result: AgentResult, deps: SandboxAgentDeps, branch: string): Promise<AgentResult> {
  if (result.status !== "failure") return result;
  try {
    const [found, pr] = await Promise.all([
      deps.branches.find(branch),
      result.prUrl ? undefined : deps.pulls.findOpen(branch),
    ]);
    return { ...result, ...(found ? { branchUrl: found.url } : {}), ...(pr ? { prUrl: pr.url } : {}) };
  } catch (error) {
    deps.log(repoMessages().log.branchOrPr(branch, (error as Error).message));
    return result;
  }
}

/** Campos de un fallo; los opcionales aceptan undefined y se omiten. */
type FailureFields = Pick<Failure, "kind" | "reason"> & {
  [K in Exclude<keyof Failure, "status" | "kind" | "reason">]?: Failure[K] | undefined;
};

/** Crea un fallo omitiendo los campos opcionales vacíos. */
function failure(fields: FailureFields): AgentResult {
  const entries = Object.entries(fields).filter(([, value]) => value !== undefined && value !== "");
  return { status: "failure", ...(Object.fromEntries(entries) as Omit<Failure, "status">) };
}
