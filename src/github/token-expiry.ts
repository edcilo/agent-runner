import type { Octokit } from "octokit";
import { INVALID_CELLS, repoMessages } from "../orchestrator/messages.js";
import type { RepoRef } from "./issues.js";

export interface ExpiringToken {
  /** Nombre del secret de Actions. */
  name: string;
  expiresAt: number;
  /** Días completos restantes (negativo si ya venció). */
  daysLeft: number;
}

export { TOKEN_ROTATION_TITLES } from "../orchestrator/messages.js";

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

const t = () => repoMessages().tokens;

/** Fila de la tabla para un token que GitHub rechaza (401): lo lee `doctor` en el issue abierto. */
const invalidRow = (name: string) => `| \`${name}\` | — | ${t().invalid} |`;

/** El issue abierto incluye algún token inválido (no solo por vencer), en cualquier idioma. */
export function hasInvalidTokens(body: string): boolean {
  return INVALID_CELLS.some((cell) => body.includes(`| — | ${cell} |`));
}

export function tokenRotationIssue(
  tokens: readonly ExpiringToken[],
  { owner, repo }: RepoRef,
  invalid: readonly string[] = [],
): {
  title: string;
  body: string;
} {
  const m = t();
  const rows = [
    ...invalid.map(invalidRow),
    ...tokens.map(
      ({ name, expiresAt, daysLeft }) =>
        `| \`${name}\` | ${new Date(expiresAt).toISOString().slice(0, 10)} | ${daysLeft < 0 ? m.expired : daysLeft} |`,
    ),
  ];
  const steps = Object.values(m.steps).map((step) => `- ${step}`);
  const commands = Object.keys(m.steps).map((name) => `gh secret set ${name} -R ${owner}/${repo}`);
  const intro =
    invalid.length > 0 ? m.invalidIntro(invalid.map((name) => `\`${name}\``).join(m.and)) : m.expiringIntro;
  const body = [
    intro,
    "",
    m.table,
    "|---|---|---|",
    ...rows,
    "",
    m.how,
    "",
    ...steps,
    "",
    m.store,
    "",
    "```sh",
    ...commands,
    "```",
    "",
    m.footer,
  ].join("\n");
  return { title: m.title, body };
}

export function tokensResolvedComment(): string {
  return t().resolved;
}
