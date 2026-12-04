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
      agent: { model: "claude-opus-5-5", timeoutMinutes: 45, protectedPaths: [".github/"] },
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
