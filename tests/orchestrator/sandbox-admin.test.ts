import { describe, expect, it, vi } from "vitest";
import { formatSandboxList, listSandboxes, resetSandbox, type ResetDeps } from "../../src/orchestrator/sandbox-admin.js";

const OWN = "agent-docker-sandbox-test";
const NOW = Date.parse("2026-10-15T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

function resetSetup({ sandboxes = [OWN], working = [] as number[] } = {}) {
  const deps: ResetDeps = {
    sandboxName: OWN,
    sbx: { list: vi.fn(async () => sandboxes), remove: vi.fn(async () => {}) },
    sandboxState: { read: vi.fn(), write: vi.fn(), remove: vi.fn(async () => {}) },
    workingIssues: vi.fn(async () => working),
    log: () => {},
  };
  return deps;
}

describe("resetSandbox", () => {
  it("elimina el sandbox del repositorio y sus metadatos", async () => {
    const deps = resetSetup();

    await expect(resetSandbox(deps, { force: false })).resolves.toEqual({ sandbox: OWN, removed: true });
    expect(deps.sbx.remove).toHaveBeenCalledWith(OWN);
    expect(deps.sandboxState.remove).toHaveBeenCalled();
  });

  it("si no existe, solo borra los metadatos", async () => {
    const deps = resetSetup({ sandboxes: ["agent-otro"] });

    await expect(resetSandbox(deps, { force: false })).resolves.toEqual({ sandbox: OWN, removed: false });
    expect(deps.sbx.remove).not.toHaveBeenCalled();
    expect(deps.sandboxState.remove).toHaveBeenCalled();
  });

  it("se niega si hay una tarea en curso", async () => {
    const deps = resetSetup({ working: [21] });

    await expect(resetSandbox(deps, { force: false })).rejects.toThrow(/#21.*--force/s);
    expect(deps.sbx.remove).not.toHaveBeenCalled();
  });

  it("con --force elimina aunque haya una tarea en curso", async () => {
    const deps = resetSetup({ working: [21] });

    await expect(resetSandbox(deps, { force: true })).resolves.toMatchObject({ removed: true });
  });
});

describe("listSandboxes", () => {
  it("muestra los sandboxes agent-* con estado, repositorio y antigüedad", async () => {
    const rows = await listSandboxes({
      sbx: {
        listDetailed: vi.fn(async () => [
          { name: OWN, status: "stopped" },
          { name: "agent-huerfano", status: "running" },
          { name: "edcilo-notes", status: "stopped" },
        ]),
      },
      states: vi.fn(async () => [
        { repo: "edcilo/docker-sandbox-test", sandbox: OWN, meta: { createdAt: new Date(NOW - 3 * DAY).toISOString() } },
        { repo: "edcilo/sin-sandbox", sandbox: "agent-sin-sandbox", meta: { createdAt: new Date(NOW).toISOString() } },
      ]),
      now: () => NOW,
    });

    expect(rows).toEqual([
      { sandbox: OWN, status: "stopped", repo: "edcilo/docker-sandbox-test", createdAt: new Date(NOW - 3 * DAY).toISOString(), ageDays: 3 },
      { sandbox: "agent-huerfano", status: "running" },
    ]);
  });

  it("formatea la lista como tabla legible", () => {
    const text = formatSandboxList([
      { sandbox: OWN, status: "stopped", repo: "edcilo/docker-sandbox-test", createdAt: "2026-10-12T12:00:00.000Z", ageDays: 3 },
      { sandbox: "agent-huerfano", status: "running" },
    ]);

    expect(text).toContain(OWN);
    expect(text).toContain("edcilo/docker-sandbox-test");
    expect(text).toContain("3 días");
    expect(text).toMatch(/agent-huerfano.*running.*—/);
    expect(formatSandboxList([])).toMatch(/No hay sandboxes/);
  });
});
