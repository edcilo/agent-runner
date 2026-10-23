import { describe, expect, it, vi } from "vitest";
import { testConfig } from "../helpers/config.js";
import type { RawIssue } from "../../src/github/issues.js";
import { cleanupClosedTask, type CloseDeps } from "../../src/orchestrator/close.js";

function setup(state: string, labels: string[], { branch = false, openPr = false } = {}) {
  const removed: string[] = [];
  const deletedBranches: string[] = [];
  const issue: RawIssue = {
    number: 6,
    title: "x",
    html_url: "u",
    state,
    user: { login: "edcilo" },
    labels: labels.map((name) => ({ name })),
  };
  const deps: CloseDeps = {
    config: testConfig(),
    issues: { getIssue: vi.fn(async () => issue), listComments: vi.fn(async () => []) },
    labels: {
      addLabels: vi.fn(async () => {}),
      removeLabel: vi.fn(async (_n: number, label: string) => void removed.push(label)),
    },
    branches: {
      find: vi.fn(async (name: string) => (branch ? { name, url: `https://github.com/x/y/tree/${name}` } : undefined)),
      remove: vi.fn(async (name: string) => void deletedBranches.push(name)),
    },
    pulls: { findOpen: vi.fn(async () => (openPr ? { number: 11, url: "https://github.com/x/y/pull/11", draft: true, base: "main" } : undefined)) },
    log: () => {},
  };
  return { deps, removed, deletedBranches };
}

describe("cleanupClosedTask", () => {
  it("quita todas las etiquetas agent:* de un issue cerrado", async () => {
    const { deps, removed } = setup("closed", ["agent:review", "bug", "agent:changed", "model:opus"]);

    await expect(cleanupClosedTask(deps, 6)).resolves.toEqual({
      outcome: "cleaned",
      removed: ["agent:review", "agent:changed"],
      branch: "none",
    });
    expect(removed).toEqual(["agent:review", "agent:changed"]);
  });

  it("no hace nada si el issue sigue abierto", async () => {
    const { deps, removed } = setup("open", ["agent:working"]);

    await expect(cleanupClosedTask(deps, 6)).resolves.toEqual({ outcome: "skipped", reason: "open" });
    expect(removed).toEqual([]);
  });

  it("un issue cerrado sin etiquetas agent:* no llama a la API", async () => {
    const { deps } = setup("closed", ["bug"]);

    await expect(cleanupClosedTask(deps, 6)).resolves.toEqual({ outcome: "cleaned", removed: [], branch: "none" });
    expect(deps.labels.removeLabel).not.toHaveBeenCalled();
  });

  it("no toca etiquetas que solo se parecen (agent:otra)", async () => {
    const { deps, removed } = setup("closed", ["agent:otra", "agent:failed"]);

    await cleanupClosedTask(deps, 6);

    expect(removed).toEqual(["agent:failed"]);
  });

  describe("rama del agente (D10)", () => {
    it("borra la rama si existe y no tiene un PR abierto", async () => {
      const { deps, deletedBranches } = setup("closed", ["agent:failed"], { branch: true });

      await expect(cleanupClosedTask(deps, 6)).resolves.toMatchObject({ branch: "deleted" });
      expect(deletedBranches).toEqual(["agent/issue-6"]);
      expect(deps.pulls.findOpen).toHaveBeenCalledWith("agent/issue-6");
    });

    it("conserva la rama si tiene un PR abierto", async () => {
      const { deps, deletedBranches } = setup("closed", ["agent:failed"], { branch: true, openPr: true });

      await expect(cleanupClosedTask(deps, 6)).resolves.toMatchObject({ branch: "kept" });
      expect(deletedBranches).toEqual([]);
    });

    it("no consulta PRs si la rama no existe", async () => {
      const { deps } = setup("closed", ["agent:review"]);

      await cleanupClosedTask(deps, 6);

      expect(deps.pulls.findOpen).not.toHaveBeenCalled();
    });

    it("con el issue abierto no toca la rama", async () => {
      const { deps, deletedBranches } = setup("open", ["agent:working"], { branch: true });

      await cleanupClosedTask(deps, 6);

      expect(deps.branches.find).not.toHaveBeenCalled();
      expect(deletedBranches).toEqual([]);
    });
  });
});

