import { describe, expect, it, vi } from "vitest";
import {
  hasInvalidTokens,
  parseTokenExpiration,
  readTokenExpiration,
  tokenRotationIssue,
  tokensResolvedComment,
} from "../../src/github/token-expiry.js";

const NOW = Date.parse("2026-12-25T12:00:00Z");

describe("parseTokenExpiration", () => {
  it("lee el formato de GitHub (UTC)", () => {
    expect(parseTokenExpiration("2027-01-06 18:50:12 UTC")).toBe(Date.parse("2027-01-06T18:50:12Z"));
  });

  it("sin cabecera o con un valor inválido devuelve undefined", () => {
    expect(parseTokenExpiration(undefined)).toBeUndefined();
    expect(parseTokenExpiration("mañana")).toBeUndefined();
  });
});

describe("readTokenExpiration", () => {
  it("consulta /rate_limit y lee la cabecera de expiración", async () => {
    const request = vi.fn().mockResolvedValue({
      headers: { "github-authentication-token-expiration": "2027-01-06 18:50:12 UTC" },
    });

    await expect(readTokenExpiration({ request } as never)).resolves.toBe(Date.parse("2027-01-06T18:50:12Z"));
    expect(request).toHaveBeenCalledWith("GET /rate_limit");
  });

  it("devuelve undefined si el token no vence", async () => {
    const request = vi.fn().mockResolvedValue({ headers: {} });

    await expect(readTokenExpiration({ request } as never)).resolves.toBeUndefined();
  });
});

describe("tokenRotationIssue", () => {
  it("lista los tokens con fecha y días restantes y los pasos para rotarlos", () => {
    const issue = tokenRotationIssue(
      [{ name: "AGENT_GH_TOKEN", expiresAt: Date.parse("2027-01-06T18:50:12Z"), daysLeft: 12 }],
      { owner: "edcilo", repo: "docker-sandbox-test" },
    );

    expect(issue.title).toBe("Rotar tokens del agente");
    expect(issue.body).toContain("| `AGENT_GH_TOKEN` | 2027-01-06 | 12 |");
    expect(issue.body).toContain("gh secret set AGENT_GH_TOKEN -R edcilo/docker-sandbox-test");
    expect(issue.body).toContain("gh secret set AGENT_SANDBOX_GH_TOKEN -R edcilo/docker-sandbox-test");
  });

  it("marca los tokens ya vencidos", () => {
    const issue = tokenRotationIssue(
      [{ name: "AGENT_SANDBOX_GH_TOKEN", expiresAt: NOW - 86_400_000, daysLeft: -1 }],
      { owner: "edcilo", repo: "docker-sandbox-test" },
    );

    expect(issue.body).toContain("| `AGENT_SANDBOX_GH_TOKEN` | 2026-12-24 | vencido |");
  });
});

describe("tokens inválidos", () => {
  const repo = { owner: "edcilo", repo: "web" };

  it("el issue los marca como inválidos y lo dice en la introducción", () => {
    const issue = tokenRotationIssue([], repo, ["AGENT_SANDBOX_GH_TOKEN"]);
    expect(issue.body).toContain("| `AGENT_SANDBOX_GH_TOKEN` | — | inválido |");
    expect(issue.body).toMatch(/GitHub rechaza/);
    expect(hasInvalidTokens(issue.body)).toBe(true);
  });

  it("con solo tokens por vencer no hay inválidos", () => {
    const issue = tokenRotationIssue([{ name: "AGENT_GH_TOKEN", expiresAt: NOW, daysLeft: 3 }], repo);
    expect(hasInvalidTokens(issue.body)).toBe(false);
    expect(issue.body).not.toMatch(/GitHub rechaza/);
  });

  it("el issue dice que se cierra solo", () => {
    expect(tokenRotationIssue([], repo, ["AGENT_GH_TOKEN"]).body).toMatch(/lo cierra solo/);
  });

  it("comentario de cierre", () => {
    expect(tokensResolvedComment()).toContain("Los tokens del agente funcionan");
  });
});
