import { readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "../config/config.js";
import type { SbxClient } from "../sandbox/sbx.js";
import type { RecoverResult } from "./recover.js";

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
}

export interface MaintainDeps {
  config: Config;
  sbx: Pick<SbxClient, "list" | "remove">;
  fs: MaintenanceFs;
  /** Sin esta dependencia, el mantenimiento solo limpia. */
  github?: MaintenanceGithub;
  now: () => number;
  log: (message: string) => void;
}

export interface MaintenanceReport {
  dryRun: boolean;
  /** Sandboxes `agent-issue-<n>` eliminados (o que se eliminarían). */
  sandboxes: string[];
  /** Logs del agente con más días que la retención. */
  logs: string[];
  /** Carpetas de TASK.md (`issue-<n>`) con más días que la retención. */
  workDirs: string[];
  /** Issues que estaban atascados en `agent:working` (recuperados con `recover`). */
  recovered: number[];
  /** Issues con `agent:ready` expirado en la cola, vueltos a disparar. */
  retriggered: number[];
  errors: string[];
}

const AGENT_SANDBOX = /^agent-issue-\d+$/;
const AGENT_LOG = /^issue-\d+-.+\.(json|events\.jsonl)$/;
const WORK_DIR = /^issue-\d+$/;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Mantenimiento periódico (Fase 5). El runner ejecuta un job a la vez, así que mientras corre
 * el mantenimiento ningún agente está trabajando: todo sandbox `agent-issue-*` es huérfano.
 */
export async function maintain(deps: MaintainDeps, { dryRun }: { dryRun: boolean }): Promise<MaintenanceReport> {
  const report: MaintenanceReport = {
    dryRun,
    sandboxes: [],
    logs: [],
    workDirs: [],
    recovered: [],
    retriggered: [],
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

  for (const name of (await deps.sbx.list()).filter((sandbox) => AGENT_SANDBOX.test(sandbox))) {
    await apply("sandbox", report.sandboxes, name, () => deps.sbx.remove(name));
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

  deps.log(
    `${dryRun ? "[dry-run] " : ""}sandboxes: ${report.sandboxes.length} · logs: ${report.logs.length} · ` +
      `TASK.md: ${report.workDirs.length} · recuperadas: ${report.recovered.length} · ` +
      `reintentadas: ${report.retriggered.length} · errores: ${report.errors.length}`,
  );
  return report;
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
