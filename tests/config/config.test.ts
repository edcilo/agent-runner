import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig, requireSandboxToken } from "../../src/config/config.js";

const baseEnv = { GH_TOKEN: "ghp_test" };

describe("loadConfig", () => {
  it("usa los valores por defecto cuando solo hay GH_TOKEN", () => {
    const config = loadConfig(baseEnv);

    expect(config.github).toEqual({
      token: "ghp_test",
      owner: "edcilo",
      repo: "docker-sandbox-test",
      projectOwner: "edcilo",
      projectNumber: 1,
    });
    expect(config.allowlist).toEqual(["edcilo"]);
    expect(config.workDir).toBe(".agent-work");
  });

  it("define los nombres de etiquetas del flujo", () => {
    expect(loadConfig(baseEnv).labels).toEqual({
      ready: "agent:ready",
      working: "agent:working",
      changed: "agent:changed",
      review: "agent:review",
      failed: "agent:failed",
    });
  });

  it("define los nombres de columnas del tablero", () => {
    expect(loadConfig(baseEnv).statuses).toEqual({
      backlog: "Backlog",
      ready: "Ready for agent",
      inProgress: "In progress",
      review: "In review",
      blocked: "Blocked",
      done: "Done",
    });
  });

  it("falla si falta GH_TOKEN", () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({})).toThrow(/GH_TOKEN/);
  });

  it("falla si GH_TOKEN está vacío", () => {
    expect(() => loadConfig({ GH_TOKEN: "  " })).toThrow(/GH_TOKEN/);
  });

  it("lee el repositorio de AGENT_REPO con formato owner/name", () => {
    const config = loadConfig({ ...baseEnv, AGENT_REPO: "otro/repo" });

    expect(config.github.owner).toBe("otro");
    expect(config.github.repo).toBe("repo");
  });

  it("rechaza AGENT_REPO sin formato owner/name", () => {
    expect(() => loadConfig({ ...baseEnv, AGENT_REPO: "sin-slash" })).toThrow(/AGENT_REPO/);
    expect(() => loadConfig({ ...baseEnv, AGENT_REPO: "a/b/c" })).toThrow(/AGENT_REPO/);
  });

  it("el dueño del Project es por defecto el dueño del repositorio", () => {
    const config = loadConfig({ ...baseEnv, AGENT_REPO: "otro/repo" });

    expect(config.github.projectOwner).toBe("otro");
  });

  it("permite sobrescribir el dueño y número del Project", () => {
    const config = loadConfig({
      ...baseEnv,
      AGENT_PROJECT_OWNER: "alguien",
      AGENT_PROJECT_NUMBER: "7",
    });

    expect(config.github.projectOwner).toBe("alguien");
    expect(config.github.projectNumber).toBe(7);
  });

  it.each(["0", "-1", "1.5", "abc"])("rechaza AGENT_PROJECT_NUMBER=%s", (value) => {
    expect(() => loadConfig({ ...baseEnv, AGENT_PROJECT_NUMBER: value })).toThrow(
      /AGENT_PROJECT_NUMBER/,
    );
  });

  it("lee la lista permitida separada por comas, sin espacios ni vacíos", () => {
    const config = loadConfig({ ...baseEnv, AGENT_ALLOWLIST: " edcilo , otra ,," });

    expect(config.allowlist).toEqual(["edcilo", "otra"]);
  });

  it("rechaza una lista permitida vacía", () => {
    expect(() => loadConfig({ ...baseEnv, AGENT_ALLOWLIST: " , " })).toThrow(/AGENT_ALLOWLIST/);
  });

  it("permite cambiar el directorio de trabajo", () => {
    expect(loadConfig({ ...baseEnv, AGENT_WORK_DIR: "/tmp/agent" }).workDir).toBe("/tmp/agent");
  });

  it("no incluye el token en los mensajes de error", () => {
    try {
      loadConfig({ GH_TOKEN: "ghp_secreto", AGENT_REPO: "invalido" });
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain("ghp_secreto");
    }
  });
});

