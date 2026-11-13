import { describe, expect, it, vi } from "vitest";
import { testConfig } from "../helpers/config.js";
import { collectStatus, formatStatus, type StatusDeps } from "../../src/orchestrator/status.js";
import type { RunRecord } from "../../src/sandbox/run-log.js";

const NOW = Date.parse("2026-10-10T18:00:00Z");
const DAY = 86_400_000;

const usage = (rateLimit?: object) => ({
  models: ["claude-opus-5-5"],
  numTurns: 9,
  durationMs: 1,
  costUsd: 1.234,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  ...(rateLimit ? { rateLimit } : {}),
});

const run = (issue: number, finishedAt: string, result: RunRecord["result"]): RunRecord => ({
  issue,
  startedAt: finishedAt,
  finishedAt,
  durationMs: 125_000,
  model: "claude-opus-5-5",
  sandbox: `agent-issue-${issue}`,
  mirrorSha: "abc",
  result,
  claude: { exitCode: 0, timedOut: false, stderr: "", events: 3 },
});

function setup() {
  const deps: StatusDeps = {
    config: testConfig(),
    openIssuesWithLabel: vi.fn(async (label: string) =>
      ({ "agent:ready": [21], "agent:working": [], "agent:review": [15, 16], "agent:failed": [30] })[label] ?? [],
    ),
    sbx: { list: vi.fn(async () => ["agent-docker-sandbox-test", "agent-otro-repo", "edcilo-notes"]) },
    recentRuns: vi.fn(async () => [
      run(30, "2026-10-10T17:00:00.000Z", { status: "failure", kind: "usage_limit", reason: "límite", usage: usage() }),
      run(15, "2026-10-10T12:54:37.081Z", {
        status: "success",
        prUrl: "https://github.com/edcilo/docker-sandbox-test/pull/16",
        usage: usage({ fiveHourUtilization: 0.42, sevenDayUtilization: 0.07, resetsAt: 1791676800 }),
      }),
    ]),
    tokens: [
      { name: "AGENT_GH_TOKEN", expiresAt: vi.fn(async () => NOW + 88 * DAY + 1000) },
      { name: "AGENT_SANDBOX_GH_TOKEN", expiresAt: vi.fn(async () => undefined) },
    ],
    slots: vi.fn(async () => [
      { index: 1, busy: true, owner: { repo: "edcilo/otro", issue: 4, pid: 9, startedAt: "2026-10-10T16:00:00.000Z" } },
      { index: 2, busy: false },
    ]),
    now: () => NOW,
  };
  return deps;
}

describe("collectStatus", () => {
  it("reúne issues por estado, sandboxes del agente, ejecuciones recientes y tokens", async () => {
    const status = await collectStatus(setup());

    expect(status.issues).toEqual({ ready: [21], working: [], review: [15, 16], failed: [30] });
    expect(status.sandboxes).toEqual(["agent-docker-sandbox-test"]);
    expect(status.recentRuns[0]).toEqual({
      issue: 30,
      finishedAt: "2026-10-10T17:00:00.000Z",
      durationMs: 125_000,
      outcome: "usage_limit",
      costUsd: 1.234,
    });
    expect(status.recentRuns[1]).toMatchObject({ issue: 15, outcome: "success", prUrl: expect.stringContaining("/pull/16") });
    expect(status.tokens).toEqual([
      { name: "AGENT_GH_TOKEN", expiresAt: new Date(NOW + 88 * DAY + 1000).toISOString(), daysLeft: 88 },
      { name: "AGENT_SANDBOX_GH_TOKEN", expiresAt: null, daysLeft: null },
    ]);
    expect(status.errors).toEqual([]);
  });

  it("muestra qué repo e issue ocupa cada lugar del límite global", async () => {
    const status = await collectStatus(setup());

    expect(status.slots).toEqual([
      { index: 1, busy: true, owner: { repo: "edcilo/otro", issue: 4, pid: 9, startedAt: "2026-10-10T16:00:00.000Z" } },
      { index: 2, busy: false },
    ]);
  });

  it("toma la utilización de Max de la ejecución más reciente que la reporta", async () => {
    const status = await collectStatus(setup());

    expect(status.maxUsage).toEqual({
      fiveHour: 0.42,
      sevenDay: 0.07,
      resetsAt: new Date(1791676800 * 1000).toISOString(),
      issue: 15,
      at: "2026-10-10T12:54:37.081Z",
    });
  });

  it("un error en una sección se reporta y el resto se muestra", async () => {
    const deps = setup();
    vi.mocked(deps.sbx.list).mockRejectedValue(new Error("daemon caído"));

    const status = await collectStatus(deps);

    expect(status.sandboxes).toEqual([]);
    expect(status.errors).toEqual(["sandboxes: daemon caído"]);
    expect(status.issues.review).toEqual([15, 16]);
  });
});

describe("formatStatus", () => {
  it("presenta un resumen legible", async () => {
    const text = formatStatus(await collectStatus(setup()));

    expect(text).toContain("ready: #21");
    expect(text).toContain("review: #15, #16");
    expect(text).toContain("working: —");
    expect(text).toContain("Sandboxes: agent-docker-sandbox-test");
    expect(text).toContain("Lugares de agentes (1 de 2 ocupados)");
    expect(text).toContain("  1: edcilo/otro #4 (desde 2026-10-10T16:00:00.000Z)");
    expect(text).toContain("  2: libre");
    expect(text).toContain("#30  usage_limit  2026-10-10 17:00Z  2m 05s  $1.23");
    expect(text).toContain("#15  success");
    expect(text).toContain("Max: 5 h 42% · 7 días 7%");
    expect(text).toContain("AGENT_GH_TOKEN: vence 2027-01-06 (88 días)");
    expect(text).toContain("AGENT_SANDBOX_GH_TOKEN: sin vencimiento");
  });

  it("sugiere `progress` para cada lugar ocupado con dueño conocido (Fase 10, D9)", async () => {
    const deps = setup();
    vi.mocked(deps.slots).mockResolvedValue([
      { index: 1, busy: true, owner: { repo: "edcilo/otro", issue: 4, pid: 9, startedAt: "2026-10-10T16:00:00.000Z" } },
      { index: 2, busy: false },
      { index: 3, busy: true },
    ]);

    const lines = formatStatus(await collectStatus(deps)).split("\n");
    const start = lines.indexOf("Lugares de agentes (2 de 3 ocupados)");

    expect(lines.slice(start + 1, start + 5)).toEqual([
      "  1: edcilo/otro #4 (desde 2026-10-10T16:00:00.000Z)",
      "     → agent-runner progress --issue 4 --repo edcilo/otro --follow",
      "  2: libre",
      "  3: ocupado",
    ]);
  });
});
