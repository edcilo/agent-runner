import type { Octokit } from "octokit";
import type { RepoRef } from "./issues.js";

export interface ExpiringToken {
  /** Nombre del secret de Actions. */
  name: string;
  expiresAt: number;
  /** Días completos restantes (negativo si ya venció). */
  daysLeft: number;
}

export const TOKEN_ROTATION_TITLE = "Rotar tokens del agente";

/** `GitHub-Authentication-Token-Expiration` (p. ej. `2027-01-06 18:50:12 UTC`) → ms. */
export function parseTokenExpiration(header: string | undefined): number | undefined {
  const match = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) UTC$/.exec(header?.trim() ?? "");
  if (!match) return undefined;
  const time = Date.parse(`${match[1]}T${match[2]}Z`);
  return Number.isNaN(time) ? undefined : time;
}

/**
 * Vencimiento del token con el que se creó el cliente; undefined si no vence. `/rate_limit`
 * funciona con cualquier token y no consume cuota.
 */
export async function readTokenExpiration(octokit: Pick<Octokit, "request">): Promise<number | undefined> {
  const { headers } = await octokit.request("GET /rate_limit");
  const header = (headers as Record<string, string | undefined>)["github-authentication-token-expiration"];
  return parseTokenExpiration(header);
}

const ROTATION_STEPS: Record<string, string> = {
  AGENT_GH_TOKEN:
    "**`AGENT_GH_TOKEN`** (orquestador): PAT *classic* con scopes `repo` y `project`, en " +
    "https://github.com/settings/tokens.",
  AGENT_SANDBOX_GH_TOKEN:
    "**`AGENT_SANDBOX_GH_TOKEN`** (agente): PAT *fine-grained* solo para este repositorio, con " +
    "Contents (lectura y escritura), Pull requests (lectura y escritura) y Metadata (lectura), en " +
    "https://github.com/settings/personal-access-tokens.",
};

export function tokenRotationIssue(tokens: readonly ExpiringToken[], { owner, repo }: RepoRef): {
  title: string;
  body: string;
} {
  const rows = tokens.map(
    ({ name, expiresAt, daysLeft }) =>
      `| \`${name}\` | ${new Date(expiresAt).toISOString().slice(0, 10)} | ${daysLeft < 0 ? "vencido" : daysLeft} |`,
  );
  const steps = Object.values(ROTATION_STEPS).map((step) => `- ${step}`);
  const commands = Object.keys(ROTATION_STEPS).map((name) => `gh secret set ${name} -R ${owner}/${repo}`);
  const body = [
    "🔑 **Tokens del agente por vencer.** Sin ellos, el orquestador o el agente dejan de funcionar.",
    "",
    "| Secret | Vence | Días restantes |",
    "|---|---|---|",
    ...rows,
    "",
    "**Cómo rotarlos** (genera el nuevo con los mismos permisos y una fecha de vencimiento):",
    "",
    ...steps,
    "",
    "Luego guárdalo en Actions desde una terminal (pide el valor sin mostrarlo):",
    "",
    "```sh",
    ...commands,
    "```",
    "",
    "Cierra este issue al terminar. El mantenimiento lo actualiza cada hora mientras siga abierto.",
  ].join("\n");
  return { title: TOKEN_ROTATION_TITLE, body };
}
