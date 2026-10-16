import { describe, expect, it } from "vitest";
import { combineConfig, ConfigError, loadMacConfig, requireSandboxToken } from "../../src/config/config.js";
import { parseRepoConfig } from "../../src/config/repo-config.js";

const baseEnv = { GH_TOKEN: "ghp_test", AGENT_REPO: "edcilo/docker-sandbox-test" };

describe("loadMacConfig", () => {
  it("lee el token y el repositorio", () => {
    const config = loadMacConfig(baseEnv);

    expect(config.github).toEqual({ token: "ghp_test", owner: "edcilo", repo: "docker-sandbox-test" });
    expect(config.workDir).toBe(".agent-work");
  });

  it("falla si falta GH_TOKEN", () => {
    expect(() => loadMacConfig({ AGENT_REPO: "a/b" })).toThrow(ConfigError);
    expect(() => loadMacConfig({ AGENT_REPO: "a/b" })).toThrow(/GH_TOKEN/);
  });

  it("falla si GH_TOKEN está vacío", () => {
    expect(() => loadMacConfig({ ...baseEnv, GH_TOKEN: "  " })).toThrow(/GH_TOKEN/);
  });

  it("AGENT_REPO es obligatorio: no hay repositorio por defecto", () => {
    expect(() => loadMacConfig({ GH_TOKEN: "t" })).toThrow(/AGENT_REPO/);
  });

  it("lee el repositorio de AGENT_REPO con formato owner/name", () => {
    const config = loadMacConfig({ ...baseEnv, AGENT_REPO: "otro/repo" });

    expect(config.github.owner).toBe("otro");
    expect(config.github.repo).toBe("repo");
  });

  it("rechaza AGENT_REPO sin formato owner/name", () => {
    expect(() => loadMacConfig({ ...baseEnv, AGENT_REPO: "sin-slash" })).toThrow(/AGENT_REPO/);
    expect(() => loadMacConfig({ ...baseEnv, AGENT_REPO: "a/b/c" })).toThrow(/AGENT_REPO/);
  });

  it("permite cambiar el directorio de trabajo", () => {
    expect(loadMacConfig({ ...baseEnv, AGENT_WORK_DIR: "/tmp/agent" }).workDir).toBe("/tmp/agent");
  });

  it("no incluye el token en los mensajes de error", () => {
    try {
      loadMacConfig({ GH_TOKEN: "ghp_secreto", AGENT_REPO: "invalido" });
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain("ghp_secreto");
    }
  });

  it("usa valores por defecto para el agente", () => {
    expect(loadMacConfig({ ...baseEnv, HOME: "/home/me" }).agent).toEqual({
      maxTurns: 150,
      keepSandbox: false,
      reposDir: "/home/me/.agent-runner/repos",
      logsDir: "/home/me/.agent-runner/logs",
      retentionDays: 30,
      readyExpiryHours: 24,
      usageLimitMaxRetries: 3,
      tokenWarnDays: 14,
    });
  });

  it("lee las variables de la Mac", () => {
    const config = loadMacConfig({
      ...baseEnv,
      HOME: "/home/me",
      AGENT_SANDBOX_GH_TOKEN: "github_pat_x",
      AGENT_MAX_TURNS: "40",
      AGENT_KEEP_SANDBOX: "true",
      AGENT_REPOS_DIR: "/data/repos",
      AGENT_LOGS_DIR: "/data/logs",
    });

    expect(config.agent).toEqual({
      maxTurns: 40,
      keepSandbox: true,
      reposDir: "/data/repos",
      logsDir: "/data/logs",
      retentionDays: 30,
      readyExpiryHours: 24,
      usageLimitMaxRetries: 3,
      tokenWarnDays: 14,
      sandboxToken: "github_pat_x",
    });
  });

  it("ignora las variables que ahora son del repositorio", () => {
    const config = loadMacConfig({
      ...baseEnv,
      AGENT_ALLOWLIST: "intruso",
      AGENT_PROJECT_NUMBER: "9",
      AGENT_MODEL: "x",
      AGENT_TIMEOUT_MINUTES: "1",
      AGENT_BASE_BRANCH: "otra",
    });

    expect(JSON.stringify(config)).not.toMatch(/intruso|"otra"/);
  });

  it.each([
    ["1", true],
    ["0", false],
    ["false", false],
  ])("AGENT_KEEP_SANDBOX=%s → %s", (value, expected) => {
    expect(loadMacConfig({ ...baseEnv, AGENT_KEEP_SANDBOX: value }).agent.keepSandbox).toBe(expected);
  });

  it.each([
    ["AGENT_MAX_TURNS", "abc"],
    ["AGENT_KEEP_SANDBOX", "tal-vez"],
  ])("rechaza %s=%s", (name, value) => {
    expect(() => loadMacConfig({ ...baseEnv, [name]: value })).toThrow(new RegExp(name));
  });

  it("no expone AGENT_SANDBOX_GH_TOKEN en los errores", () => {
    const error = (() => {
      try {
        loadMacConfig({ ...baseEnv, AGENT_SANDBOX_GH_TOKEN: "github_pat_secreto", AGENT_MAX_TURNS: "x" });
      } catch (e) {
        return e;
      }
    })();
    expect(String(error)).not.toContain("github_pat_secreto");
  });

  it("AGENT_READY_EXPIRY_HOURS acepta decimales (umbral corto para pruebas)", () => {
    expect(loadMacConfig({ ...baseEnv, AGENT_READY_EXPIRY_HOURS: "0.01" }).agent.readyExpiryHours).toBe(0.01);
  });

  it("AGENT_READY_EXPIRY_HOURS rechaza cero, negativos y texto", () => {
    for (const value of ["0", "-1", "abc", "1.2.3"]) {
      expect(() => loadMacConfig({ ...baseEnv, AGENT_READY_EXPIRY_HOURS: value })).toThrow(/AGENT_READY_EXPIRY_HOURS/);
    }
  });
});

