import { describe, expect, it, vi } from "vitest";
import { LABELS } from "../../src/config/config.js";
import {
  applyAgentState,
  clearFlag,
  createLabelGateway,
  planAgentState,
  setFlag,
  type LabelGateway,
} from "../../src/github/labels.js";

function fakeGateway(): LabelGateway & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    addLabels: vi.fn(async (_n: number, labels: string[]) => {
      calls.push(`add:${labels.join(",")}`);
    }),
    removeLabel: vi.fn(async (_n: number, label: string) => {
      calls.push(`remove:${label}`);
    }),
  };
}

describe("planAgentState", () => {
  it("agrega el estado destino y quita el anterior", () => {
    expect(planAgentState(["agent:ready", "bug"], "working", LABELS)).toEqual({
      add: ["agent:working"],
      remove: ["agent:ready"],
    });
  });

  it("quita todos los estados sobrantes si hay más de uno", () => {
    expect(planAgentState(["agent:ready", "agent:failed"], "review", LABELS)).toEqual({
      add: ["agent:review"],
      remove: ["agent:ready", "agent:failed"],
    });
  });

  it("no agrega el destino si ya está", () => {
    expect(planAgentState(["agent:working"], "working", LABELS)).toEqual({ add: [], remove: [] });
  });

  it("no toca agent:changed ni etiquetas ajenas al flujo", () => {
    expect(planAgentState(["agent:working", "agent:changed", "bug"], "review", LABELS)).toEqual({
      add: ["agent:review"],
      remove: ["agent:working"],
    });
  });
});

describe("applyAgentState", () => {
  it("agrega primero y quita después, y devuelve las etiquetas resultantes", async () => {
    const gateway = fakeGateway();

    const labels = await applyAgentState(gateway, 7, ["agent:ready", "bug"], "working", LABELS);

    expect(gateway.calls).toEqual(["add:agent:working", "remove:agent:ready"]);
    expect(gateway.addLabels).toHaveBeenCalledWith(7, ["agent:working"]);
    expect(labels).toEqual(["bug", "agent:working"]);
  });

  it("no llama a la API si no hay cambios", async () => {
    const gateway = fakeGateway();

    await applyAgentState(gateway, 7, ["agent:review"], "review", LABELS);

    expect(gateway.calls).toEqual([]);
  });
});

describe("setFlag / clearFlag", () => {
  it("setFlag agrega la bandera solo si no está", async () => {
    const gateway = fakeGateway();

    expect(await setFlag(gateway, 7, ["agent:working"], LABELS.changed)).toEqual([
      "agent:working",
      "agent:changed",
    ]);
    expect(await setFlag(gateway, 7, ["agent:changed"], LABELS.changed)).toEqual(["agent:changed"]);
    expect(gateway.calls).toEqual(["add:agent:changed"]);
  });

  it("clearFlag quita la bandera solo si está", async () => {
    const gateway = fakeGateway();

    expect(await clearFlag(gateway, 7, ["agent:changed", "bug"], LABELS.changed)).toEqual(["bug"]);
    expect(await clearFlag(gateway, 7, ["bug"], LABELS.changed)).toEqual(["bug"]);
    expect(gateway.calls).toEqual(["remove:agent:changed"]);
  });
});

describe("createLabelGateway", () => {
  const repo = { owner: "edcilo", repo: "docker-sandbox-test" };

  it("agrega etiquetas con issues.addLabels", async () => {
    const addLabels = vi.fn().mockResolvedValue({});
    const octokit = { rest: { issues: { addLabels, removeLabel: vi.fn() } } };

    await createLabelGateway(octokit as never, repo).addLabels(7, ["agent:working"]);

    expect(addLabels).toHaveBeenCalledWith({ ...repo, issue_number: 7, labels: ["agent:working"] });
  });

  it("quita etiquetas con issues.removeLabel", async () => {
    const removeLabel = vi.fn().mockResolvedValue({});
    const octokit = { rest: { issues: { addLabels: vi.fn(), removeLabel } } };

    await createLabelGateway(octokit as never, repo).removeLabel(7, "agent:ready");

    expect(removeLabel).toHaveBeenCalledWith({ ...repo, issue_number: 7, name: "agent:ready" });
  });

  it("tolera quitar una etiqueta que ya no existe (404)", async () => {
    const removeLabel = vi.fn().mockRejectedValue(Object.assign(new Error("Not Found"), { status: 404 }));
    const octokit = { rest: { issues: { addLabels: vi.fn(), removeLabel } } };

    await expect(createLabelGateway(octokit as never, repo).removeLabel(7, "agent:ready")).resolves.toBeUndefined();
  });

  it("propaga otros errores al quitar", async () => {
    const removeLabel = vi.fn().mockRejectedValue(Object.assign(new Error("Forbidden"), { status: 403 }));
    const octokit = { rest: { issues: { addLabels: vi.fn(), removeLabel } } };

    await expect(createLabelGateway(octokit as never, repo).removeLabel(7, "agent:ready")).rejects.toThrow(
      "Forbidden",
    );
  });
});
