import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "../../src/config/config.js";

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
