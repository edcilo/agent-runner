import { describe, expect, it } from "vitest";
import { checkAgentToken, formatTokenCheck, type TokenCheckDeps } from "../../src/doctor/token-check.js";
import type { GitIdentity } from "../../src/sandbox/prompts.js";
import type { CommandResult } from "../../src/system/command.js";

const DAY = 86_400_000;
const NOW = Date.parse("2026-10-18T00:00:00Z");
const ok: CommandResult = { exitCode: 0, stdout: "", stderr: "", timedOut: false };

function fakeDeps(
  overrides: {
    exec?: (args: string[]) => CommandResult;
    expiresAt?: number | undefined;
    create?: () => Promise<void>;
    identity?: () => Promise<GitIdentity>;
  } = {},
) {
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
    identity: overrides.identity ?? (async () => ({ name: "agent-runner", email: "1234+edcilo@users.noreply.github.com" })),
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
      ["Identidad de los commits", true],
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

  it("muestra la identidad de los commits y falla si el token no puede leer su cuenta", async () => {
    const good = await checkAgentToken(fakeDeps().deps, options);
    expect(good.steps[1]).toEqual({
      name: "Identidad de los commits",
      ok: true,
      detail: "agent-runner <1234+edcilo@users.noreply.github.com>",
    });

    const bad = await checkAgentToken(fakeDeps({ identity: () => Promise.reject(new Error("Bad credentials")) }).deps, options);
    expect(bad.ok).toBe(false);
    expect(bad.steps[1]).toMatchObject({
      name: "Identidad de los commits",
      ok: false,
      detail: expect.stringMatching(/Bad credentials/),
    });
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
