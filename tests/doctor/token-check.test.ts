import { describe, expect, it } from "vitest";
import { checkAgentToken, formatTokenCheck, type TokenCheckDeps } from "../../src/doctor/token-check.js";
import type { CommandResult } from "../../src/system/command.js";

const DAY = 86_400_000;
const NOW = Date.parse("2026-10-18T00:00:00Z");
const ok: CommandResult = { exitCode: 0, stdout: "", stderr: "", timedOut: false };

function fakeDeps(overrides: { exec?: (args: string[]) => CommandResult; expiresAt?: number | undefined; create?: () => Promise<void> } = {}) {
  const calls: string[] = [];
  const deps: TokenCheckDeps = {
    syncMirror: async () => {
      calls.push("sync");
      return { path: "/m/repo", headSha: "abc" };
    },
    sbx: {
      create: async (name, path, template) => {
        calls.push(`create ${name} ${path} ${template ?? "-"}`);
        await overrides.create?.();
      },
      setGitHubToken: async (name, token) => {
        calls.push(`token ${name} ${token.length}`);
      },
      exec: async (name, args) => {
        calls.push(`exec ${args.join(" ")}`);
        return overrides.exec?.(args) ?? ok;
      },
      remove: async (name) => {
        calls.push(`remove ${name}`);
      },
    },
    expiresAt: async () => ("expiresAt" in overrides ? overrides.expiresAt : NOW + 80 * DAY),
    now: () => NOW,
  };
  return { deps, calls };
}

const options = { sandboxName: "doctor-web", token: "secret-token", branch: "agent/doctor-check", template: undefined };

describe("checkAgentToken", () => {
  it("crea un sandbox temporal, prueba gh, lectura y push en seco, y lo borra", async () => {
    const { deps, calls } = fakeDeps();
    const result = await checkAgentToken(deps, options);
    expect(result.ok).toBe(true);
    expect(result.steps.map((step) => [step.name, step.ok])).toEqual([
      ["Vencimiento", true],
      ["gh en el sandbox", true],
      ["Lectura (git ls-remote)", true],
      ["Escritura (git push --dry-run)", true],
    ]);
    expect(calls[0]).toBe("sync");
    expect(calls[1]).toBe("create doctor-web /m/repo -");
    expect(calls[2]).toBe("token doctor-web 12");
    expect(calls.some((call) => call.includes("git push --dry-run origin 'HEAD:refs/heads/agent/doctor-check'"))).toBe(true);
    expect(calls.at(-1)).toBe("remove doctor-web");
    // El token nunca va en los argumentos de un comando.
    expect(calls.join("\n")).not.toContain("secret-token");
  });

  it("un paso que falla marca el resultado como fallido, con el final de stderr", async () => {
    const { deps, calls } = fakeDeps({
      exec: (args) =>
        args.join(" ").includes("push")
          ? { exitCode: 128, stdout: "", stderr: "remote: Permission denied\nfatal: 403", timedOut: false }
          : ok,
    });
    const result = await checkAgentToken(deps, options);
    expect(result.ok).toBe(false);
    expect(result.steps.at(-1)).toMatchObject({ ok: false, detail: expect.stringMatching(/403/) });
    expect(calls.at(-1)).toBe("remove doctor-web");
  });

  it("un token vencido falla; uno sin vencimiento es válido", async () => {
    const expired = await checkAgentToken(fakeDeps({ expiresAt: NOW - DAY }).deps, options);
    expect(expired.steps[0]).toMatchObject({ ok: false, detail: expect.stringMatching(/venció/) });
    const forever = await checkAgentToken(fakeDeps({ expiresAt: undefined }).deps, options);
    expect(forever.steps[0]).toMatchObject({ ok: true, detail: "sin vencimiento" });
  });

  it("si no se puede crear el sandbox, falla e intenta borrarlo igual", async () => {
    const { deps, calls } = fakeDeps({ create: () => Promise.reject(new Error("sbx caído")) });
    const result = await checkAgentToken(deps, options);
    expect(result.ok).toBe(false);
    expect(result.steps.at(-1)).toMatchObject({ name: "Sandbox", ok: false, detail: "sbx caído" });
    expect(calls.at(-1)).toBe("remove doctor-web");
  });
});

describe("formatTokenCheck", () => {
  it("una línea por paso", () => {
    expect(
      formatTokenCheck({
        ok: false,
        steps: [
          { name: "gh en el sandbox", ok: true, detail: "autenticado" },
          { name: "Escritura (git push --dry-run)", ok: false, detail: "403" },
        ],
      }),
    ).toBe("✓ gh en el sandbox: autenticado\n✗ Escritura (git push --dry-run): 403");
  });
});
