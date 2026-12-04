import { parse, YAMLParseError } from "yaml";
import { z } from "zod";
import { LANGUAGES, type Lang } from "../i18n/index.js";
import { DEFAULT_WORKFLOWS_REPO } from "../version.js";
import { ConfigError } from "./config.js";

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

const login = z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/, "no es un usuario de GitHub válido");
// Nombres de rama sin espacios ni caracteres que git rechaza.
const branch = z.string().regex(/^(?!\/)(?!.*\.\.)[^\s~^:?*[\\]+(?<![/.])$/, "no es un nombre de rama válido");
const command = z.string().trim().min(1, "no puede estar vacío");
const repoName = z.string().regex(/^[\w.-]+\/[\w.-]+$/, "debe tener el formato owner/name");

const schema = z
  .strictObject({
    allowlist: z.array(login).min(1, "debe tener al menos un usuario"),
    project: z.number().int().positive(),
    pullRequest: z.strictObject({ base: branch.default("main") }).default({ base: "main" }),
    protectedBranches: z.array(branch).min(1, "debe tener al menos una rama").optional(),
    agent: z
      .strictObject({
        model: z.string().trim().min(1).default("claude-opus-5-5"),
        timeoutMinutes: z.number().int().positive().default(45),
        protectedPaths: z.array(z.string().trim().min(1)).default([".github/"]),
      })
      .default({ model: "claude-opus-5-5", timeoutMinutes: 45, protectedPaths: [".github/"] }),
    sandbox: z
      .strictObject({ setup: command, verify: command, image: command, template: command }).partial()
      .default({}),
    workflows: z
      .strictObject({ repo: repoName.default(DEFAULT_WORKFLOWS_REPO) })
      .default({ repo: DEFAULT_WORKFLOWS_REPO }),
    // Sin la clave es un config anterior a la i18n (Fase 11): esos repos siguen en español.
    language: z.enum(LANGUAGES, { message: "debe ser en o es" }).default("es"),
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
    throw new ConfigError(`${source} no es YAML válido: ${detail}`);
  }

  const result = schema.safeParse(data ?? {});
  if (!result.success) {
    const issues = result.error.issues.map((issue) => {
      const keys = issue.code === "unrecognized_keys" ? ` (${issue.keys.join(", ")})` : "";
      return `${issue.path.join(".") || "(raíz)"}: ${issue.message}${keys}`;
    });
    throw new ConfigError(`Configuración inválida en ${source}:\n- ${issues.join("\n- ")}`);
  }
  return result.data;
}

/** Lee la configuración desde la rama por defecto, nunca desde la rama del agente. */
export async function loadRepoConfig(files: RepoFiles): Promise<RepoConfig> {
  const ref = await files.defaultBranch();
  const text = await files.read(REPO_CONFIG_PATH, ref);
  if (text === undefined) {
    throw new ConfigError(
      `No existe ${REPO_CONFIG_PATH} en la rama ${ref}. Créalo con \`agent-runner init\` o a mano ` +
        "(ver el README) y mergéalo en la rama por defecto.",
    );
  }
  return parseRepoConfig(text, ` (rama ${ref})`);
}
