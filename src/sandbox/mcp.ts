import { cliMessages } from "../messages.js";
import type { SbxClient } from "./sbx.js";

/**
 * Deja los servidores MCP del gateway del sandbox iguales a `sandbox.mcp`: carga los que faltan y
 * descarga los que sobran. Sin la clave (`undefined`) no toca nada. Solo en modo estático: en el
 * dinámico, el agente podría agregar con `mcp-add` cualquier servidor registrado en la Mac.
 */
export async function syncMcp(
  sbx: Pick<SbxClient, "mcpServers" | "loadMcp" | "unloadMcp">,
  name: string,
  desired: string[] | undefined,
): Promise<{ loaded: string[]; unloaded: string[] } | undefined> {
  if (desired === undefined) return undefined;
  const { mode, servers } = await sbx.mcpServers(name);
  if (mode !== "static") throw new Error(cliMessages().sandbox.mcpDynamic(name));
  const current = new Set(servers);
  const wanted = desired.map((server) => server.toLowerCase());
  const loaded = wanted.filter((server) => !current.has(server));
  const unloaded = servers.filter((server) => !wanted.includes(server));
  for (const server of loaded) await sbx.loadMcp(name, server);
  for (const server of unloaded) await sbx.unloadMcp(name, server);
  return { loaded, unloaded };
}
