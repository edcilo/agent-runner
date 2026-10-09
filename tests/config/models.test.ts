import { describe, expect, it, vi } from "vitest";
import { MODEL_LABELS, selectModel } from "../../src/config/models.js";

describe("MODEL_LABELS", () => {
  it("define model:opus y model:sonnet", () => {
    expect(MODEL_LABELS).toEqual({ "model:opus": "claude-opus-5-5", "model:sonnet": "claude-sonnet-5-5" });
  });
});

describe("selectModel", () => {
  it("usa el modelo predeterminado si no hay etiqueta de modelo", () => {
    expect(selectModel(["agent:ready", "bug"], "claude-opus-5-5")).toBe("claude-opus-5-5");
  });

  it("usa el modelo de la etiqueta", () => {
    expect(selectModel(["agent:ready", "model:sonnet"], "claude-opus-5-5")).toBe("claude-sonnet-5-5");
  });

  it("si hay varias, gana la primera conocida", () => {
    expect(selectModel(["model:opus", "model:sonnet"], "x")).toBe("claude-opus-5-5");
  });

  it("ignora etiquetas model:* desconocidas y avisa", () => {
    const warn = vi.fn();

    expect(selectModel(["model:gpt", "model:sonnet"], "claude-opus-5-5", warn)).toBe("claude-sonnet-5-5");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"model:gpt"'));
  });
});
