import { cliMessages } from "../messages.js";
import type { SbxClient } from "./sbx.js";

/**
 * Deja los servidores MCP del gateway del sandbox iguales a `sandbox.mcp`: carga los que faltan y
 * descarga los que sobran. Sin la clave (`undefined`) no toca nada. Solo en modo estático: en el
 * dinámico, el agente podría agregar con `mcp-add` cualquier servidor registrado en la Mac.
 */
export async function syncMcp(
  sbx: Pick<SbxClient, "mcpRegistry" | "mcpServers" | "loadMcp" | "unloadMcp">,
  name: string,
  desired: string[] | undefined,
): Promise<{ loaded: string[]; unloaded: string[] } | undefined> {
  if (desired === undefined) return undefined;
  const { mode, servers } = await sbx.mcpServers(name);
  if (mode !== "static") throw new Error(cliMessages().sandbox.mcpDynamic(name));
  const wanted = desired.map((server) => server.toLowerCase());
  // Se comprueba antes de cargar nada: un servidor local corre en la Mac con todos los permisos.
  const registry = new Map((await sbx.mcpRegistry()).map((info) => [info.name, info]));
  for (const server of wanted) {
    const info = registry.get(server);
    if (!info) throw new Error(cliMessages().sandbox.mcpNotRegistered(server));
    if (info.type === "local") throw new Error(cliMessages().sandbox.mcpLocal(server));
  }
  const current = new Set(servers);
  const loaded = wanted.filter((server) => !current.has(server));
  const unloaded = servers.filter((server) => !wanted.includes(server));
  for (const server of loaded) await sbx.loadMcp(name, server);
  for (const server of unloaded) await sbx.unloadMcp(name, server);
  return { loaded, unloaded };
}
