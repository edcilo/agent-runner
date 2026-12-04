import type { Config } from "../config/config.js";
import type { RunRecord } from "../sandbox/run-log.js";
import type { SbxClient } from "../sandbox/sbx.js";
import { formatSlots, type SlotStatus } from "../sandbox/slots.js";
import type { TokenProbe } from "./maintain.js";
import { cliMessages } from "../messages.js";

export interface StatusDeps {
  config: Config;
  openIssuesWithLabel(label: string): Promise<number[]>;
  sbx: Pick<SbxClient, "list">;
  /** Registros de ejecución, el más reciente primero. */
  recentRuns(): Promise<RunRecord[]>;
  tokens: TokenProbe[];
  /** Lugares del límite global de agentes (compartidos por todos los repos de la Mac). */
  slots(): Promise<SlotStatus[]>;
  now: () => number;
}

export interface RunSummary {
  issue: number;
  finishedAt: string;
  durationMs: number;
  /** `success` o el tipo de fallo. */
  outcome: string;
  costUsd?: number;
  prUrl?: string;
}

export interface StatusReport {
  issues: { ready: number[]; working: number[]; review: number[]; failed: number[] };
  sandboxes: string[];
  slots: SlotStatus[];
  recentRuns: RunSummary[];
  /** Utilización de Claude Max según la ejecución más reciente que la reporta (D8'). */
  maxUsage?: { fiveHour?: number; sevenDay?: number; resetsAt?: string; issue: number; at: string };
  tokens: { name: string; expiresAt: string | null; daysLeft: number | null }[];
  errors: string[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Vista rápida del sistema (D8). Cada sección es independiente: un error no oculta el resto. */
export async function collectStatus(deps: StatusDeps): Promise<StatusReport> {
  const report: StatusReport = {
    issues: { ready: [], working: [], review: [], failed: [] },
    sandboxes: [],
    slots: [],
    recentRuns: [],
    tokens: [],
    errors: [],
  };
  const section = async (name: string, action: () => Promise<void>) => {
    try {
      await action();
    } catch (error) {
      report.errors.push(`${name}: ${(error as Error).message}`);
    }
  };

  const sections = cliMessages().status.sections;
  await section(sections.issues, async () => {
    for (const state of ["ready", "working", "review", "failed"] as const) {
      report.issues[state] = await deps.openIssuesWithLabel(deps.config.labels[state]);
    }
  });

  await section(sections.sandboxes, async () => {
    report.sandboxes = (await deps.sbx.list()).filter((name) => name === deps.config.agent.sandboxName);
  });

  await section(sections.slots, async () => {
    report.slots = await deps.slots();
  });

  await section(sections.runs, async () => {
    const runs = await deps.recentRuns();
    report.recentRuns = runs.map(summarize);
    const withLimit = runs.find((run) => run.result.usage?.rateLimit);
    const limit = withLimit?.result.usage?.rateLimit;
    if (withLimit && limit) {
      report.maxUsage = {
        ...(limit.fiveHourUtilization !== undefined ? { fiveHour: limit.fiveHourUtilization } : {}),
        ...(limit.sevenDayUtilization !== undefined ? { sevenDay: limit.sevenDayUtilization } : {}),
        ...(limit.resetsAt !== undefined ? { resetsAt: new Date(limit.resetsAt * 1000).toISOString() } : {}),
        issue: withLimit.issue,
        at: withLimit.finishedAt,
      };
    }
  });

  for (const token of deps.tokens) {
    await section(`token ${token.name}`, async () => {
      const expiresAt = await token.expiresAt();
      report.tokens.push(
        expiresAt === undefined
          ? { name: token.name, expiresAt: null, daysLeft: null }
          : {
              name: token.name,
              expiresAt: new Date(expiresAt).toISOString(),
              daysLeft: Math.floor((expiresAt - deps.now()) / DAY_MS),
            },
      );
    });
  }

  return report;
}

function summarize(run: RunRecord): RunSummary {
  const { result } = run;
  return {
    issue: run.issue,
    finishedAt: run.finishedAt,
    durationMs: run.durationMs,
    outcome: result.status === "success" ? "success" : result.kind,
    ...(result.usage ? { costUsd: result.usage.costUsd } : {}),
    ...(result.prUrl ? { prUrl: result.prUrl } : {}),
  };
}

export function formatStatus(status: StatusReport): string {
  const m = cliMessages().status;
  const issues = (numbers: number[]) => (numbers.length ? numbers.map((n) => `#${n}`).join(", ") : "—");
  const lines = [
    m.openIssues,
    ...(["ready", "working", "review", "failed"] as const).map((state) => `  ${state}: ${issues(status.issues[state])}`),
    "",
    `Sandboxes: ${status.sandboxes.length ? status.sandboxes.join(", ") : "—"}`,
    "",
    m.slots(status.slots.filter((slot) => slot.busy).length, status.slots.length),
    ...formatSlots(status.slots).flatMap((line, index) => {
      const owner = status.slots[index]?.owner;
      // Fase 10 (D9): cómo ver qué hace el agente. Con --repo, porque el lugar puede ser de otro repo.
      return owner
        ? [`  ${line}`, `     → agent-runner progress --issue ${owner.issue} --repo ${owner.repo} --follow`]
        : [`  ${line}`];
    }),
    "",
    m.recentRuns,
    ...(status.recentRuns.length
      ? status.recentRuns.map((run) =>
          [
            `  #${run.issue}`,
            run.outcome,
            `${run.finishedAt.slice(0, 16).replace("T", " ")}Z`,
            duration(run.durationMs),
            ...(run.costUsd !== undefined ? [`$${run.costUsd.toFixed(2)}`] : []),
            ...(run.prUrl ? [run.prUrl] : []),
          ].join("  "),
        )
      : ["  —"]),
    "",
    status.maxUsage
      ? m.max(percent(status.maxUsage.fiveHour), percent(status.maxUsage.sevenDay)) +
        (status.maxUsage.resetsAt ? m.resets(status.maxUsage.resetsAt.slice(0, 16).replace("T", " ")) : "") +
        m.run(status.maxUsage.issue)
      : m.noMax,
    "",
    "Tokens",
    ...status.tokens.map(({ name, expiresAt, daysLeft }) =>
      expiresAt === null
        ? `  ${name}: ${m.noExpiry}`
        : `  ${name}: ${m.expires(expiresAt.slice(0, 10))} (${daysLeft !== null && daysLeft < 0 ? m.expired : m.days(daysLeft ?? 0)})`,
    ),
  ];
  if (status.errors.length) lines.push("", m.errors, ...status.errors.map((error) => `  ${error}`));
  return lines.join("\n");
}

function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

function percent(value: number | undefined): string {
  return value === undefined ? "?" : `${Math.round(value * 100)}%`;
}
