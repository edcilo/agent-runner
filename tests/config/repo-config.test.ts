import { describe, expect, it, vi } from "vitest";
import { ConfigError } from "../../src/config/config.js";
import { loadRepoConfig, parseRepoConfig, REPO_CONFIG_PATH, type RepoFiles } from "../../src/config/repo-config.js";
import { DEFAULT_WORKFLOWS_REPO } from "../../src/version.js";

const minimal = `
allowlist: [edcilo]
project: 1
`;

describe("parseRepoConfig", () => {
  it("con lo mínimo usa valores por defecto", () => {
    expect(parseRepoConfig(minimal)).toEqual({
      allowlist: ["edcilo"],
      project: 1,
      pullRequest: { base: "main" },
      protectedBranches: ["main"],
      agent: { model: "claude-opus-5-5", timeoutMinutes: 45, protectedPaths: [".github/", ".claude/"] },
      sandbox: {},
      workflows: { repo: DEFAULT_WORKFLOWS_REPO },
      language: "es",
    });
  });

  it("lee una configuración completa", () => {
    const config = parseRepoConfig(`
allowlist: [edcilo, otra-persona]
project: 3
pullRequest:
  base: develop
protectedBranches: [main, develop]
agent:
  model: claude-sonnet-5-5
  timeoutMinutes: 30
  protectedPaths: [".github/", "infra/"]
sandbox:
  setup: npm install
  verify: docker compose run --rm test
  image: node:22
  template: agent-node
workflows:
  repo: acme/agent-runner
`);

    expect(config).toEqual({
      allowlist: ["edcilo", "otra-persona"],
      project: 3,
      pullRequest: { base: "develop" },
      protectedBranches: ["main", "develop"],
      agent: { model: "claude-sonnet-5-5", timeoutMinutes: 30, protectedPaths: [".github/", "infra/"] },
      sandbox: {
        setup: "npm install",
        verify: "docker compose run --rm test",
        image: "node:22",
        template: "agent-node",
      },
      workflows: { repo: "acme/agent-runner" },
      language: "es",
    });
  });

  it("workflows.repo debe ser owner/name", () => {
    expect(() => parseRepoConfig(`${minimal}workflows:\n  repo: agent-runner\n`)).toThrow(/workflows\.repo/);
    expect(() => parseRepoConfig(`${minimal}workflows:\n  ref: v1\n`)).toThrow(/workflows.*ref/);
  });

  it("sin protectedBranches protege la rama destino de los PR", () => {
    const config = parseRepoConfig(`${minimal}pullRequest:\n  base: develop\n`);

    expect(config.protectedBranches).toEqual(["develop"]);
  });

  it.each([
    ["sin allowlist", "project: 1", /allowlist/],
    ["allowlist vacía", "allowlist: []\nproject: 1", /allowlist/],
    ["login inválido", "allowlist: [\"no válido\"]\nproject: 1", /allowlist\.0/],
    ["sin project", "allowlist: [edcilo]", /project/],
    ["project no entero", "allowlist: [edcilo]\nproject: 1.5", /project/],
    ["timeout en cero", `${minimal}agent:\n  timeoutMinutes: 0`, /agent\.timeoutMinutes/],
    ["rama con espacios", `${minimal}pullRequest:\n  base: "mi rama"`, /pullRequest\.base/],
    ["protectedBranches vacía", `${minimal}protectedBranches: []`, /protectedBranches/],
    ["setup vacío", `${minimal}sandbox:\n  setup: ""`, /sandbox\.setup/],
  ])("rechaza %s", (_caso, yaml, campo) => {
    expect(() => parseRepoConfig(yaml)).toThrow(ConfigError);
    expect(() => parseRepoConfig(yaml)).toThrow(campo);
  });

  describe("sandbox.network", () => {
    const withNetwork = (list: string) => `${minimal}sandbox:\n  network: ${list}\n`;

    it("sin la clave no hay reglas de red", () => {
      expect(parseRepoConfig(minimal).sandbox.network).toBeUndefined();
    });

    it("acepta dominios, comodines, puertos e IPv4, en minúsculas y sin repetidos", () => {
      const config = parseRepoConfig(
        withNetwork('[www.i18next.com, "*.callstack.com", "**.expo.dev", "api?.example.com", "api[12].example.com", react.i18next.com:443, 10.0.0.5, Docs.Expo.dev, docs.expo.dev]'),
      );

      expect(config.sandbox.network).toEqual([
        "www.i18next.com",
        "*.callstack.com",
        "**.expo.dev",
        "api?.example.com",
        "api[12].example.com",
        "react.i18next.com:443",
        "10.0.0.5",
        "docs.expo.dev",
      ]);
    });

    it("una lista vacía equivale a no tener reglas", () => {
      expect(parseRepoConfig(withNetwork("[]")).sandbox.network).toEqual([]);
    });

    it.each([
      ["toda la red", '["**"]'],
      ["un comodín solo", '["*"]'],
      ["un dominio de primer nivel con comodín", '["*.com"]'],
      ["un dominio de primer nivel con doble comodín", '["**.io"]'],
      ["solo comodines con un nivel fijo", '["a*.b*.com"]'],
    ])("rechaza %s por demasiado amplio", (_caso, list) => {
      expect(() => parseRepoConfig(withNetwork(list))).toThrow(/sandbox\.network\.0: .*(amplio)/);
    });

    it.each([
      ["espacios", '["bad host"]'],
      ["un esquema", '["https://jestjs.io"]'],
      ["una ruta", '["jestjs.io/docs"]'],
      ["un punto al inicio", '[".jestjs.io"]'],
      ["puntos seguidos", '["jestjs..io"]'],
      ["un puerto fuera de rango", '["jestjs.io:70000"]'],
      ["un puerto vacío", '["jestjs.io:"]'],
      ["un valor vacío", '[""]'],
      ["CIDR", '["10.0.0.0/8"]'],
    ])("rechaza un patrón con %s", (_caso, list) => {
      expect(() => parseRepoConfig(withNetwork(list))).toThrow(/sandbox\.network\.0: .*patrón/);
    });

    it("rechaza un valor que no es lista", () => {
      expect(() => parseRepoConfig(withNetwork("jestjs.io"))).toThrow(/sandbox\.network/);
    });
  });

  describe("sandbox.mcp", () => {
    const withMcp = (list: string) => `${minimal}sandbox:\n  mcp: ${list}\n`;

    it("sin la clave no hay servidores MCP", () => {
      expect(parseRepoConfig(minimal).sandbox.mcp).toBeUndefined();
    });

    it("acepta nombres de servidores registrados con sbx mcp add, sin repetidos", () => {
      expect(parseRepoConfig(withMcp("[context7, notion, my_docs.v2, context7]")).sandbox.mcp).toEqual([
        "context7",
        "notion",
        "my_docs.v2",
      ]);
    });

    it.each([
      ["una URL", '["https://mcp.context7.com/mcp"]'],
      ["espacios", '["mi server"]'],
      ["un guion al inicio", '["-x"]'],
      ["un valor vacío", '[""]'],
    ])("rechaza un nombre con %s", (_caso, list) => {
      expect(() => parseRepoConfig(withMcp(list))).toThrow(/sandbox\.mcp\.0: .*sbx mcp add/);
    });
  });

  it("rechaza claves desconocidas para detectar errores de escritura", () => {
    expect(() => parseRepoConfig(`${minimal}alowlist: [x]`)).toThrow(/alowlist/);
    expect(() => parseRepoConfig(`${minimal}agent:\n  modelo: x`)).toThrow(/modelo/);
  });

  it("rechaza YAML mal formado con un mensaje claro", () => {
    expect(() => parseRepoConfig("allowlist: [edcilo\nproject: 1")).toThrow(ConfigError);
    expect(() => parseRepoConfig("allowlist: [edcilo\nproject: 1")).toThrow(/YAML/);
  });

  it("rechaza un archivo vacío o que no es un objeto", () => {
    expect(() => parseRepoConfig("")).toThrow(ConfigError);
    expect(() => parseRepoConfig("- a\n- b")).toThrow(ConfigError);
  });

  it("indica el archivo en los mensajes de error", () => {
    expect(() => parseRepoConfig("project: 1")).toThrow(REPO_CONFIG_PATH);
  });
});

