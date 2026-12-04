import { repoMessages } from "../orchestrator/messages.js";
import type { ClaudeOutput } from "./claude-output.js";

/** Tipo de fallo de una ejecución; define el mensaje y la sugerencia del comentario. */
export type FailureKind =
  // Reportados por Claude Code
  | "usage_limit"
  | "max_turns"
  | "prompt_too_long"
  | "api_error"
  | "execution_error"
  // Detectados por el orquestador
  | "timeout"
  | "invalid_output"
  | "no_pr"
  | "draft_pr"
  | "wrong_base"
  | "setup_failed"
  | "busy"
  | "main_push"
  | "agent_error"
  | "docker_login"
  | "orchestrator_error"
  | "interrupted"
  | "simulated";

export interface ClassifiedFailure {
  kind: FailureKind;
  reason: string;
  hint: string;
}

/** Sugerencias del comentario de fallo, en el idioma del repo. */
export const failureHints = () => repoMessages().hints;

/** `sbx` responde así cuando caducó el login de Docker (Fase 9, D1). */
export function isDockerLoginError(message: string): boolean {
  return /not signed in to docker/i.test(message);
}

/** Fallo de una tarea por la sesión de Docker caducada; `message` es el error crudo de `sbx`. */
export function dockerLoginFailure(message: string): ClassifiedFailure {
  return {
    kind: "docker_login",
    // `sbx` agrega "try: sbx login" en otra línea; el motivo va en una sola.
    reason: repoMessages().reasons.dockerLogin(message.replace(/\s+/g, " ").trim()),
    hint: failureHints().docker_login,
  };
}

/** Clasifica una salida de Claude Code que no terminó bien (ver phase_3.md, tarea 1). */
export function classifyClaudeFailure(output: ClaudeOutput): ClassifiedFailure {
  const { result, errors, subtype, terminalReason, apiErrorStatus } = output;
  const detail = errors.length > 0 ? errors.join("; ") : result.trim();
  const r = repoMessages().reasons;
  const hints = failureHints();

  const limit = /hit your ([^\n]*?limit(?: · resets [^\n]+)?)\s*$/im.exec(result);
  if (apiErrorStatus === 429 || limit) {
    return {
      kind: "usage_limit",
      reason: r.usageLimit(limit?.[1]?.trim()),
      hint: hints.usage_limit,
    };
  }

  if (subtype === "error_max_turns" || terminalReason === "max_turns") {
    return {
      kind: "max_turns",
      reason: r.maxTurns(detail || r.turns(output.usage.numTurns)),
      hint: hints.max_turns,
    };
  }

  if (terminalReason === "prompt_too_long") {
    return {
      kind: "prompt_too_long",
      reason: r.promptTooLong,
      hint: hints.prompt_too_long,
    };
  }

  if (terminalReason === "api_error" || terminalReason === "model_error" || apiErrorStatus) {
    const status = apiErrorStatus ? ` (HTTP ${apiErrorStatus})` : "";
    return {
      kind: "api_error",
      reason: r.apiError(status, detail ? `: ${detail}` : ""),
      hint: hints.api_error,
    };
  }

  const cause = terminalReason ? `${subtype} / ${terminalReason}` : subtype;
  return {
    kind: "execution_error",
    reason: r.executionError(cause, detail ? `: ${detail}` : ""),
    hint: hints.execution_error,
  };
}
