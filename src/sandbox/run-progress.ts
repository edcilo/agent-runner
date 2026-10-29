import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { parseProgress, type Progress } from "./progress.js";
import { stamp, type RunRecord } from "./run-log.js";
import type { SlotOwner } from "./slots.js";

/**
 * - `starting`: ocupa un lugar pero aún no abre su log (prepara el sandbox).
 * - `running`: ocupa un lugar y Claude Code no ha terminado.
 * - `finished`: hay evento `result` o el `.json` final de la ejecución.
 * - `interrupted`: sin resultado y ya no ocupa lugar (el proceso murió o lo cancelaron).
 */
export type RunState = "starting" | "running" | "finished" | "interrupted";

export interface RunProgress {
  issue: number;
  state: RunState;
  /** `events.jsonl` de la ejecución (no lo hay mientras se prepara). */
  eventsFile?: string;
  /** Desde cuándo ocupa su lugar, si lo ocupa. */
  slotSince?: string;
  progress: Progress;
  /** Registro final (`issue-<n>-<fin>.json`), si ya se escribió. */
  record?: RunRecord;
  prUrl?: string;
}

export interface RunProgressDeps {
  logsDir: string;
  /** `owner/name`, para reconocer su lugar entre los de todos los repos. */
  repo: string;
  /** Quién ocupa cada lugar del límite global. */
  busy(): Promise<SlotOwner[]>;
}

/** La ejecución más reciente del issue en esta Mac (Fase 10, D2 y D3); undefined si no hay. */
export async function readRunProgress(deps: RunProgressDeps, issue: number): Promise<RunProgress | undefined> {
  const names = await readdir(deps.logsDir).catch(() => [] as string[]);
  const eventsPattern = new RegExp(`^issue-${issue}-(.+)\\.events\\.jsonl$`);
  // El nombre lleva el inicio en ISO (sin `:` ni `.`): el orden de texto es el cronológico.
  const latest = names
    .flatMap((name) => {
      const stamp = eventsPattern.exec(name)?.[1];
      return stamp ? [{ name, stamp }] : [];
    })
    .sort((a, b) => b.stamp.localeCompare(a.stamp))[0];

  const slot = (await deps.busy()).find((owner) => owner.repo === deps.repo && owner.issue === issue);
  const slotSince = slot ? { slotSince: slot.startedAt } : {};

  // El lugar se toma antes de abrir el log: uno tomado después del último log es una ejecución nueva.
  if (slot && (!latest || stamp(slot.startedAt) > latest.stamp)) {
    return { issue, state: "starting", ...slotSince, progress: parseProgress("") };
  }
  if (!latest) return undefined;

  const eventsFile = join(deps.logsDir, latest.name);
  const progress = parseProgress(await readFile(eventsFile, "utf8"));
  const record = await findRecord(deps.logsDir, names, issue, latest.stamp);
  const prUrl = record?.result.prUrl;
  const state: RunState = progress.result || record ? "finished" : slot ? "running" : "interrupted";

  return {
    issue,
    state,
    eventsFile,
    ...slotSince,
    progress,
    ...(record ? { record } : {}),
    ...(prUrl ? { prUrl } : {}),
  };
}

/** El `.json` final cuyo inicio coincide con el del log de eventos. */
async function findRecord(dir: string, names: string[], issue: number, startStamp: string): Promise<RunRecord | undefined> {
  const recordPattern = new RegExp(`^issue-${issue}-.+\\.json$`);
  for (const name of names.filter((n) => recordPattern.test(n))) {
    try {
      const record = JSON.parse(await readFile(join(dir, name), "utf8")) as RunRecord;
      if (typeof record.startedAt === "string" && record.result && stamp(record.startedAt) === startStamp) return record;
    } catch {
      // Ilegible: no es el registro de esta ejecución.
    }
  }
  return undefined;
}
