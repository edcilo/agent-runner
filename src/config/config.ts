import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { repoPaths, repoSandboxName } from "./paths.js";
import type { RepoConfig, SandboxSettings } from "./repo-config.js";
import { cliMessages } from "../messages.js";
import type { Lang } from "../i18n/index.js";

const c = () => cliMessages().config;

export const LABELS = {
  ready: "agent:ready",
  working: "agent:working",
  changed: "agent:changed",
  review: "agent:review",
  failed: "agent:failed",
} as const;

export const STATUSES = {
  backlog: "Backlog",
  ready: "Ready for agent",
  inProgress: "In progress",
  review: "In review",
  blocked: "Blocked",
  done: "Done",
} as const;

/** Variables de entorno de la Mac: tokens, rutas y operación. */
export interface MacConfig {
  github: { token: string; owner: string; repo: string };
  /** Carpetas de TASK.md por issue. */
  workDir: string;
  agent: {
    maxTurns: number;
    keepSandbox: boolean;
    /** Sandbox del repositorio (`agent-<slug>`). */
    sandboxName: string;
    /** Copia espejo del repositorio que se monta en el sandbox. */
    mirrorDir: string;
    /** Metadatos del sandbox (fecha de creación y plantilla). */
    sandboxStateFile: string;
    /** Días tras los que el sandbox se recrea en lugar de reutilizarse. */
    sandboxMaxAgeDays: number;
    logsDir: string;
    /** Días que se conservan logs y TASK.md (mantenimiento). */
    retentionDays: number;
    /** Horas tras las que un `agent:ready` sin procesar se considera expirado en la cola. */
    readyExpiryHours: number;
    /** Reintentos automáticos por issue tras un límite de uso de Claude. */
    usageLimitMaxRetries: number;
    /** Días de anticipación para avisar del vencimiento de los tokens. */
    tokenWarnDays: number;
    /** Lugares del límite global de agentes (`<AGENT_HOME>/slots`), compartidos por todos los repos. */
    slotsDir: string;
    /** Agentes a la vez en la Mac (`AGENT_MAX_CONCURRENT`). */
    maxConcurrent: number;
    /** Minutos que una tarea espera un lugar libre antes de fallar con `busy`. */
    slotWaitMinutes: number;
    /** Solo necesario con el agente real (ver requireSandboxToken). */
    sandboxToken?: string;
  };
}

/** Configuración completa: la de la Mac más `.github/agent-runner.yml` del repositorio. */
export interface Config {
  github: MacConfig["github"] & {
    projectOwner: string;
    projectNumber: number;
  };
  labels: typeof LABELS;
  statuses: typeof STATUSES;
  allowlist: string[];
  workDir: string;
  protectedBranches: string[];
  sandbox: SandboxSettings;
  /** Idioma de lo que ve el repo (`language` en `.github/agent-runner.yml`). */
  language: Lang;
  agent: MacConfig["agent"] & {
    model: string;
    timeoutMs: number;
    /** Rama destino de los PR y base de la rama del agente. */
    baseBranch: string;
    protectedPaths: string[];
  };
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

const trimmed = z.string().trim();

function positiveInt(fallback: string) {
  return trimmed.regex(/^[1-9]\d*$/, { error: () => c().positiveInt }).default(fallback).transform(Number);
}

function positiveNumber(fallback: string) {
  return trimmed
    .regex(/^\d+(\.\d+)?$/, { error: () => c().positiveNumber })
    .default(fallback)
    .transform(Number)
    .refine((value) => value > 0, { error: () => c().positiveNumber });
}

const envSchema = z.object({
  GH_TOKEN: z.string({ error: () => c().required }).trim().min(1, { error: () => c().required }),
  AGENT_REPO: z
    .string({ error: () => c().requiredRepo })
    .trim()
    .regex(/^[\w.-]+\/[\w.-]+$/, { error: () => c().ownerName }),
  /** Base de los datos por repositorio: `<AGENT_HOME>/<owner>/<repo>/{repo,work,logs}`. */
  AGENT_HOME: trimmed.min(1).optional(),
  AGENT_SANDBOX_GH_TOKEN: trimmed.min(1).optional(),
  AGENT_MAX_TURNS: positiveInt("150"),
  AGENT_KEEP_SANDBOX: trimmed
    .regex(/^(1|0|true|false)$/i, { error: () => c().boolean })
    .default("false")
    .transform((value) => value === "1" || value.toLowerCase() === "true"),
  AGENT_RETENTION_DAYS: positiveInt("30"),
  AGENT_SANDBOX_MAX_AGE_DAYS: positiveInt("7"),
  AGENT_READY_EXPIRY_HOURS: positiveNumber("24"),
  AGENT_USAGE_LIMIT_MAX_RETRIES: positiveInt("3"),
  AGENT_TOKEN_EXPIRY_WARN_DAYS: positiveInt("14"),
  AGENT_MAX_CONCURRENT: positiveInt("2"),
  AGENT_SLOT_WAIT_MINUTES: positiveNumber("30"),
  HOME: z.string().optional(),
});

export function loadMacConfig(env: Record<string, string | undefined> = process.env): MacConfig {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    // Solo se reportan la variable y el motivo, nunca el valor recibido (podría ser el token).
    const issues = result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
    throw new ConfigError(`${c().invalid}\n- ${issues.join("\n- ")}`);
  }

