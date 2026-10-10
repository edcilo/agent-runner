import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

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

export interface Config {
  github: {
    token: string;
    owner: string;
    repo: string;
    projectOwner: string;
    projectNumber: number;
  };
  labels: typeof LABELS;
  statuses: typeof STATUSES;
  allowlist: string[];
  workDir: string;
  agent: {
    model: string;
    timeoutMs: number;
    maxTurns: number;
    keepSandbox: boolean;
    reposDir: string;
    logsDir: string;
    baseBranch: string;
    /** Días que se conservan logs y TASK.md (mantenimiento). */
    retentionDays: number;
    /** Horas tras las que un `agent:ready` sin procesar se considera expirado en la cola. */
    readyExpiryHours: number;
    /** Reintentos automáticos por issue tras un límite de uso de Claude. */
    usageLimitMaxRetries: number;
    /** Días de anticipación para avisar del vencimiento de los tokens. */
    tokenWarnDays: number;
    /** Solo necesario con el agente real (ver requireSandboxToken). */
    sandboxToken?: string;
  };
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

const trimmed = z.string().trim();

function positiveInt(fallback: string) {
  return trimmed.regex(/^[1-9]\d*$/, "debe ser un entero positivo").default(fallback).transform(Number);
}

function positiveNumber(fallback: string) {
  return trimmed
    .regex(/^\d+(\.\d+)?$/, "debe ser un número positivo")
    .default(fallback)
    .transform(Number)
    .refine((value) => value > 0, "debe ser un número positivo");
}

const envSchema = z.object({
  GH_TOKEN: z.string({ error: "es obligatorio" }).trim().min(1, "es obligatorio"),
  AGENT_REPO: trimmed
    .regex(/^[\w.-]+\/[\w.-]+$/, "debe tener el formato owner/name")
    .default("edcilo/docker-sandbox-test"),
  AGENT_PROJECT_OWNER: trimmed.min(1).optional(),
  AGENT_PROJECT_NUMBER: trimmed
    .regex(/^[1-9]\d*$/, "debe ser un entero positivo")
    .default("1")
    .transform(Number),
  AGENT_ALLOWLIST: z
    .string()
    .default("edcilo")
    .transform((value) =>
      value
        .split(",")
        .map((login) => login.trim())
        .filter(Boolean),
    )
    .refine((logins) => logins.length > 0, "debe tener al menos un usuario"),
  AGENT_WORK_DIR: trimmed.min(1).default(".agent-work"),
  AGENT_SANDBOX_GH_TOKEN: trimmed.min(1).optional(),
  AGENT_MODEL: trimmed.min(1).default("claude-opus-5-5"),
  AGENT_TIMEOUT_MINUTES: positiveInt("45"),
  AGENT_MAX_TURNS: positiveInt("150"),
  AGENT_KEEP_SANDBOX: trimmed
    .regex(/^(1|0|true|false)$/i, "debe ser 1, 0, true o false")
    .default("false")
    .transform((value) => value === "1" || value.toLowerCase() === "true"),
  AGENT_REPOS_DIR: trimmed.min(1).optional(),
  AGENT_LOGS_DIR: trimmed.min(1).optional(),
  AGENT_BASE_BRANCH: trimmed.min(1).default("main"),
  AGENT_RETENTION_DAYS: positiveInt("30"),
  AGENT_READY_EXPIRY_HOURS: positiveNumber("24"),
  AGENT_USAGE_LIMIT_MAX_RETRIES: positiveInt("3"),
  AGENT_TOKEN_EXPIRY_WARN_DAYS: positiveInt("14"),
  HOME: z.string().optional(),
});

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    // Solo se reportan la variable y el motivo, nunca el valor recibido (podría ser el token).
    const issues = result.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
    throw new ConfigError(`Configuración inválida:\n- ${issues.join("\n- ")}`);
  }

  const parsed = result.data;
  const [owner, repo] = parsed.AGENT_REPO.split("/") as [string, string];

  return {
    github: {
      token: parsed.GH_TOKEN,
      owner,
      repo,
      projectOwner: parsed.AGENT_PROJECT_OWNER ?? owner,
      projectNumber: parsed.AGENT_PROJECT_NUMBER,
    },
    labels: LABELS,
    statuses: STATUSES,
    allowlist: parsed.AGENT_ALLOWLIST,
    workDir: parsed.AGENT_WORK_DIR,
    agent: {
      model: parsed.AGENT_MODEL,
      timeoutMs: parsed.AGENT_TIMEOUT_MINUTES * 60_000,
      maxTurns: parsed.AGENT_MAX_TURNS,
      keepSandbox: parsed.AGENT_KEEP_SANDBOX,
      reposDir: parsed.AGENT_REPOS_DIR ?? join(parsed.HOME ?? homedir(), ".agent-runner", "repos"),
      logsDir: parsed.AGENT_LOGS_DIR ?? join(parsed.HOME ?? homedir(), ".agent-runner", "logs"),
      baseBranch: parsed.AGENT_BASE_BRANCH,
      retentionDays: parsed.AGENT_RETENTION_DAYS,
      readyExpiryHours: parsed.AGENT_READY_EXPIRY_HOURS,
      usageLimitMaxRetries: parsed.AGENT_USAGE_LIMIT_MAX_RETRIES,
      tokenWarnDays: parsed.AGENT_TOKEN_EXPIRY_WARN_DAYS,
      ...(parsed.AGENT_SANDBOX_GH_TOKEN ? { sandboxToken: parsed.AGENT_SANDBOX_GH_TOKEN } : {}),
    },
  };
}

/** Token del agente; obligatorio solo cuando se usa el agente real (no `--simulate`). */
export function requireSandboxToken(config: Config): string {
  if (!config.agent.sandboxToken) {
    throw new ConfigError("Configuración inválida:\n- AGENT_SANDBOX_GH_TOKEN: es obligatorio para el agente real");
  }
  return config.agent.sandboxToken;
}
