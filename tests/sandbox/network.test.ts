import { describe, expect, it, vi } from "vitest";
import { syncNetwork } from "../../src/sandbox/network.js";

function fakeSbx(current: string[]) {
  return {
    networkRules: vi.fn(async () => current),
    allowNetwork: vi.fn(async () => {}),
    removeNetwork: vi.fn(async () => {}),
  };
}

describe("syncNetwork", () => {
  it("sin sandbox.network no toca las reglas (respeta las agregadas a mano)", async () => {
    const sbx = fakeSbx(["manual.example.com"]);

    await expect(syncNetwork(sbx, "agent-x", undefined)).resolves.toBeUndefined();
    expect(sbx.networkRules).not.toHaveBeenCalled();
    expect(sbx.allowNetwork).not.toHaveBeenCalled();
    expect(sbx.removeNetwork).not.toHaveBeenCalled();
  });

  it("agrega las que faltan y quita las que sobran", async () => {
    const sbx = fakeSbx(["jestjs.io", "viejo.example.com"]);

    await expect(syncNetwork(sbx, "agent-x", ["jestjs.io", "www.i18next.com", "reactnative.dev"])).resolves.toEqual({
      added: ["www.i18next.com", "reactnative.dev"],
      removed: ["viejo.example.com"],
    });
    expect(sbx.allowNetwork).toHaveBeenCalledExactlyOnceWith("agent-x", ["www.i18next.com", "reactnative.dev"]);
    expect(sbx.removeNetwork).toHaveBeenCalledExactlyOnceWith("agent-x", "viejo.example.com");
  });

  it("si ya coinciden, no cambia nada", async () => {
    const sbx = fakeSbx(["jestjs.io"]);

    await expect(syncNetwork(sbx, "agent-x", ["jestjs.io"])).resolves.toEqual({ added: [], removed: [] });
    expect(sbx.allowNetwork).not.toHaveBeenCalled();
    expect(sbx.removeNetwork).not.toHaveBeenCalled();
  });

  it("una lista vacía quita todas las reglas propias del sandbox", async () => {
    const sbx = fakeSbx(["a.example.com", "b.example.com"]);

    await expect(syncNetwork(sbx, "agent-x", [])).resolves.toEqual({ added: [], removed: ["a.example.com", "b.example.com"] });
    expect(sbx.removeNetwork).toHaveBeenCalledTimes(2);
  });

  it("propaga el error de sbx", async () => {
    const sbx = fakeSbx([]);
    sbx.allowNetwork.mockRejectedValueOnce(new Error("sbx falló"));

    await expect(syncNetwork(sbx, "agent-x", ["jestjs.io"])).rejects.toThrow("sbx falló");
  });
});
