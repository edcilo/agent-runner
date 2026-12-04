import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { formatDuration, formatTokens } from "./claude-output.js";
import { parseProgress, type Progress, type ProgressLine, type ProgressResult } from "./progress.js";
import { stamp, type RunRecord } from "./run-log.js";
import type { SlotOwner } from "./slots.js";
import { cliMessages } from "../messages.js";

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
  /** Inicio de la ejecución (el del nombre del log). */
  startedAt?: string;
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
    startedAt: unstamp(latest.stamp),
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

/** Inverso de `stamp`: `2026-10-29T12-53-49-981Z` → `2026-10-29T12:53:49.981Z`. */
function unstamp(value: string): string {
  return value.replace(/T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/, "T$1:$2:$3.$4Z");
}

/** Líneas que muestra `progress` sin `--all` (D5). */
export const PROGRESS_TAIL = 20;

export interface FormatOptions {
  repo: string;
  now: number;
  all?: boolean;
}

/** Texto de `agent-runner progress` (Fase 10, D4 y D5). Horas en UTC, como `status`. */
export function formatRunProgress(run: RunProgress, { repo, now, all = false }: FormatOptions): string {
  const header = formatRunHeader(run, { repo, now });
  if (run.state === "starting") return header.join("\n");
  return [...header, "", ...formatRunLines(run.progress.lines, all), "", `Log: ${run.eventsFile}`].join("\n");
}

/** Estado, tiempos, consumo, PR y sugerencia; sin las líneas. */
export function formatRunHeader(run: RunProgress, { repo, now }: Omit<FormatOptions, "all">): string[] {
  const m = cliMessages().progress;
  const title = `#${run.issue} · ${repo} · ${stateLabel(run)}`;
  if (run.state === "starting") return [title, m.preparing];

  const { progress, record } = run;
  const result = progress.result;
  const header = [
    ...(progress.model ? [m.model(progress.model)] : []),
    ...(run.startedAt ? [m.started(run.startedAt.slice(0, 19).replace("T", " "))] : []),
    timing(run, now),
  ].filter(Boolean);
  const usage = result
    ? `${turns(result.numTurns)} · ${formatTokens(result.tokens)} tokens · ≈ $${result.costUsd.toFixed(2)} USD`
    : `${turns(progress.turns)} · ≈ ${formatTokens(progress.tokens)} tokens` +
      (run.state === "running" ? m.costLater : "");

  return [
    title,
    header.join(" · "),
    usage,
    ...(run.prUrl ? [`PR: ${run.prUrl}`] : []),
    ...(record?.result.status === "failure" && record.result.hint ? [m.whatToDo(record.result.hint)] : []),
  ];
}

/** Las últimas `PROGRESS_TAIL` líneas (todas con `all`), con aviso de las ocultas. */
export function formatRunLines(lines: ProgressLine[], all: boolean): string[] {
  const shown = all ? lines : lines.slice(-PROGRESS_TAIL);
  const hidden = lines.length - shown.length;
  const m = cliMessages().progress;
  return [
    ...(hidden > 0 ? [m.hidden(hidden)] : []),
    ...(shown.length > 0 ? shown.map(formatLine) : [m.noActivity]),
  ];
}

function stateLabel(run: RunProgress): string {
  const m = cliMessages().progress;
  switch (run.state) {
    case "starting":
      return m.starting(clock(run.slotSince));
    case "running":
      return m.running;
    case "interrupted":
      return m.interrupted;
    case "finished": {
      const outcome = run.record?.result;
      if (outcome) return outcome.status === "success" ? m.finishedOk : m.finishedFailed(`(${outcome.kind}): ${outcome.reason}`);
      return run.progress.result?.ok ? m.finishedOk : m.finishedFailed(`(${run.progress.result?.subtype ?? m.noResult})`);
    }
  }
}

function timing(run: RunProgress, now: number): string {
  const m = cliMessages().progress;
  if (run.state === "finished") {
    const ms = run.record?.durationMs ?? run.progress.result?.durationMs;
    return ms === undefined ? "" : m.took(formatDuration(ms));
  }
  if (run.state === "interrupted") {
    const last = run.progress.lastEventAt;
    return last ? m.lastEvent(clock(last)) : "";
  }
  return run.startedAt ? m.elapsed(formatDuration(Math.max(0, now - Date.parse(run.startedAt)))) : "";
}

export function formatLine(line: ProgressLine): string {
  const icon = line.kind === "text" ? "💬" : "🔧";
  return `${clock(line.at) || "--:--:--"}  ${icon} ${line.text}${line.failed ? " ✗" : ""}`;
}

/** `HH:MM:SS` de una fecha ISO (UTC). */
function clock(iso: string | undefined): string {
  return iso?.slice(11, 19) ?? "";
}

const turns = (n: number) => cliMessages().progress.turns(n);

/** `progress --json` (D7): estado, encabezado y líneas; del registro final solo el desenlace. */
export function runProgressJson(run: RunProgress, repo: string) {
  const outcome = run.record?.result;
  const { model, turns: numTurns, tokens, lines, result } = run.progress;
  return {
    repo,
    issue: run.issue,
    state: run.state,
    ...(run.startedAt ? { startedAt: run.startedAt } : {}),
    ...(run.slotSince ? { slotSince: run.slotSince } : {}),
    ...(run.eventsFile ? { eventsFile: run.eventsFile } : {}),
    ...(model ? { model } : {}),
    turns: numTurns,
    tokens,
    ...(result ? { result: result satisfies ProgressResult } : {}),
    ...(outcome
      ? {
          outcome:
            outcome.status === "success"
              ? { status: outcome.status }
              : { status: outcome.status, kind: outcome.kind, reason: outcome.reason },
        }
      : {}),
    ...(run.prUrl ? { prUrl: run.prUrl } : {}),
    lines,
  };
}