  const parsed = result.data;
  const [owner, repo] = parsed.AGENT_REPO.split("/") as [string, string];
  const home = parsed.AGENT_HOME ?? join(parsed.HOME ?? homedir(), ".agent-runner");
  const paths = repoPaths(home, owner, repo);

  return {
    github: { token: parsed.GH_TOKEN, owner, repo },
    workDir: paths.work,
    agent: {
      maxTurns: parsed.AGENT_MAX_TURNS,
      keepSandbox: parsed.AGENT_KEEP_SANDBOX,
      sandboxName: repoSandboxName(owner, repo),
      mirrorDir: paths.mirror,
      sandboxStateFile: paths.sandboxState,
      sandboxMaxAgeDays: parsed.AGENT_SANDBOX_MAX_AGE_DAYS,
      logsDir: paths.logs,
      retentionDays: parsed.AGENT_RETENTION_DAYS,
      readyExpiryHours: parsed.AGENT_READY_EXPIRY_HOURS,
      usageLimitMaxRetries: parsed.AGENT_USAGE_LIMIT_MAX_RETRIES,
      tokenWarnDays: parsed.AGENT_TOKEN_EXPIRY_WARN_DAYS,
      slotsDir: join(home, "slots"),
      maxConcurrent: parsed.AGENT_MAX_CONCURRENT,
      slotWaitMinutes: parsed.AGENT_SLOT_WAIT_MINUTES,
      ...(parsed.AGENT_SANDBOX_GH_TOKEN ? { sandboxToken: parsed.AGENT_SANDBOX_GH_TOKEN } : {}),
    },
  };
}

export function combineConfig(mac: MacConfig, repo: RepoConfig): Config {
  return {
    // En una cuenta personal, el Project es del dueño del repositorio.
    github: { ...mac.github, projectOwner: mac.github.owner, projectNumber: repo.project },
    labels: LABELS,
    statuses: STATUSES,
    allowlist: repo.allowlist,
    workDir: mac.workDir,
    protectedBranches: repo.protectedBranches,
    sandbox: repo.sandbox,
    language: repo.language,
    agent: {
      ...mac.agent,
      model: repo.agent.model,
      timeoutMs: repo.agent.timeoutMinutes * 60_000,
      baseBranch: repo.pullRequest.base,
      protectedPaths: repo.agent.protectedPaths,
    },
  };
}

