import { parse, YAMLParseError } from "yaml";
import { z } from "zod";
import { LANGUAGES, type Lang } from "../i18n/index.js";
import { DEFAULT_WORKFLOWS_REPO } from "../version.js";
import { ConfigError } from "./config.js";
import { parseNetworkPattern } from "./network.js";
import { cliMessages } from "../messages.js";

const c = () => cliMessages().config;

/** Configuración del flujo, versionada en cada repositorio. */
export const REPO_CONFIG_PATH = ".github/agent-runner.yml";

export interface SandboxSettings {
  /** Se ejecuta en el sandbox antes que Claude (dependencias). */
  setup?: string | undefined;
  /** Cómo verificar con el Docker del propio repo (p. ej. `docker compose run --rm test`). */
  verify?: string | undefined;
  /** Imagen oficial para `docker run` si el repo no tiene Docker propio. */
  image?: string | undefined;
  /** Plantilla propia de `sbx`; opcional, solo como optimización. */
  template?: string | undefined;
  /** Hosts que el sandbox puede alcanzar además de la política global de `sbx` (sin repetidos). */
  network?: string[] | undefined;
  /** Servidores MCP registrados en la Mac (`sbx mcp add`) que se cargan en el sandbox (sin repetidos). */
  mcp?: string[] | undefined;
}

export interface RepoConfig {
  allowlist: string[];
  /** Número del Project del dueño del repositorio. */
  project: number;
  pullRequest: { base: string };
  protectedBranches: string[];
  agent: { model: string; timeoutMinutes: number; protectedPaths: string[] };
  sandbox: SandboxSettings;
  /** Repo (`owner/name`) de los workflows reutilizables que llaman los `agent-*.yml`. */
  workflows: { repo: string };
  /** Idioma de lo que ve el repo (comentarios, Issue Form, MANUAL.md…). Sin la clave, español. */
  language: Lang;
}

/** Lectura de archivos del repositorio en GitHub. */
export interface RepoFiles {
  defaultBranch(): Promise<string>;
  /** Contenido del archivo en `ref`; undefined si no existe. */
  read(path: string, ref: string): Promise<string | undefined>;
}

/** Rutas que el agente no modifica salvo petición explícita: el flujo (.github/) y su propia configuración (.claude/). */
export const DEFAULT_PROTECTED_PATHS = [".github/", ".claude/"];

const login = z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/, { error: () => c().login });
// Nombres de rama sin espacios ni caracteres que git rechaza.
const branch = z.string().regex(/^(?!\/)(?!.*\.\.)[^\s~^:?*[\\]+(?<![/.])$/, { error: () => c().branchName });
const command = z.string().trim().min(1, { error: () => c().empty });
const repoName = z.string().regex(/^[\w.-]+\/[\w.-]+$/, { error: () => c().ownerName });
const mcpName = z.string().regex(/^[A-Za-z0-9][\w.-]*$/, { error: () => c().mcpName });
const networkPattern = z.string().transform((raw, ctx) => {
  const parsed = parseNetworkPattern(raw);
  if ("pattern" in parsed) return parsed.pattern;
  ctx.issues.push({
    code: "custom",
    input: raw,
    message: parsed.error === "tooBroad" ? c().networkTooBroad(raw) : c().networkPattern(raw),
  });
  return z.NEVER;
});

const schema = z
  .strictObject({
    allowlist: z.array(login).min(1, { error: () => c().oneUser }),
    project: z.number().int().positive(),
    pullRequest: z.strictObject({ base: branch.default("main") }).default({ base: "main" }),
    protectedBranches: z.array(branch).min(1, { error: () => c().oneBranch }).optional(),
    agent: z
      .strictObject({
        model: z.string().trim().min(1).default("claude-opus-5-5"),
        timeoutMinutes: z.number().int().positive().default(45),
        protectedPaths: z.array(z.string().trim().min(1)).default(DEFAULT_PROTECTED_PATHS),
      })
      .default({ model: "claude-opus-5-5", timeoutMinutes: 45, protectedPaths: DEFAULT_PROTECTED_PATHS }),
    sandbox: z
      .strictObject({
        setup: command,
        verify: command,
        image: command,
        template: command,
        network: z.array(networkPattern).transform((patterns) => [...new Set(patterns)]),
        mcp: z.array(mcpName).transform((names) => [...new Set(names)]),
      })
      .partial()
      .default({}),
    workflows: z
      .strictObject({ repo: repoName.default(DEFAULT_WORKFLOWS_REPO) })
      .default({ repo: DEFAULT_WORKFLOWS_REPO }),
    // Sin la clave es un config anterior a la i18n (Fase 11): esos repos siguen en español.
    language: z.enum(LANGUAGES, { error: () => c().language }).default("es"),
  })
  .transform(({ protectedBranches, ...config }) => ({
    ...config,
    // Sin lista explícita se protege la rama destino de los PR.
    protectedBranches: protectedBranches ?? [config.pullRequest.base],
  }));

/** Valida el contenido de `agent-runner.yml`. `where` se agrega a los mensajes (p. ej. la rama). */
export function parseRepoConfig(text: string, where = ""): RepoConfig {
  const source = `${REPO_CONFIG_PATH}${where}`;
  let data: unknown;
  try {
    data = parse(text);
  } catch (error) {
    const detail = error instanceof YAMLParseError ? error.message.split("\n")[0] : String(error);
    throw new ConfigError(c().notYaml(source, detail ?? ""));
  }

  const result = schema.safeParse(data ?? {});
  if (!result.success) {
    const issues = result.error.issues.map((issue) => {
      const keys = issue.code === "unrecognized_keys" ? ` (${issue.keys.join(", ")})` : "";
      return `${issue.path.join(".") || c().root}: ${issue.message}${keys}`;
    });
    throw new ConfigError(`${c().invalidIn(source)}\n- ${issues.join("\n- ")}`);
  }
  return result.data;
}

/**
 * Idioma del repo para un comando que no necesita el resto del config (`merged`); undefined si
 * el config no existe o no es válido: el comando sigue en el idioma del entorno.
 */
export async function readRepoLanguage(files: RepoFiles): Promise<Lang | undefined> {
  try {
    return (await loadRepoConfig(files)).language;
  } catch {
    return undefined;
  }
}

/** Lee la configuración desde la rama por defecto, nunca desde la rama del agente. */
export async function loadRepoConfig(files: RepoFiles): Promise<RepoConfig> {
  const ref = await files.defaultBranch();
  const text = await files.read(REPO_CONFIG_PATH, ref);
  if (text === undefined) {
    throw new ConfigError(c().missing(REPO_CONFIG_PATH, ref));
  }
  return parseRepoConfig(text, c().branch(ref));
}
