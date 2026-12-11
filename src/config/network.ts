/**
 * Patrones de `sandbox.network`: la sintaxis de `sbx policy allow network` (host, comodines
 * `*`, `**`, `?`, `[...]` y puerto opcional), limitada a lo que tiene sentido por repo.
 * `sbx` acepta `**` (toda la red) y comodines sobre un dominio de primer nivel: aquí no.
 */

export type NetworkPatternError = "invalid" | "tooBroad";

const HOST = /^[a-z0-9_\-*?[\]!]+(?:\.[a-z0-9_\-*?[\]!]+)*$/;
const GLOB = /[*?[\]]/;

/** Normaliza un patrón (minúsculas, sin espacios alrededor) o dice por qué no se acepta. */
export function parseNetworkPattern(raw: string): { pattern: string } | { error: NetworkPatternError } {
  const pattern = raw.trim().toLowerCase();
  const match = /^(.*?)(?::(\d*))?$/.exec(pattern);
  const host = match?.[1] ?? "";
  const port = match?.[2];
  if (port !== undefined && !(Number(port) >= 1 && Number(port) <= 65535)) return { error: "invalid" };
  if (!HOST.test(host)) return { error: "invalid" };

  const labels = host.split(".");
  // Con comodines, al menos dos niveles fijos (`*.example.com`): `*`, `**` o `*.com` abren demasiado.
  if (labels.some((label) => GLOB.test(label)) && labels.filter((label) => !GLOB.test(label)).length < 2) {
    return { error: "tooBroad" };
  }
  return { pattern };
}
