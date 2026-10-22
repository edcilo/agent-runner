import { describe, expect, it } from "vitest";
import {
  combineConfig,
  ConfigError,
  loadMacConfig,
  macConfigPath,
  parseMacConfigFile,
  requireSandboxToken,
  withGhCliToken,
  withMacConfigFile,
  withTimeoutMinutes,
} from "../../src/config/config.js";
import { parseRepoConfig } from "../../src/config/repo-config.js";

const baseEnv = { GH_TOKEN: "ghp_test", AGENT_REPO: "edcilo/docker-sandbox-test" };

describe("loadMacConfig", () => {
  it("lee el token y el repositorio", () => {
    const config = loadMacConfig(baseEnv);

    expect(config.github).toEqual({ token: "ghp_test", owner: "edcilo", repo: "docker-sandbox-test" });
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

  it("agrupa las rutas del repositorio en ~/.agent-runner/<owner>/<repo>", () => {
    const config = loadMacConfig({ ...baseEnv, HOME: "/home/me" });
    const root = "/home/me/.agent-runner/edcilo/docker-sandbox-test";

    expect(config.workDir).toBe(`${root}/work`);
    expect(config.agent.mirrorDir).toBe(`${root}/repo`);
    expect(config.agent.logsDir).toBe(`${root}/logs`);
  });

  it("AGENT_HOME cambia el directorio base", () => {
    const config = loadMacConfig({ ...baseEnv, AGENT_HOME: "/data/agent" });

    expect(config.workDir).toBe("/data/agent/edcilo/docker-sandbox-test/work");
  });

  it("ignora las rutas sueltas anteriores (AGENT_WORK_DIR, AGENT_REPOS_DIR, AGENT_LOGS_DIR)", () => {
    const config = loadMacConfig({
      ...baseEnv,
      HOME: "/home/me",
      AGENT_WORK_DIR: "/viejo/work",
      AGENT_REPOS_DIR: "/viejo/repos",
      AGENT_LOGS_DIR: "/viejo/logs",
    });

    expect(JSON.stringify(config)).not.toContain("/viejo");
  });

  it("el sandbox se nombra por repositorio", () => {
    expect(loadMacConfig({ ...baseEnv, AGENT_REPO: "edcilo/My_Repo" }).agent.sandboxName).toBe("agent-my-repo");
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
      sandboxName: "agent-docker-sandbox-test",
      mirrorDir: "/home/me/.agent-runner/edcilo/docker-sandbox-test/repo",
      sandboxStateFile: "/home/me/.agent-runner/edcilo/docker-sandbox-test/sandbox.json",
      sandboxMaxAgeDays: 7,
      logsDir: "/home/me/.agent-runner/edcilo/docker-sandbox-test/logs",
      retentionDays: 30,
      readyExpiryHours: 24,
      usageLimitMaxRetries: 3,
      tokenWarnDays: 14,
      slotsDir: "/home/me/.agent-runner/slots",
      maxConcurrent: 2,
      slotWaitMinutes: 30,
    });
  });

  it("los lugares del límite global son de la Mac, no del repositorio", () => {
    const config = loadMacConfig({
      ...baseEnv,
      AGENT_HOME: "/data/agent",
      AGENT_MAX_CONCURRENT: "3",
      AGENT_SLOT_WAIT_MINUTES: "0.5",
    });

    expect(config.agent).toMatchObject({ slotsDir: "/data/agent/slots", maxConcurrent: 3, slotWaitMinutes: 0.5 });
    expect(() => loadMacConfig({ ...baseEnv, AGENT_MAX_CONCURRENT: "0" })).toThrow(/AGENT_MAX_CONCURRENT/);
    expect(() => loadMacConfig({ ...baseEnv, AGENT_SLOT_WAIT_MINUTES: "-1" })).toThrow(/AGENT_SLOT_WAIT_MINUTES/);
  });

  it("lee las variables de la Mac", () => {
    const config = loadMacConfig({
      ...baseEnv,
      HOME: "/home/me",
      AGENT_SANDBOX_GH_TOKEN: "github_pat_x",
      AGENT_MAX_TURNS: "40",
      AGENT_KEEP_SANDBOX: "true",
    });

    expect(config.agent).toMatchObject({
      maxTurns: 40,
      keepSandbox: true,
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

  it("AGENT_SANDBOX_MAX_AGE_DAYS cambia la antigüedad máxima del sandbox", () => {
    expect(loadMacConfig({ ...baseEnv, AGENT_SANDBOX_MAX_AGE_DAYS: "3" }).agent.sandboxMaxAgeDays).toBe(3);
    expect(() => loadMacConfig({ ...baseEnv, AGENT_SANDBOX_MAX_AGE_DAYS: "0" })).toThrow(/AGENT_SANDBOX_MAX_AGE_DAYS/);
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
      mirrorDir: "/home/me/.agent-runner/edcilo/docker-sandbox-test/repo",
      sandboxName: "agent-docker-sandbox-test",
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

describe("withTimeoutMinutes", () => {
  const config = combineConfig(loadMacConfig(baseEnv), parseRepoConfig("allowlist: [edcilo]\nproject: 1"));

  it("reemplaza el timeout del agente sin modificar la configuración original", () => {
    const original = config.agent.timeoutMs;

    expect(withTimeoutMinutes(config, 10).agent.timeoutMs).toBe(10 * 60_000);
    expect(config.agent.timeoutMs).toBe(original);
  });

  it("sin valor devuelve la misma configuración", () => {
    expect(withTimeoutMinutes(config, undefined)).toBe(config);
  });
});

describe("withGhCliToken", () => {
  const env = { AGENT_REPO: "edcilo/web" };

  it("con GH_TOKEN en el entorno no consulta a gh", async () => {
    let calls = 0;
    const result = await withGhCliToken({ ...env, GH_TOKEN: "ghp_env" }, async () => {
      calls++;
      return "gho_cli";
    });

    expect(result.GH_TOKEN).toBe("ghp_env");
    expect(calls).toBe(0);
  });

  it.each([undefined, "", "  "])("sin GH_TOKEN (%j) usa el token de gh", async (value) => {
    const result = await withGhCliToken({ ...env, GH_TOKEN: value }, async () => "gho_cli\n");

    expect(result).toEqual({ ...env, GH_TOKEN: "gho_cli" });
    expect(loadMacConfig(result).github.token).toBe("gho_cli");
  });

  it("si gh no tiene sesión, deja el entorno igual y loadMacConfig avisa", async () => {
    const result = await withGhCliToken(env, async () => undefined);

    expect(result).toEqual(env);
    expect(() => loadMacConfig(result)).toThrow(/GH_TOKEN/);
  });
});

describe("parseMacConfigFile", () => {
  it("lee KEY=VALUE e ignora comentarios, líneas vacías y comillas", () => {
    const text = '# límite global\n\nAGENT_MAX_CONCURRENT=1\nAGENT_SLOT_WAIT_MINUTES = "45"\nAGENT_KEEP_SANDBOX=\'true\'\n';

    expect(parseMacConfigFile(text)).toEqual({
      AGENT_MAX_CONCURRENT: "1",
      AGENT_SLOT_WAIT_MINUTES: "45",
      AGENT_KEEP_SANDBOX: "true",
    });
  });

  it("rechaza tokens y el repo sin mostrar el valor", () => {
    for (const key of ["GH_TOKEN", "AGENT_SANDBOX_GH_TOKEN", "AGENT_REPO", "AGENT_HOME"]) {
      const error = (() => {
        try {
          parseMacConfigFile(`${key}=secreto123`);
        } catch (e) {
          return e as Error;
        }
      })();
      expect(error).toBeInstanceOf(ConfigError);
      expect(error?.message).toContain(key);
      expect(error?.message).not.toContain("secreto123");
    }
  });

  it("rechaza claves desconocidas (p. ej. erratas) y líneas sin =", () => {
    expect(() => parseMacConfigFile("AGENT_MAX_CONCURENT=1")).toThrow(/línea 1.*AGENT_MAX_CONCURENT/);
    expect(() => parseMacConfigFile("# ok\nAGENT_MAX_CONCURRENT")).toThrow(/línea 2/);
  });
});

describe("macConfigPath", () => {
  it("está en AGENT_HOME, o en ~/.agent-runner", () => {
    expect(macConfigPath({ AGENT_HOME: "/datos/agent" })).toBe("/datos/agent/config.env");
    expect(macConfigPath({ HOME: "/Users/ana" })).toBe("/Users/ana/.agent-runner/config.env");
  });
});

describe("withMacConfigFile", () => {
  const env = { ...baseEnv, HOME: "/Users/ana" };
  const reads: string[] = [];
  const file = (text: string | undefined) => (path: string) => {
    reads.push(path);
    return text;
  };

  it("usa los valores del archivo global", () => {
    const config = loadMacConfig(withMacConfigFile(env, file("AGENT_MAX_CONCURRENT=1\n")));

    expect(config.agent.maxConcurrent).toBe(1);
    expect(reads.at(-1)).toBe("/Users/ana/.agent-runner/config.env");
  });

  it("la variable de entorno gana sobre el archivo; una vacía no cuenta", () => {
    const text = "AGENT_MAX_CONCURRENT=1\nAGENT_SLOT_WAIT_MINUTES=5\n";

    const config = loadMacConfig(
      withMacConfigFile({ ...env, AGENT_MAX_CONCURRENT: "3", AGENT_SLOT_WAIT_MINUTES: " " }, file(text)),
    );

    expect(config.agent.maxConcurrent).toBe(3);
    expect(config.agent.slotWaitMinutes).toBe(5);
  });

  it("sin archivo deja el entorno igual (valores por defecto)", () => {
    expect(withMacConfigFile(env, file(undefined))).toEqual(env);
    expect(loadMacConfig(withMacConfigFile(env, file(undefined))).agent.maxConcurrent).toBe(2);
  });

  it("un archivo inválido falla nombrando la ruta", () => {
    expect(() => withMacConfigFile(env, file("GH_TOKEN=x"))).toThrow(/config\.env/);
  });
});
