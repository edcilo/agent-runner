import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "../config/config.js";
import { recreateReason, type SandboxState } from "../sandbox/lifecycle.js";
import type { SbxClient } from "../sandbox/sbx.js";
import { dockerLoginIssue, dockerLoginResolvedComment } from "../github/docker-login.js";
import type { RawComment } from "../github/issues.js";
import { isDockerLoginError } from "../sandbox/failures.js";
import { tokenRotationIssue, tokensResolvedComment, type ExpiringToken } from "../github/token-expiry.js";
import { DOCKER_LOGIN_TITLES, TOKEN_ROTATION_TITLES, repoMessages } from "./messages.js";
import type { RecoverResult } from "./recover.js";
import { planAutoRetry, type AutoRetryKind } from "./usage-limit.js";

export interface FsEntry {
  name: string;
  path: string;
  mtimeMs: number;
  isDirectory: boolean;
}

export interface MaintenanceFs {
  /** Entradas de un directorio; vacío si no existe. */
  list(dir: string): Promise<FsEntry[]>;
  remove(path: string): Promise<void>;
}

export interface MaintenanceGithub {
  openIssuesWithLabel(label: string): Promise<number[]>;
  lastLabeledAt(issue: number, label: string): Promise<number | undefined>;
  recover(issue: number): Promise<RecoverResult>;
  /** Quita y vuelve a poner `agent:ready` (con el PAT, dispara un run nuevo) y lo comenta. */
  retrigger(issue: number): Promise<void>;
  /** Comentarios del issue (el plan solo considera los del orquestador). */
  orchestratorComments(issue: number): Promise<RawComment[]>;
  /** Comenta el reintento (límite de uso o `busy`) y vuelve a poner `agent:ready` + Ready for agent. */
  retryAutomatically(issue: number, kind: AutoRetryKind, attempt: number, max: number): Promise<void>;
  markRetriesExhausted(issue: number, kind: AutoRetryKind, max: number): Promise<void>;
  findOpenIssue(title: string): Promise<{ number: number; body: string } | undefined>;
  createIssue(title: string, body: string): Promise<number>;
  updateIssueBody(issue: number, body: string): Promise<void>;
  closeIssue(issue: number, comment: string): Promise<void>;
}

export interface TokenProbe {
  /** Nombre del secret (nunca el valor). */
  name: string;
  /** Vencimiento (ms); undefined si no vence. */
  expiresAt(): Promise<number | undefined>;
}

export interface MaintainDeps {
  config: Config;
  sbx: Pick<SbxClient, "list" | "remove" | "stop" | "removeSecret">;
  sandboxState: SandboxState;
  fs: MaintenanceFs;
  /** Sin esta dependencia, el mantenimiento solo limpia. */
  github?: MaintenanceGithub;
  /** Tokens cuyo vencimiento se vigila (D7). */
  tokens?: TokenProbe[];
  now: () => number;
  log: (message: string) => void;
}

export interface MaintenanceReport {
  dryRun: boolean;
  /** Sandbox del repositorio eliminado (o que se eliminaría) por viejo o sin metadatos. */
  sandboxes: string[];
  /** Sandbox del repositorio que se conserva: detenido y sin token. */
  stoppedSandboxes: string[];
  /** Logs del agente con más días que la retención. */
  logs: string[];
  /** Carpetas de TASK.md (`issue-<n>`) con más días que la retención. */
  workDirs: string[];
  /** Issues que estaban atascados en `agent:working` (recuperados con `recover`). */
  recovered: number[];
  /** Issues con `agent:ready` expirado en la cola, vueltos a disparar. */
  retriggered: number[];
  /** Issues reintentados tras un límite de uso. */
  usageLimitRetries: number[];
  /** Issues que agotaron los reintentos por límite de uso. */
  usageLimitExhausted: number[];
  /** Issues reintentados tras quedarse sin lugar libre en la Mac (`busy`). */
  busyRetries: number[];
  /** Issues que agotaron los reintentos por `busy`. */
  busyExhausted: number[];
  /** Issues reintentados al volver la sesión de Docker de `sbx` (Fase 9). */
  dockerLoginRetries: number[];
  /** Issues que agotaron los reintentos tras la sesión de Docker caducada. */
  dockerLoginExhausted: number[];
  /** Tokens que vencen dentro del aviso (fecha en ISO). */
  expiringTokens: { name: string; expiresAt: string; daysLeft: number }[];
  /** Tokens que GitHub rechaza (401): revocados, regenerados o con otro valor en el secret. */
  invalidTokens: string[];
  /** Qué se hizo con el issue "Rotar tokens" (si hubo tokens por vencer o inválidos y no es dry-run). */
  tokenIssue?: IssueAction;
  /** Issue "Rotar tokens" que se cerró porque todos los tokens funcionan y ninguno está por vencer. */
  tokenIssueClosed?: number;
  /**
   * `sbx` sin sesión de Docker (Fase 9): el error crudo y qué se hizo con el issue
   * "Iniciar sesión en Docker" (sin `issue` en dry-run, sin GitHub o si falló).
   */
  dockerLogin?: { error: string; issue?: IssueAction };
  /** Issue "Iniciar sesión en Docker" que se cerró porque `sbx` volvió a responder. */
  dockerLoginIssueClosed?: number;
  errors: string[];
}

