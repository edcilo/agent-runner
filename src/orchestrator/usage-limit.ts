import type { RawComment } from "../github/issues.js";
import { parseMeta } from "../github/meta.js";
import { AGENT_COMMENT_MARKER } from "../github/task.js";

/**
 * Fallos que el mantenimiento reintenta solo: límite de uso de Claude, Mac sin lugar libre y
 * sesión de Docker de `sbx` caducada (Fase 9; solo cuando `sbx` vuelve a responder).
 */
export type AutoRetryKind = "usage_limit" | "busy" | "docker_login";

export type AutoRetryPlan =
  | { action: "none" }
  | { action: "wait"; kind: AutoRetryKind; retryAt: number }
  | { action: "retry"; kind: AutoRetryKind; attempt: number }
  | { action: "exhausted"; kind: AutoRetryKind };

const AUTO_RETRY_KINDS: readonly string[] = ["usage_limit", "busy", "docker_login"] satisfies AutoRetryKind[];

/** Espera si el fallo no trae la hora de reintento: el límite de uso, 60 min; los demás, ninguna. */
const FALLBACK_WAIT_MS: Record<AutoRetryKind, number> = { usage_limit: 60 * 60 * 1000, busy: 0, docker_login: 0 };

/**
 * Decide si reintentar una tarea fallida (D6/D6' y `busy`), según el último comentario del
 * orquestador con metadatos. Los reintentos se cuentan por issue y por tipo (máximo `maxRetries`).
 */
export function planAutoRetry(comments: readonly RawComment[], now: number, maxRetries: number): AutoRetryPlan {
  const metas = comments
    .filter((comment) => comment.body?.includes(AGENT_COMMENT_MARKER))
    .flatMap((comment) => {
      const meta = parseMeta(comment.body ?? "");
      return meta ? [{ meta, at: Date.parse(comment.created_at) }] : [];
    });

  const last = metas.at(-1);
  if (!last || !AUTO_RETRY_KINDS.includes(last.meta.kind)) return { action: "none" };
  const kind = last.meta.kind as AutoRetryKind;

  const retryAt = last.meta.retryAt ?? last.at + FALLBACK_WAIT_MS[kind];
  if (now < retryAt) return { action: "wait", kind, retryAt };

  const retries = metas.filter(({ meta }) => meta.kind === `${kind}_retry`).length;
  return retries >= maxRetries ? { action: "exhausted", kind } : { action: "retry", kind, attempt: retries + 1 };
}