describe("combineConfig", () => {
  const repoConfig = parseRepoConfig(`
allowlist: [edcilo, otra]
project: 3
pullRequest:
  base: develop
protectedBranches: [main, develop]
agent:
  model: claude-sonnet-5-5
  timeoutMinutes: 10
  protectedPaths: [".github/", "src/"]
sandbox:
  setup: npm install
`);

  it("une la configuración de la Mac con la del repositorio", () => {
    const config = combineConfig(loadMacConfig({ ...baseEnv, HOME: "/home/me" }), repoConfig);

    expect(config.github).toEqual({
      token: "ghp_test",
      owner: "edcilo",
      repo: "docker-sandbox-test",
      projectOwner: "edcilo",
      projectNumber: 3,
    });
    expect(config.allowlist).toEqual(["edcilo", "otra"]);
    expect(config.protectedBranches).toEqual(["main", "develop"]);
    expect(config.sandbox).toEqual({ setup: "npm install" });
    expect(config.agent).toMatchObject({
      model: "claude-sonnet-5-5",
      timeoutMs: 10 * 60_000,
      baseBranch: "develop",
      protectedPaths: [".github/", "src/"],
      maxTurns: 150,
      reposDir: "/home/me/.agent-runner/repos",
    });
  });

  it("el Project pertenece al dueño del repositorio", () => {
    const config = combineConfig(loadMacConfig({ ...baseEnv, AGENT_REPO: "otro/repo" }), repoConfig);

    expect(config.github.projectOwner).toBe("otro");
  });

  it("define los nombres de etiquetas y columnas del flujo", () => {
    const config = combineConfig(loadMacConfig(baseEnv), repoConfig);

    expect(config.labels).toEqual({
      ready: "agent:ready",
      working: "agent:working",
      changed: "agent:changed",
      review: "agent:review",
      failed: "agent:failed",
    });
    expect(config.statuses).toEqual({
      backlog: "Backlog",
      ready: "Ready for agent",
      inProgress: "In progress",
      review: "In review",
      blocked: "Blocked",
      done: "Done",
    });
  });
});

describe("requireSandboxToken", () => {
  const repoConfig = parseRepoConfig("allowlist: [edcilo]\nproject: 1");

  it("devuelve el token si está configurado", () => {
    const config = combineConfig(loadMacConfig({ ...baseEnv, AGENT_SANDBOX_GH_TOKEN: "github_pat_x" }), repoConfig);

    expect(requireSandboxToken(config)).toBe("github_pat_x");
  });

  it("lanza ConfigError si falta", () => {
    const config = combineConfig(loadMacConfig(baseEnv), repoConfig);

    expect(() => requireSandboxToken(config)).toThrow(ConfigError);
    expect(() => requireSandboxToken(config)).toThrow(/AGENT_SANDBOX_GH_TOKEN/);
  });
});
