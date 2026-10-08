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
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

const trimmed = z.string().trim();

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
  };
}