type IssueAction = "created" | "updated" | "unchanged";

const AGENT_LOG = /^issue-\d+-.+\.(json|events\.jsonl)$/;
const WORK_DIR = /^issue-\d+$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Mantenimiento periódico (Fase 5). El runner ejecuta un job a la vez, así que mientras corre
 * el mantenimiento ningún agente de este repositorio está trabajando. Su sandbox se conserva para
 * reutilizarlo (detenido y sin token) salvo que esté viejo o sin metadatos, y entonces se elimina.
 * Los sandboxes de otros repositorios no se tocan.
 */
export async function maintain(deps: MaintainDeps, { dryRun }: { dryRun: boolean }): Promise<MaintenanceReport> {
  const report: MaintenanceReport = {
    dryRun,
    sandboxes: [],
    stoppedSandboxes: [],
    logs: [],
    workDirs: [],
    recovered: [],
    retriggered: [],
    usageLimitRetries: [],
    usageLimitExhausted: [],
    busyRetries: [],
    busyExhausted: [],
    dockerLoginRetries: [],
    dockerLoginExhausted: [],
    expiringTokens: [],
    invalidTokens: [],
    errors: [],
  };
  const cutoff = deps.now() - deps.config.agent.retentionDays * DAY_MS;

  const apply = async (label: string, target: string[], name: string, action: () => Promise<void>) => {
    try {
      if (!dryRun) await action();
      target.push(name);
    } catch (error) {
      report.errors.push(`${label} ${name}: ${(error as Error).message}`);
    }
  };

  const own = deps.config.agent.sandboxName;
  const sandboxes = await listSandboxes(deps, report);
  if (sandboxes.includes(own)) {
    const reason = recreateReason(await deps.sandboxState.read(), {
      now: deps.now(),
      maxAgeDays: deps.config.agent.sandboxMaxAgeDays,
      template: deps.config.sandbox.template,
    });
    if (reason) {
      deps.log(`sandbox ${own}: se elimina (${reason})`);
      await apply("sandbox", report.sandboxes, own, async () => {
        await deps.sbx.remove(own);
        await deps.sandboxState.remove();
      });
    } else {
      await apply("sandbox", report.stoppedSandboxes, own, async () => {
        await deps.sbx.removeSecret(own);
        await deps.sbx.stop(own);
      });
    }
  }

  const oldEntries = async (dir: string, pattern: RegExp, directories: boolean) =>
    (await deps.fs.list(dir)).filter(
      (entry) => pattern.test(entry.name) && entry.isDirectory === directories && entry.mtimeMs < cutoff,
    );

  for (const entry of await oldEntries(deps.config.agent.logsDir, AGENT_LOG, false)) {
    await apply("log", report.logs, entry.name, () => deps.fs.remove(entry.path));
  }
  for (const entry of await oldEntries(deps.config.workDir, WORK_DIR, true)) {
    await apply("work", report.workDirs, entry.name, () => deps.fs.remove(entry.path));
  }

  if (deps.github) await maintainTasks(deps, deps.github, report, dryRun);
  await checkTokens(deps, report, dryRun);
  if (!dryRun && deps.github) await syncDockerLoginIssue(deps.github, report);

  deps.log(
    (dryRun ? "[dry-run] " : "") +
      repoMessages().maintain.summary({
        sandboxes: report.sandboxes.length,
        logs: report.logs.length,
        work: report.workDirs.length,
        recovered: report.recovered.length,
        retriggered: report.retriggered.length,
        usage: report.usageLimitRetries.length,
        usageExhausted: report.usageLimitExhausted.length,
        busy: report.busyRetries.length,
        busyExhausted: report.busyExhausted.length,
        docker: report.dockerLoginRetries.length,
        dockerExhausted: report.dockerLoginExhausted.length,
        expiring: report.expiringTokens.length,
        invalid: report.invalidTokens.length,
        dockerLogin: report.dockerLogin !== undefined,
        errors: report.errors.length,
      }),
  );
  return report;
}

