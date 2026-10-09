import { describe, expect, it, vi } from "vitest";
import { syncMirror, type MirrorDeps } from "../../src/sandbox/mirror.js";
import { commandLine, fakeRunner, when } from "../helpers/fake-runner.js";

const PATH = "/home/me/.agent-runner/repos/docker-sandbox-test";
const URL = "https://github.com/edcilo/docker-sandbox-test.git";
const options = {
  reposDir: "/home/me/.agent-runner/repos",
  owner: "edcilo",
  repo: "docker-sandbox-test",
  token: "ghp_orquestador",
};

function setup({ exists = true, origin = URL } = {}) {
  const runner = fakeRunner(
    when(["remote", "get-url", "origin"], { stdout: `${origin}\n` }),
    when(["rev-parse", "HEAD"], { stdout: "abc123\n" }),
  );
  const deps: MirrorDeps = {
    runner,
    exists: vi.fn(async () => exists),
    mkdirp: vi.fn(async () => {}),
  };
  return { deps, runner };
}

describe("syncMirror", () => {
  it("con una copia existente: verifica origin, actualiza y devuelve el SHA de main", async () => {
    const { deps, runner } = setup();

    const result = await syncMirror(deps, options);

    expect(result).toEqual({ path: PATH, headSha: "abc123" });
    expect(deps.exists).toHaveBeenCalledWith(`${PATH}/.git`);
    expect(runner.calls.map(commandLine)).toEqual([
      `git -C ${PATH} remote get-url origin`,
      `git -C ${PATH} fetch --quiet --prune origin`,
      `git -C ${PATH} checkout --quiet --force main`,
      `git -C ${PATH} reset --quiet --hard origin/main`,
      `git -C ${PATH} clean -ffdxq`,
      `git -C ${PATH} rev-parse HEAD`,
    ]);
  });

  it("sin copia: crea el directorio y clona por HTTPS antes de actualizar", async () => {
    const { deps, runner } = setup({ exists: false });

    await syncMirror(deps, options);

    expect(deps.mkdirp).toHaveBeenCalledWith("/home/me/.agent-runner/repos");
    expect(commandLine(runner.calls[0]!)).toBe(`git clone --quiet ${URL} ${PATH}`);
    expect(runner.calls.map(commandLine)).toContain(`git -C ${PATH} fetch --quiet --prune origin`);
  });

  it("falla si origin no es la URL HTTPS esperada, sin modificar nada", async () => {
    const { deps, runner } = setup({ origin: "git@github.com:edcilo/docker-sandbox-test.git" });

    await expect(syncMirror(deps, options)).rejects.toThrow(/origin.*git@github\.com.*https:\/\/github\.com/s);
    expect(runner.calls.map(commandLine)).toEqual([`git -C ${PATH} remote get-url origin`]);
  });

  it("permite otra rama base", async () => {
    const { deps, runner } = setup();

    await syncMirror(deps, { ...options, branch: "develop" });

    expect(runner.calls.map(commandLine)).toContain(`git -C ${PATH} reset --quiet --hard origin/develop`);
  });

  it("autentica clone y fetch con un helper de credenciales que lee GH_TOKEN del entorno", async () => {
    const { deps, runner } = setup({ exists: false });

    await syncMirror(deps, options);

    const networkCalls = runner.calls.filter((call) => call.args.includes("clone") || call.args.includes("fetch"));
    expect(networkCalls).toHaveLength(2);
    for (const call of networkCalls) {
      expect(call.args.slice(0, 4)).toEqual([
        "-c",
        "credential.helper=",
        "-c",
        expect.stringContaining('password=$GH_TOKEN'),
      ]);
      expect(call.options?.env).toEqual({ GH_TOKEN: "ghp_orquestador", GIT_TERMINAL_PROMPT: "0" });
    }
  });

  it("nunca pone el token en los argumentos", async () => {
    const { deps, runner } = setup({ exists: false });

    await syncMirror(deps, options);

    for (const call of runner.calls) expect(call.args.join(" ")).not.toContain("ghp_orquestador");
  });

  it("aplica un tiempo límite a cada comando", async () => {
    const { deps, runner } = setup({ exists: false });

    await syncMirror(deps, options);

    for (const call of runner.calls) expect(call.options?.timeoutMs).toBeGreaterThan(0);
  });

  it("propaga el error si falla un comando de git", async () => {
    const runner = fakeRunner(
      when(["remote", "get-url", "origin"], { stdout: URL }),
      when(["fetch"], { exitCode: 128, stderr: "fatal: could not read from remote" }),
    );
    const deps: MirrorDeps = { runner, exists: async () => true, mkdirp: async () => {} };

    await expect(syncMirror(deps, options)).rejects.toThrow(/código 128: fatal: could not read from remote/);
  });
});
