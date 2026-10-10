import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../../src/config/config.js";
import { maintain, type MaintainDeps } from "../../src/orchestrator/maintain.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-10-10T12:00:00Z");

function setup({
  sandboxes = ["agent-issue-7", "edcilo-notes", "agent-issue-x", "agent-issue-12"],
  logs = [] as { name: string; ageDays: number }[],
  work = [] as { name: string; ageDays: number; dir?: boolean }[],
} = {}) {
  const removedPaths: string[] = [];
  const entries: Record<string, { name: string; path: string; mtimeMs: number; isDirectory: boolean }[]> = {
    "/logs": logs.map(({ name, ageDays }) => ({ name, path: `/logs/${name}`, mtimeMs: NOW - ageDays * DAY, isDirectory: false })),
    "/work": work.map(({ name, ageDays, dir = true }) => ({
      name,
      path: `/work/${name}`,
      mtimeMs: NOW - ageDays * DAY,
      isDirectory: dir,
    })),
  };
  const deps: MaintainDeps = {
    config: loadConfig({ GH_TOKEN: "t", AGENT_LOGS_DIR: "/logs", AGENT_WORK_DIR: "/work" }),
    sbx: { list: vi.fn(async () => sandboxes), remove: vi.fn(async () => {}) },
    fs: {
      list: vi.fn(async (dir: string) => entries[dir] ?? []),
      remove: vi.fn(async (path: string) => void removedPaths.push(path)),
    },
    now: () => NOW,
    log: () => {},
  };
  return { deps, removedPaths };
}

function withGithub(
  deps: MaintainDeps,
  { working = [] as number[], ready = [] as number[], labeledHoursAgo = {} as Record<number, number | undefined> } = {},
) {
  deps.github = {
    openIssuesWithLabel: vi.fn(async (label: string) => (label === "agent:working" ? working : label === "agent:ready" ? ready : [])),
    lastLabeledAt: vi.fn(async (issue: number) => {
      const hours = labeledHoursAgo[issue];
      return hours === undefined ? undefined : NOW - hours * 60 * 60 * 1000;
    }),
    recover: vi.fn(async () => ({ outcome: "recovered" as const, sandboxRemoved: false })),
    retrigger: vi.fn(async () => {}),
  };
  return deps.github;
}

describe("maintain: limpieza", () => {
  it("elimina solo los sandboxes agent-issue-<n>", async () => {
    const { deps } = setup();

    const report = await maintain(deps, { dryRun: false });

    expect(report.sandboxes).toEqual(["agent-issue-7", "agent-issue-12"]);
    expect(deps.sbx.remove).toHaveBeenCalledTimes(2);
    expect(deps.sbx.remove).toHaveBeenCalledWith("agent-issue-7");
    expect(deps.sbx.remove).not.toHaveBeenCalledWith("edcilo-notes");
  });

  it("borra logs del agente con más de 30 días", async () => {
    const { deps, removedPaths } = setup({
      logs: [
        { name: "issue-8-2026-08-01T00-00-00-000Z.json", ageDays: 70 },
        { name: "issue-8-2026-08-01T00-00-00-000Z.events.jsonl", ageDays: 70 },
        { name: "issue-15-2026-10-10T05-50-14-718Z.json", ageDays: 0 },
        { name: "notas-personales.txt", ageDays: 90 },
      ],
    });

    const report = await maintain(deps, { dryRun: false });

    expect(report.logs).toEqual([
      "issue-8-2026-08-01T00-00-00-000Z.json",
      "issue-8-2026-08-01T00-00-00-000Z.events.jsonl",
    ]);
    expect(removedPaths).toEqual([
      "/logs/issue-8-2026-08-01T00-00-00-000Z.json",
      "/logs/issue-8-2026-08-01T00-00-00-000Z.events.jsonl",
    ]);
  });

  it("borra carpetas issue-<n> de TASK.md con más de 30 días, solo si son directorios", async () => {
    const { deps, removedPaths } = setup({
      work: [
        { name: "issue-4", ageDays: 45 },
        { name: "issue-15", ageDays: 2 },
        { name: "issue-9", ageDays: 45, dir: false },
        { name: "otra", ageDays: 45 },
      ],
    });

    const report = await maintain(deps, { dryRun: false });

    expect(report.workDirs).toEqual(["issue-4"]);
    expect(removedPaths).toEqual(["/work/issue-4"]);
  });

  it("respeta AGENT_RETENTION_DAYS", async () => {
    const { deps } = setup({ logs: [{ name: "issue-1-x.json", ageDays: 8 }] });
    deps.config = loadConfig({ GH_TOKEN: "t", AGENT_LOGS_DIR: "/logs", AGENT_WORK_DIR: "/work", AGENT_RETENTION_DAYS: "7" });

    await expect(maintain(deps, { dryRun: false })).resolves.toMatchObject({ logs: ["issue-1-x.json"] });
  });

  it("dry-run reporta lo mismo sin eliminar nada", async () => {
    const { deps, removedPaths } = setup({
      logs: [{ name: "issue-8-old.json", ageDays: 70 }],
      work: [{ name: "issue-4", ageDays: 45 }],
    });

    const report = await maintain(deps, { dryRun: true });

    expect(report).toMatchObject({
      dryRun: true,
      sandboxes: ["agent-issue-7", "agent-issue-12"],
      logs: ["issue-8-old.json"],
      workDirs: ["issue-4"],
    });
    expect(deps.sbx.remove).not.toHaveBeenCalled();
    expect(removedPaths).toEqual([]);
  });

  it("un error al eliminar un elemento se reporta y no detiene el resto", async () => {
    const { deps } = setup({ logs: [{ name: "issue-8-old.json", ageDays: 70 }] });
    vi.mocked(deps.sbx.remove).mockRejectedValueOnce(new Error("daemon caído"));

    const report = await maintain(deps, { dryRun: false });

    expect(report.sandboxes).toEqual(["agent-issue-12"]);
    expect(report.errors).toEqual(["sandbox agent-issue-7: daemon caído"]);
    expect(report.logs).toEqual(["issue-8-old.json"]);
  });
});