/**
 * Sandboxes de `sbx`. Con la sesión de Docker caducada (Fase 9, D3) se omite el paso del sandbox
 * y el mantenimiento sigue; cualquier otro error de `sbx` lo detiene, como antes.
 */
async function listSandboxes(deps: MaintainDeps, report: MaintenanceReport): Promise<string[]> {
  try {
    return await deps.sbx.list();
  } catch (error) {
    const message = (error as Error).message;
    if (!isDockerLoginError(message)) throw error;
    deps.log(repoMessages().maintain.noDockerSession(message));
    report.dockerLogin = { error: message };
    return [];
  }
}

/**
 * Con la sesión caducada abre o actualiza el issue "Iniciar sesión en Docker" (D3); si `sbx`
 * respondió y el issue sigue abierto, lo cierra con un comentario (D5).
 */
async function syncDockerLoginIssue(github: MaintenanceGithub, report: MaintenanceReport): Promise<void> {
  try {
    if (report.dockerLogin) {
      report.dockerLogin.issue = await upsertIssue(github, dockerLoginIssue(report.dockerLogin.error), DOCKER_LOGIN_TITLES);
      return;
    }
    const open = await findOpenIssueByTitles(github, DOCKER_LOGIN_TITLES);
    if (!open) return;
    await github.closeIssue(open.number, dockerLoginResolvedComment());
    report.dockerLoginIssueClosed = open.number;
  } catch (error) {
    report.errors.push(`${repoMessages().maintain.dockerIssue}: ${(error as Error).message}`);
  }
}

/** El issue abierto con alguno de los títulos (uno por idioma), o undefined. */
export async function findOpenIssueByTitles(
  github: Pick<MaintenanceGithub, "findOpenIssue">,
  titles: readonly string[],
): Promise<{ number: number; body: string } | undefined> {
  for (const title of titles) {
    const issue = await github.findOpenIssue(title);
    if (issue) return issue;
  }
  return undefined;
}

/**
 * Abre el issue o, si ya está abierto (con el título en cualquier idioma), actualiza su cuerpo
 * solo si cambió.
 */
async function upsertIssue(
  github: MaintenanceGithub,
  { title, body }: { title: string; body: string },
  titles: readonly string[],
): Promise<IssueAction> {
  const existing = await findOpenIssueByTitles(github, [title, ...titles.filter((other) => other !== title)]);
  if (!existing) {
    await github.createIssue(title, body);
    return "created";
  }
  if (existing.body === body) return "unchanged";
  await github.updateIssueBody(existing.number, body);
  return "updated";
}

/**
 * Tareas que quedaron colgadas: en `agent:working` sin un job en curso (ninguno corre durante el
 * mantenimiento) → `recover`; con `agent:ready` más viejo que el umbral (el job expiró en la cola
 * de GitHub, p. ej. con la Mac apagada) → se vuelve a disparar.
 */
