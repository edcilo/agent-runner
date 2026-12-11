import { describe, expect, it, vi } from "vitest";
import { syncMcp } from "../../src/sandbox/mcp.js";

function fakeSbx(servers: string[], mode = "static") {
  return {
    mcpRegistry: vi.fn(async () => [
      { name: "context7", type: "remote", status: "needs-auth" },
      { name: "notion", type: "remote", status: "ready" },
      { name: "local-x", type: "local", status: "ready" },
    ]),
    mcpServers: vi.fn(async () => ({ mode, servers })),
    loadMcp: vi.fn(async () => {}),
    unloadMcp: vi.fn(async () => {}),
  };
}

describe("syncMcp", () => {
  it("sin sandbox.mcp no toca los servidores", async () => {
    const sbx = fakeSbx(["manual"]);

    await expect(syncMcp(sbx, "agent-x", undefined)).resolves.toBeUndefined();
    expect(sbx.mcpServers).not.toHaveBeenCalled();
  });

  it("carga los que faltan y descarga los que sobran", async () => {
    const sbx = fakeSbx(["context7", "viejo"]);

    await expect(syncMcp(sbx, "agent-x", ["context7", "notion"])).resolves.toEqual({ loaded: ["notion"], unloaded: ["viejo"] });
    expect(sbx.loadMcp).toHaveBeenCalledExactlyOnceWith("agent-x", "notion");
    expect(sbx.unloadMcp).toHaveBeenCalledExactlyOnceWith("agent-x", "viejo");
  });

  it("si ya coinciden, no cambia nada", async () => {
    const sbx = fakeSbx(["context7"]);

    await expect(syncMcp(sbx, "agent-x", ["context7"])).resolves.toEqual({ loaded: [], unloaded: [] });
    expect(sbx.loadMcp).not.toHaveBeenCalled();
    expect(sbx.unloadMcp).not.toHaveBeenCalled();
  });

  it("se niega a cargar en un sandbox con MCP dinámico: el agente podría agregar cualquier servidor", async () => {
    const sbx = fakeSbx([], "dynamic");

    await expect(syncMcp(sbx, "agent-x", ["context7"])).rejects.toThrow(/dinámico/);
    expect(sbx.loadMcp).not.toHaveBeenCalled();
  });

  it("se niega a cargar un servidor local: correría en la Mac con todos los permisos", async () => {
    const sbx = fakeSbx([]);

    await expect(syncMcp(sbx, "agent-x", ["context7", "local-x"])).rejects.toThrow(/local-x.*local/);
    expect(sbx.loadMcp).not.toHaveBeenCalled();
  });

  it("se niega a cargar un servidor que no está registrado en la Mac", async () => {
    const sbx = fakeSbx([]);

    await expect(syncMcp(sbx, "agent-x", ["linear"])).rejects.toThrow(/linear.*sbx mcp add/);
    expect(sbx.loadMcp).not.toHaveBeenCalled();
  });

  it("propaga el error de sbx", async () => {
    const sbx = fakeSbx([]);
    sbx.loadMcp.mockRejectedValueOnce(new Error("sbx falló"));

    await expect(syncMcp(sbx, "agent-x", ["notion"])).rejects.toThrow("sbx falló");
  });
});
