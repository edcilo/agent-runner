import type { Octokit } from "octokit";
import { ConfigError } from "../config/config.js";

/**
 * Scopes del token de `gh` (cabecera `X-OAuth-Scopes`). Los tokens fine-grained y de app no la
 * tienen: entonces no se pueden revisar y la API dirá qué falta.
 */

/** Lo que `init` necesita para escribir: workflows y Project. */
export const INIT_SCOPES = ["repo", "workflow", "project"] as const;
/** Lo que necesitan `init --dry-run` y `doctor`: solo leer. */
export const READ_SCOPES = ["repo", "read:project"] as const;

/** Un scope incluye a otros: `project` también lee. */
const IMPLIED: Record<string, readonly string[]> = { project: ["read:project"] };

export function parseScopes(header: string | undefined): string[] | undefined {
  if (header === undefined) return undefined;
  return header
    .split(",")
    .map((scope) => scope.trim())
    .filter(Boolean);
}

export function missingScopes(granted: readonly string[], required: readonly string[]): string[] {
  const has = new Set(granted.flatMap((scope) => [scope, ...(IMPLIED[scope] ?? [])]));
  return required.filter((scope) => !has.has(scope));
}

/** `read:project` se pide como `project`, que también deja escribir (init lo necesita igual). */
export function refreshCommand(missing: readonly string[]): string {
  const scopes = [...new Set(missing.map((scope) => (scope === "read:project" ? "project" : scope)))];
  return `gh auth refresh -h github.com -s ${scopes.join(",")}`;
}

/** Corta antes de empezar si el token no tiene los scopes que pide `command`. */
export function requireScopes(granted: readonly string[] | undefined, required: readonly string[], command: string): void {
  if (granted === undefined) return;
  const missing = missingScopes(granted, required);
  if (missing.length === 0) return;
  throw new ConfigError(
    `El token de gh no tiene ${missing.join(", ")}, que ${command} necesita.\n` +
      `Agrégalos con: ${refreshCommand(missing)}\n` +
      "(Si usas GH_TOKEN, crea un token con esos scopes.)",
  );
}

/** Scopes del token, o undefined si no es un token clásico/OAuth. */
export async function readTokenScopes(octokit: Octokit): Promise<string[] | undefined> {
  const { headers } = await octokit.request("GET /user");
  return parseScopes(headers["x-oauth-scopes"] as string | undefined);
}