describe("loadConfig: agente real", () => {
  it("usa valores por defecto para el agente", () => {
    expect(loadConfig({ GH_TOKEN: "t", HOME: "/home/me" }).agent).toEqual({
      model: "claude-opus-5-5",
      timeoutMs: 45 * 60_000,
      maxTurns: 150,
      keepSandbox: false,
      reposDir: "/home/me/.agent-runner/repos",
      logsDir: "/home/me/.agent-runner/logs",
      baseBranch: "main",
      retentionDays: 30,
      readyExpiryHours: 24,
      usageLimitMaxRetries: 3,
      tokenWarnDays: 14,
    });
  });

  it("lee las variables del agente", () => {
    const config = loadConfig({
      GH_TOKEN: "t",
      HOME: "/home/me",
      AGENT_SANDBOX_GH_TOKEN: "github_pat_x",
      AGENT_MODEL: "claude-sonnet-5-5",
      AGENT_TIMEOUT_MINUTES: "10",
      AGENT_MAX_TURNS: "40",
      AGENT_KEEP_SANDBOX: "true",
      AGENT_REPOS_DIR: "/data/repos",
      AGENT_LOGS_DIR: "/data/logs",
      AGENT_BASE_BRANCH: "develop",
    });

    expect(config.agent).toEqual({
      model: "claude-sonnet-5-5",
      timeoutMs: 10 * 60_000,
      maxTurns: 40,
      keepSandbox: true,
      reposDir: "/data/repos",
      logsDir: "/data/logs",
      baseBranch: "develop",
      retentionDays: 30,
      readyExpiryHours: 24,
      usageLimitMaxRetries: 3,
      tokenWarnDays: 14,
      sandboxToken: "github_pat_x",
    });
  });

  it.each([
    ["1", true],
    ["0", false],
    ["false", false],
  ])("AGENT_KEEP_SANDBOX=%s → %s", (value, expected) => {
    expect(loadConfig({ GH_TOKEN: "t", AGENT_KEEP_SANDBOX: value }).agent.keepSandbox).toBe(expected);
  });

  it.each([
    ["AGENT_TIMEOUT_MINUTES", "0"],
    ["AGENT_MAX_TURNS", "abc"],
    ["AGENT_KEEP_SANDBOX", "tal-vez"],
  ])("rechaza %s=%s", (name, value) => {
    expect(() => loadConfig({ GH_TOKEN: "t", [name]: value })).toThrow(new RegExp(name));
  });

  it("no expone AGENT_SANDBOX_GH_TOKEN en los errores", () => {
    const error = (() => {
      try {
        loadConfig({ GH_TOKEN: "t", AGENT_SANDBOX_GH_TOKEN: "github_pat_secreto", AGENT_MAX_TURNS: "x" });
      } catch (e) {
        return e;
      }
    })();
    expect(String(error)).not.toContain("github_pat_secreto");
  });
});

describe("requireSandboxToken", () => {
  it("devuelve el token si está configurado", () => {
    const config = loadConfig({ GH_TOKEN: "t", AGENT_SANDBOX_GH_TOKEN: "github_pat_x" });

    expect(requireSandboxToken(config)).toBe("github_pat_x");
  });

  it("lanza ConfigError si falta", () => {
    expect(() => requireSandboxToken(loadConfig({ GH_TOKEN: "t" }))).toThrow(ConfigError);
    expect(() => requireSandboxToken(loadConfig({ GH_TOKEN: "t" }))).toThrow(/AGENT_SANDBOX_GH_TOKEN/);
  });
});

describe("loadConfig: AGENT_READY_EXPIRY_HOURS", () => {
  it("acepta decimales (umbral corto para pruebas)", () => {
    expect(loadConfig({ GH_TOKEN: "t", AGENT_READY_EXPIRY_HOURS: "0.01" }).agent.readyExpiryHours).toBe(0.01);
  });

  it("rechaza cero, negativos y texto", () => {
    for (const value of ["0", "-1", "abc", "1.2.3"]) {
      expect(() => loadConfig({ GH_TOKEN: "t", AGENT_READY_EXPIRY_HOURS: value })).toThrow(/AGENT_READY_EXPIRY_HOURS/);
    }
  });
});