/** La configuración con otro timeout del agente (`run --timeout-minutes`); sin valor, la misma. */
export function withTimeoutMinutes(config: Config, minutes: number | undefined): Config {
  if (minutes === undefined) return config;
  return { ...config, agent: { ...config.agent, timeoutMs: minutes * 60_000 } };
}

/**
 * Comandos que corren en la Mac (`init`, `doctor`): sin GH_TOKEN en el entorno usan la sesión de `gh`
 * (`gh auth token`). En Actions GH_TOKEN siempre viene del secret, así que no se consulta a gh.
 */
export async function withGhCliToken(
  env: Record<string, string | undefined>,
  ghAuthToken: () => Promise<string | undefined>,
): Promise<Record<string, string | undefined>> {
  if (env.GH_TOKEN?.trim()) return env;
  const token = (await ghAuthToken())?.trim();
  return token ? { ...env, GH_TOKEN: token } : env;
}

/**
 * Ajustes de operación que admite `<AGENT_HOME>/config.env`, el archivo global de la Mac. Nunca tokens
 * ni el repo (vienen de los workflows), ni AGENT_HOME (define dónde está el archivo).
 */
export const MAC_CONFIG_KEYS = [
  "AGENT_MAX_CONCURRENT",
  "AGENT_SLOT_WAIT_MINUTES",
  "AGENT_MAX_TURNS",
  "AGENT_KEEP_SANDBOX",
  "AGENT_RETENTION_DAYS",
  "AGENT_SANDBOX_MAX_AGE_DAYS",
  "AGENT_READY_EXPIRY_HOURS",
  "AGENT_USAGE_LIMIT_MAX_RETRIES",
  "AGENT_TOKEN_EXPIRY_WARN_DAYS",
] as const;

const MAC_CONFIG_KEY_SET = new Set<string>(MAC_CONFIG_KEYS);

export function macConfigPath(env: Record<string, string | undefined>): string {
  return join(env.AGENT_HOME?.trim() || join(env.HOME ?? homedir(), ".agent-runner"), "config.env");
}

/** `KEY=VALUE` por línea, con `#` para comentarios y comillas opcionales. Los errores nunca muestran el valor. */
export function parseMacConfigFile(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  text.split("\n").forEach((raw, index) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const equals = line.indexOf("=");
    if (equals < 1) throw new ConfigError(c().expectedKeyValue(index + 1));
    const key = line.slice(0, equals).trim();
    if (!MAC_CONFIG_KEY_SET.has(key)) {
      throw new ConfigError(c().unsupportedKey(index + 1, key, MAC_CONFIG_KEYS.join(", ")));
    }
    values[key] = line
      .slice(equals + 1)
      .trim()
      .replace(/^(["'])(.*)\1$/, "$2");
  });
  return values;
}

/**
 * Agrega los valores de `config.env` (global de la Mac, lo leen todos los runners en cada tarea) al
 * entorno. Una variable de entorno con valor gana sobre el archivo; sin archivo, el entorno queda igual.
 */
export function withMacConfigFile(
  env: Record<string, string | undefined>,
  read: (path: string) => string | undefined,
): Record<string, string | undefined> {
  const path = macConfigPath(env);
  const text = read(path);
  if (text === undefined) return env;
  let file: Record<string, string>;
  try {
    file = parseMacConfigFile(text);
  } catch (error) {
    throw new ConfigError(`${c().invalidIn(path)} ${(error as Error).message}`);
  }
  const fromEnv = Object.fromEntries(Object.entries(env).filter(([, value]) => value?.trim()));
  return { ...file, ...fromEnv };
}

/** Token del agente; obligatorio solo cuando se usa el agente real (no `--simulate`). */
export function requireSandboxToken(config: Config): string {
  if (!config.agent.sandboxToken) {
    throw new ConfigError(`${c().invalid}\n- ${c().sandboxToken}`);
  }
  return config.agent.sandboxToken;
}
