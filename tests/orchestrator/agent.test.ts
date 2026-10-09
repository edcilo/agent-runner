import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createSimulatedAgent } from "../../src/orchestrator/agent.js";
import { createWorkspace } from "../../src/orchestrator/workspace.js";
import type { Task } from "../../src/github/task.js";

const task = { number: 7 } as Task;

describe("createSimulatedAgent", () => {
  it("success devuelve éxito sin PR", async () => {
    await expect(createSimulatedAgent("success").run({ task, taskFile: "x" })).resolves.toEqual({
      status: "success",
    });
  });

  it("failure devuelve un fallo con motivo", async () => {
    const result = await createSimulatedAgent("failure").run({ task, taskFile: "x" });

    expect(result).toMatchObject({ status: "failure", reason: expect.stringContaining("simulad") });
  });
});

describe("createWorkspace", () => {
  let base: string | undefined;
  afterEach(async () => {
    if (base) await rm(base, { recursive: true, force: true });
  });

  it("escribe TASK.md en <base>/issue-<n>/ y devuelve la ruta absoluta", async () => {
    base = await mkdtemp(join(tmpdir(), "agent-runner-"));

    const path = await createWorkspace(base).writeTaskFile(7, "# Tarea");

    expect(path).toBe(join(base, "issue-7", "TASK.md"));
    await expect(readFile(path, "utf8")).resolves.toBe("# Tarea");
  });

  it("sobrescribe TASK.md en una reejecución", async () => {
    base = await mkdtemp(join(tmpdir(), "agent-runner-"));
    const workspace = createWorkspace(base);

    await workspace.writeTaskFile(7, "v1");
    const path = await workspace.writeTaskFile(7, "v2");

    await expect(readFile(path, "utf8")).resolves.toBe("v2");
  });
});
