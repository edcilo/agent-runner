import type { SandboxSettings } from "../config/repo-config.js";
import type { BranchFinder } from "../github/branches.js";
import type { BranchCommit, MainGuard } from "../github/main-guard.js";
import type { PullRequestFinder } from "../github/pulls.js";
import type { Task } from "../github/task.js";
import type { AgentResult, AgentRunner } from "../orchestrator/agent.js";
import type { CommandResult } from "../system/command.js";
import { extractProgress, parseClaudeOutput, type AgentUsage } from "./claude-output.js";
import { classifyClaudeFailure, FAILURE_HINTS } from "./failures.js";
import { buildReleaseCommand, buildResetCommand, recreateReason, type SandboxState } from "./lifecycle.js";
import type { Mirror } from "./mirror.js";
import { agentBranch, buildClaudeCommand, buildSetupCommand, type GitIdentity, type PromptContext } from "./prompts.js";
import type { RunLog, RunRecord } from "./run-log.js";
import type { SbxClient } from "./sbx.js";
import type { SlotLease } from "./slots.js";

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
  /** Entorno del repositorio (`sandbox.setup`, `verify`, `image`). */
  sandbox: Pick<SandboxSettings, "setup" | "verify" | "image">;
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
      log(`#${task.number}: copia espejo en ${mirror.headSha.slice(0, 7)}`);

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
        log(`#${task.number}: sin lugar libre tras ${options.slotWaitMinutes} min`);
        return failure({
          kind: "busy",
          reason:
            `La Mac ya tenía ${options.maxConcurrent} agentes trabajando durante ${options.slotWaitMinutes} min ` +
            "y la tarea no consiguió un lugar libre.",
          hint: FAILURE_HINTS.busy,
        });
      }

      try {
        await prepareSandbox(deps, options, { name, workspace: mirror.path, issue: task.number, base, identity });
        const setupFailure = await runSetup(deps, name, mirror.path, options.sandbox.setup, task.number);
        if (setupFailure) return setupFailure;
        await sbx.copyIn(name, taskFile, REMOTE_TASK_FILE);
        // Capa 3: SHA de cada rama vigilada justo antes del agente. Sin él no se puede verificar.
        const watched = [...new Set([base, ...options.protectedBranches])];
        const before = await deps.mainGuard.snapshot(watched);

        log(`#${task.number}: agente en ejecución (${model})`);
        const startedAt = new Date();
        // Los eventos se escriben a medida que llegan: si el job se cancela, el progreso queda guardado.
        const events = await deps.runLog.openEvents(task.number, startedAt.toISOString()).catch((error: unknown) => {
          log(`#${task.number}: no se pudo abrir el log de eventos: ${(error as Error).message}`);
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
            log(`#${task.number}: ⚠️ commits del agente en ${branch}: ${commits.map((c) => c.sha.slice(0, 7)).join(", ")}`);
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
          log(`#${task.number}: sandbox conservado en ejecución (${name})`);
        } else {
          await releaseSandbox(sbx, name, (message) => log(`#${task.number}: ${message}`));
        }
        await lease.release().catch((error: unknown) => log(`#${task.number}: no se pudo soltar el lugar: ${(error as Error).message}`));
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
    log(`#${issue}: se recrea ${name}: ${reason}`);
    await sbx.remove(name);
    await create();
    return;
  }

  // El token va antes del reinicio: `git fetch` de origin (GitHub) lo necesita.
  await sbx.setGitHubToken(name, options.sandboxToken);
  await configureGitIdentity(sbx, name, identity);
  const reset = await sbx.exec(name, buildResetCommand(workspace, base), { timeoutMs: RESET_TIMEOUT_MS });
  if (reset.exitCode !== 0) {
    log(`#${issue}: se recrea ${name}: el reinicio falló (${reset.exitCode}): ${reset.stderr.trim().slice(0, 300)}`);
    await sbx.remove(name);
    await create();
    return;
  }
  log(`#${issue}: se reutiliza ${name}`);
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

  const why = execution.timedOut
    ? `superó el tiempo límite (${SETUP_TIMEOUT_MS / 60_000} min)`
    : `terminó con código ${execution.exitCode}`;
  deps.log(`#${issue}: setup ${why}`);
  return failure({
    kind: "setup_failed",
    reason: `La preparación del entorno (\`${setup}\`) ${why}; el agente no se ejecutó.`,
    hint: FAILURE_HINTS.setup_failed,
    log: [execution.stdout, execution.stderr].filter(Boolean).join("\n").slice(-SETUP_LOG_CHARS),
  });
}

