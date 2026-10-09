import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../../src/config/config.js";
import type { RawIssue } from "../../src/github/issues.js";
import { cleanupClosedTask, type CloseDeps } from "../../src/orchestrator/close.js";

function setup(state: string, labels: string[]) {
  const removed: string[] = [];
  const issue: RawIssue = {
    number: 6,
    title: "x",
    html_url: "u",
    state,
    user: { login: "edcilo" },
    labels: labels.map((name) => ({ name })),
  };
  const deps: CloseDeps = {
    config: loadConfig({ GH_TOKEN: "t" }),
    issues: { getIssue: vi.fn(async () => issue), listComments: vi.fn(async () => []) },
    labels: {
      addLabels: vi.fn(async () => {}),
      removeLabel: vi.fn(async (_n: number, label: string) => void removed.push(label)),
    },
    log: () => {},
  };
  return { deps, removed };
}

describe("cleanupClosedTask", () => {
  it("quita todas las etiquetas agent:* de un issue cerrado", async () => {
    const { deps, removed } = setup("closed", ["agent:review", "bug", "agent:changed", "model:opus"]);

    await expect(cleanupClosedTask(deps, 6)).resolves.toEqual({
      outcome: "cleaned",
      removed: ["agent:review", "agent:changed"],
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

    await expect(cleanupClosedTask(deps, 6)).resolves.toEqual({ outcome: "cleaned", removed: [] });
    expect(deps.labels.removeLabel).not.toHaveBeenCalled();
  });

  it("no toca etiquetas que solo se parecen (agent:otra)", async () => {
    const { deps, removed } = setup("closed", ["agent:otra", "agent:failed"]);

    await cleanupClosedTask(deps, 6);

    expect(removed).toEqual(["agent:failed"]);
  });
});
