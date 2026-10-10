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