/** Al terminar: sin contenedores, sin token y detenido (conserva archivos e imágenes). */
async function releaseSandbox(sbx: SbxClient, name: string, log: (message: string) => void): Promise<void> {
  // Un fallo al liberar no debe ocultar el resultado; el mantenimiento lo vuelve a intentar.
  await sbx.exec(name, buildReleaseCommand(), { timeoutMs: 60_000 }).catch(() => undefined);
  await sbx.removeSecret(name);
  await sbx.stop(name).catch((error: unknown) => log(`no se pudo detener ${name}: ${(error as Error).message}`));
}

async function configureGitIdentity(sbx: SbxClient, name: string, identity: GitIdentity): Promise<void> {
  for (const [key, value] of [
    ["user.name", identity.name],
    ["user.email", identity.email],
  ] as const) {
    const result = await sbx.exec(name, ["git", "config", "--global", key, value], { timeoutMs: 30_000 });
    if (result.exitCode !== 0) throw new Error(`No se pudo configurar git ${key} en el sandbox: ${result.stderr}`);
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
  const progress = extractProgress(execution.stdout, workspace);

  if (execution.timedOut) {
    const minutes = Math.round(timeoutMs / 60_000);
    // stdout son eventos JSON (están completos en el log de eventos); el comentario muestra el progreso.
    return failure({
      kind: "timeout",
      reason: `El agente superó el tiempo límite (${minutes} min)`,
      hint: FAILURE_HINTS.timeout,
      log: execution.stderr,
      progress,
    });
  }

  const output = parseClaudeOutput(execution.stdout);
  if (!output) {
    return failure({
      kind: "invalid_output",
      reason: `La salida de Claude no es válida (código ${execution.exitCode})`,
      hint: FAILURE_HINTS.invalid_output,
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
      reason: `El agente terminó sin abrir un PR para \`${branch}\``,
      hint: FAILURE_HINTS.no_pr,
      log: output.result,
      usage: output.usage,
    });
  }
  if (pr.base !== base) {
    return failure({
      kind: "wrong_base",
      reason: `El PR apunta a \`${pr.base}\`, pero la rama destino de la tarea es \`${base}\`.`,
      hint: FAILURE_HINTS.wrong_base,
      log: output.result,
      usage: output.usage,
      prUrl: pr.url,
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

function protectedPushFailure(pushed: { branch: string; commits: BranchCommit[] }[], usage?: AgentUsage): AgentResult {
  const list = pushed
    .flatMap(({ branch, commits }) =>
      commits.map((commit) => `${branch}: ${commit.sha.slice(0, 7)} ${commit.message} — ${commit.url}`),
    )
    .join("\n");
  const where = pushed.map(({ branch, commits }) => `\`${branch}\` (${commits.length} commit(s))`).join(" y ");
  return failure({
    kind: "main_push",
    reason: `⚠️ El agente escribió directamente en ${where}.`,
    hint: FAILURE_HINTS.main_push,
    log: list,
    ...(usage ? { usage } : {}),
  });
}

type Failure = Extract<AgentResult, { status: "failure" }>;

/** Un fallo al escribir el log se registra y no afecta el resultado. */
async function writeRunLog(deps: SandboxAgentDeps, issue: number, record: RunRecord): Promise<void> {
  try {
    deps.log(`#${issue}: log completo en ${await deps.runLog.write(record)}`);
  } catch (error) {
    deps.log(`#${issue}: no se pudo escribir el log completo: ${(error as Error).message}`);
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
    deps.log(`no se pudo obtener la rama o el PR de ${branch}: ${(error as Error).message}`);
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