describe("loadRepoConfig", () => {
  function files(content: string | undefined, defaultBranch = "main"): RepoFiles & { read: ReturnType<typeof vi.fn> } {
    return {
      defaultBranch: vi.fn().mockResolvedValue(defaultBranch),
      read: vi.fn().mockResolvedValue(content),
    };
  }

  it("lee el archivo desde la rama por defecto del repositorio", async () => {
    const source = files(minimal, "trunk");

    await expect(loadRepoConfig(source)).resolves.toMatchObject({ allowlist: ["edcilo"], project: 1 });
    expect(source.read).toHaveBeenCalledWith(REPO_CONFIG_PATH, "trunk");
  });

  it("si no existe el archivo, explica cómo crearlo", async () => {
    const error = await loadRepoConfig(files(undefined, "main")).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ConfigError);
    expect(String(error)).toContain(REPO_CONFIG_PATH);
    expect(String(error)).toContain("main");
    expect(String(error)).toContain("agent-runner init");
  });

  it("indica la rama en los errores de validación", async () => {
    await expect(loadRepoConfig(files("project: 1", "trunk"))).rejects.toThrow(/trunk/);
  });
});

describe("language", () => {
  const base = "allowlist: [edcilo]\nproject: 1\n";

  it("sin la clave es español: los configs anteriores a la i18n no cambian", () => {
    expect(parseRepoConfig(base).language).toBe("es");
  });

  it("acepta en y es", () => {
    expect(parseRepoConfig(`${base}language: en\n`).language).toBe("en");
    expect(parseRepoConfig(`${base}language: es\n`).language).toBe("es");
  });

  it("otro idioma es un error", () => {
    expect(() => parseRepoConfig(`${base}language: fr\n`)).toThrow(/language/);
  });
});
