import type { RawComment } from "../github/issues.js";
import { parseMeta } from "../github/meta.js";
import { AGENT_COMMENT_MARKER } from "../github/task.js";

export type UsageLimitPlan =
  | { action: "none" }
  | { action: "wait"; retryAt: number }
  | { action: "retry"; attempt: number }
  | { action: "exhausted" };

/** Espera si el fallo no trae la hora de reinicio del límite. */
const FALLBACK_WAIT_MS = 60 * 60 * 1000;

/**
 * Decide si reintentar una tarea que falló por límite de uso (D6/D6'), según el último comentario
 * del orquestador con metadatos. Los reintentos se cuentan por issue (máximo `maxRetries`).
 */
export function planUsageLimitRetry(comments: readonly RawComment[], now: number, maxRetries: number): UsageLimitPlan {
  const metas = comments
    .filter((comment) => comment.body?.includes(AGENT_COMMENT_MARKER))
    .flatMap((comment) => {
      const meta = parseMeta(comment.body ?? "");
      return meta ? [{ meta, at: Date.parse(comment.created_at) }] : [];
    });

  const last = metas.at(-1);
  if (!last || last.meta.kind !== "usage_limit") return { action: "none" };

  const retryAt = last.meta.retryAt ?? last.at + FALLBACK_WAIT_MS;
  if (now < retryAt) return { action: "wait", retryAt };

  const retries = metas.filter(({ meta }) => meta.kind === "usage_limit_retry").length;
  return retries >= maxRetries ? { action: "exhausted" } : { action: "retry", attempt: retries + 1 };
}
