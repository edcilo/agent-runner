import type { SbxClient } from "./sbx.js";

/**
 * Deja las reglas de red propias del sandbox iguales a `sandbox.network`: agrega las que faltan y
 * quita las que sobran. Las reglas `--sandbox` se pierden al borrar el sandbox, así que se aplican
 * en cada ejecución. Sin la clave (`undefined`) no toca nada: respeta las reglas agregadas a mano.
 */
export async function syncNetwork(
  sbx: Pick<SbxClient, "networkRules" | "allowNetwork" | "removeNetwork">,
  name: string,
  desired: string[] | undefined,
): Promise<{ added: string[]; removed: string[] } | undefined> {
  if (desired === undefined) return undefined;
  const current = new Set(await sbx.networkRules(name));
  const wanted = new Set(desired);
  const added = desired.filter((pattern) => !current.has(pattern));
  const removed = [...current].filter((pattern) => !wanted.has(pattern));
  if (added.length > 0) await sbx.allowNetwork(name, added);
  for (const pattern of removed) await sbx.removeNetwork(name, pattern);
  return { added, removed };
}
