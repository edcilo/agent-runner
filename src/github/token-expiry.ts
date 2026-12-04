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

/** Fila de la tabla para un token que GitHub rechaza (401): lo lee `doctor` en el issue abierto. */
const invalidRow = (name: string) => `| \`${name}\` | — | inválido |`;

/** El issue abierto incluye algún token inválido (no solo por vencer). */
export function hasInvalidTokens(body: string): boolean {
  return /\| — \| inválido \|/.test(body);
}

export function tokenRotationIssue(
  tokens: readonly ExpiringToken[],
  { owner, repo }: RepoRef,
  invalid: readonly string[] = [],
): {
  title: string;
  body: string;
} {
  const rows = [
    ...invalid.map(invalidRow),
    ...tokens.map(
      ({ name, expiresAt, daysLeft }) =>
        `| \`${name}\` | ${new Date(expiresAt).toISOString().slice(0, 10)} | ${daysLeft < 0 ? "vencido" : daysLeft} |`,
    ),
  ];
  const steps = Object.values(ROTATION_STEPS).map((step) => `- ${step}`);
  const commands = Object.keys(ROTATION_STEPS).map((name) => `gh secret set ${name} -R ${owner}/${repo}`);
  const intro =
    invalid.length > 0
      ? "🔑 **Tokens del agente inválidos.** GitHub rechaza " +
        `${invalid.map((name) => `\`${name}\``).join(" y ")} ("Bad credentials"): venció, se revocó, se regeneró o ` +
        "el secret tiene otro valor. Mientras tanto, el orquestador o el agente no funcionan."
      : "🔑 **Tokens del agente por vencer.** Sin ellos, el orquestador o el agente dejan de funcionar.";
  const body = [
    intro,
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
    "El mantenimiento actualiza este issue cada hora y lo cierra solo cuando los tokens funcionen y ninguno esté por vencer.",
  ].join("\n");
  return { title: TOKEN_ROTATION_TITLE, body };
}

export function tokensResolvedComment(): string {
  return "✅ Los tokens del agente funcionan y ninguno está por vencer. Se cierra este issue.";
}