async function maintainTasks(
  deps: MaintainDeps,
  github: MaintenanceGithub,
  report: MaintenanceReport,
  dryRun: boolean,
): Promise<void> {
  const { labels, agent } = deps.config;
  const attempt = async (label: string, issue: number, action: () => Promise<boolean>, target: number[]) => {
    try {
      if (await action()) target.push(issue);
    } catch (error) {
      report.errors.push(`${label} #${issue}: ${(error as Error).message}`);
    }
  };

  for (const issue of await github.openIssuesWithLabel(labels.working)) {
    await attempt("recover", issue, async () => (dryRun || (await github.recover(issue)), true), report.recovered);
  }

  const expiryMs = agent.readyExpiryHours * 60 * 60 * 1000;
  for (const issue of await github.openIssuesWithLabel(labels.ready)) {
    await attempt(
      "retrigger",
      issue,
      async () => {
        const labeledAt = await github.lastLabeledAt(issue, labels.ready);
        if (labeledAt === undefined || deps.now() - labeledAt <= expiryMs) return false;
        if (!dryRun) await github.retrigger(issue);
        return true;
      },
      report.retriggered,
    );
  }

  const max = agent.usageLimitMaxRetries;
  const retryTargets: Record<AutoRetryKind, { retries: number[]; exhausted: number[] }> = {
    usage_limit: { retries: report.usageLimitRetries, exhausted: report.usageLimitExhausted },
    busy: { retries: report.busyRetries, exhausted: report.busyExhausted },
    docker_login: { retries: report.dockerLoginRetries, exhausted: report.dockerLoginExhausted },
  };
  for (const issue of await github.openIssuesWithLabel(labels.failed)) {
    try {
      const plan = planAutoRetry(await github.orchestratorComments(issue), deps.now(), max);
      // D5: con la sesión de Docker todavía caducada, reintentar solo gastaría un intento.
      if (plan.action !== "none" && plan.kind === "docker_login" && report.dockerLogin) continue;
      if (plan.action === "retry") {
        if (!dryRun) await github.retryAutomatically(issue, plan.kind, plan.attempt, max);
        retryTargets[plan.kind].retries.push(issue);
      } else if (plan.action === "exhausted") {
        if (!dryRun) await github.markRetriesExhausted(issue, plan.kind, max);
        retryTargets[plan.kind].exhausted.push(issue);
      }
    } catch (error) {
      report.errors.push(`${repoMessages().maintain.retry(issue)}: ${(error as Error).message}`);
    }
  }
}

/**
 * D7: si algún token vence dentro del aviso o GitHub lo rechaza (401), abre o actualiza el issue
 * "Rotar tokens". Con todos los tokens leídos, funcionando y lejos de vencer, cierra el issue abierto.
 */
async function checkTokens(deps: MaintainDeps, report: MaintenanceReport, dryRun: boolean): Promise<void> {
  const expiring: ExpiringToken[] = [];
  let unreadable = 0;
  for (const token of deps.tokens ?? []) {
    try {
      const expiresAt = await token.expiresAt();
      if (expiresAt === undefined) continue;
      const daysLeft = Math.floor((expiresAt - deps.now()) / DAY_MS);
      if (daysLeft <= deps.config.agent.tokenWarnDays) expiring.push({ name: token.name, expiresAt, daysLeft });
    } catch (error) {
      if ((error as { status?: number }).status === 401) {
        report.invalidTokens.push(token.name);
      } else {
        unreadable += 1;
        report.errors.push(`token ${token.name}: ${(error as Error).message}`);
      }
    }
  }
  report.expiringTokens = expiring.map(({ name, expiresAt, daysLeft }) => ({
    name,
    expiresAt: new Date(expiresAt).toISOString(),
    daysLeft,
  }));
  if (dryRun || !deps.github) return;

  try {
    if (expiring.length > 0 || report.invalidTokens.length > 0) {
      report.tokenIssue = await upsertIssue(
        deps.github,
        tokenRotationIssue(expiring, deps.config.github, report.invalidTokens),
        TOKEN_ROTATION_TITLES,
      );
      return;
    }
    // Un token que no se pudo leer (p. ej. un 502) no prueba que se haya arreglado.
    if (unreadable > 0 || (deps.tokens ?? []).length === 0) return;
    const open = await findOpenIssueByTitles(deps.github, TOKEN_ROTATION_TITLES);
    if (!open) return;
    await deps.github.closeIssue(open.number, tokensResolvedComment());
    report.tokenIssueClosed = open.number;
  } catch (error) {
    report.errors.push(`${repoMessages().maintain.tokenIssue}: ${(error as Error).message}`);
  }
}

export function createMaintenanceFs(): MaintenanceFs {
  return {
    async list(dir) {
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      return Promise.all(
        entries.map(async (entry) => {
          const path = join(dir, entry.name);
          return { name: entry.name, path, mtimeMs: (await stat(path)).mtimeMs, isDirectory: entry.isDirectory() };
        }),
      );
    },
    async remove(path) {
      // Solo recibe rutas ya filtradas por patrón dentro de los directorios del agente.
      await rm(path, { recursive: true, force: true });
    },
  };
}