describe("maintain: tareas atascadas y expiradas", () => {
  it("recupera los issues abiertos en agent:working", async () => {
    const { deps } = setup({ sandboxes: [] });
    const github = withGithub(deps, { working: [12, 14] });

    const report = await maintain(deps, { dryRun: false });

    expect(report.recovered).toEqual([12, 14]);
    expect(github.recover).toHaveBeenCalledWith(12);
    expect(github.recover).toHaveBeenCalledWith(14);
  });

  it("vuelve a disparar agent:ready con más de 24 h", async () => {
    const { deps } = setup({ sandboxes: [] });
    const github = withGithub(deps, { ready: [20, 21, 22], labeledHoursAgo: { 20: 30, 21: 2 } });

    const report = await maintain(deps, { dryRun: false });

    expect(report.retriggered).toEqual([20]);
    expect(github.retrigger).toHaveBeenCalledTimes(1);
    expect(github.retrigger).toHaveBeenCalledWith(20);
  });

  it("respeta AGENT_READY_EXPIRY_HOURS", async () => {
    const { deps } = setup({ sandboxes: [] });
    deps.config = loadConfig({ GH_TOKEN: "t", AGENT_READY_EXPIRY_HOURS: "1" });
    withGithub(deps, { ready: [21], labeledHoursAgo: { 21: 2 } });

    await expect(maintain(deps, { dryRun: false })).resolves.toMatchObject({ retriggered: [21] });
  });

  it("dry-run lista sin recuperar ni reintentar", async () => {
    const { deps } = setup({ sandboxes: [] });
    const github = withGithub(deps, { working: [12], ready: [20], labeledHoursAgo: { 20: 30 } });

    const report = await maintain(deps, { dryRun: true });

    expect(report).toMatchObject({ recovered: [12], retriggered: [20] });
    expect(github.recover).not.toHaveBeenCalled();
    expect(github.retrigger).not.toHaveBeenCalled();
  });

  it("un error en un issue se reporta y no detiene el resto", async () => {
    const { deps } = setup({ sandboxes: [] });
    const github = withGithub(deps, { working: [12, 14] });
    vi.mocked(github.recover).mockRejectedValueOnce(new Error("API caída"));

    const report = await maintain(deps, { dryRun: false });

    expect(report.recovered).toEqual([14]);
    expect(report.errors).toEqual(["recover #12: API caída"]);
  });

  it("sin dependencias de GitHub solo limpia", async () => {
    const { deps } = setup({ sandboxes: [] });

    await expect(maintain(deps, { dryRun: false })).resolves.toMatchObject({ recovered: [], retriggered: [] });
  });
});

