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

export const FAILURE_HINTS = {
  timeout: "Si la tarea es grande, divídela o aumenta `agent.timeoutMinutes` en `.github/agent-runner.yml`; luego vuelve a poner `agent:ready`.",
  invalid_output: "Revisa el log de la ejecución y el estado de `sbx` (`gh workflow run agent-diagnose.yml`).",
  no_pr: "Lee el resumen del agente: puede que no haya podido completar la tarea. Ajusta la descripción y vuelve a poner `agent:ready`.",
  draft_pr: "Revisa el PR: corrige la tarea o el código y vuelve a poner `agent:ready`, o termina el PR a mano.",
  wrong_base:
    "El PR apunta a otra rama que la **Rama destino** de la tarea. Cambia su base (`gh pr edit --base`) o vuelve a poner `agent:ready` para que el agente lo corrija.",
  setup_failed:
    "Revisa la salida de `sandbox.setup` en `.github/agent-runner.yml` (dependencias, red, versión). Si el sandbox quedó en mal estado, `agent-runner sandbox reset`; luego vuelve a poner `agent:ready`.",
  busy: "**Nada:** el mantenimiento la reintenta sola. Si pasa seguido, sube `AGENT_MAX_CONCURRENT` en `~/.agent-runner/config.env` de la Mac.",
  main_push: "Revisa los commits listados y revierte los que no correspondan. Después vuelve a poner `agent:ready`.",
  agent_error: "Revisa el log del job; si el error es del sandbox, ejecuta `gh workflow run agent-diagnose.yml`.",
  interrupted: "Revisa el run en Actions. Para reintentar, vuelve a poner `agent:ready` (si la tarea es larga, divídela).",
  docker_login:
    "Ejecuta `sbx login` en la terminal de la Mac del runner. Al recuperar la sesión, el mantenimiento reintenta la tarea solo.",
} as const;

/** `sbx` responde así cuando caducó el login de Docker (Fase 9, D1). */
export function isDockerLoginError(message: string): boolean {
  return /not signed in to docker/i.test(message);
}

/** Fallo de una tarea por la sesión de Docker caducada; `message` es el error crudo de `sbx`. */
export function dockerLoginFailure(message: string): ClassifiedFailure {
  return {
    kind: "docker_login",
    // `sbx` agrega "try: sbx login" en otra línea; el motivo va en una sola.
    reason: `La sesión de Docker de \`sbx\` caducó (${message.replace(/\s+/g, " ").trim()}).`,
    hint: FAILURE_HINTS.docker_login,
  };
}

/** Clasifica una salida de Claude Code que no terminó bien (ver phase_3.md, tarea 1). */
export function classifyClaudeFailure(output: ClaudeOutput): ClassifiedFailure {
  const { result, errors, subtype, terminalReason, apiErrorStatus } = output;
  const detail = errors.length > 0 ? errors.join("; ") : result.trim();

  const limit = /hit your ([^\n]*?limit(?: · resets [^\n]+)?)\s*$/im.exec(result);
  if (apiErrorStatus === 429 || limit) {
    return {
      kind: "usage_limit",
      reason: limit
        ? `Se alcanzó el límite de uso de Claude (${limit[1]?.trim()}).`
        : "Se alcanzó el límite de uso de Claude.",
      hint: "Vuelve a poner `agent:ready` después del reinicio del límite.",
    };
  }

  if (subtype === "error_max_turns" || terminalReason === "max_turns") {
    return {
      kind: "max_turns",
      reason: `El agente alcanzó el límite de turnos (${detail || `${output.usage.numTurns} turnos`}).`,
      hint: "Divide la tarea en partes más pequeñas o aumenta `AGENT_MAX_TURNS`.",
    };
  }

  if (terminalReason === "prompt_too_long") {
    return {
      kind: "prompt_too_long",
      reason: "El contexto superó el máximo del modelo.",
      hint: "Divide la tarea o acota los archivos implicados.",
    };
  }

  if (terminalReason === "api_error" || terminalReason === "model_error" || apiErrorStatus) {
    const status = apiErrorStatus ? ` (HTTP ${apiErrorStatus})` : "";
    return {
      kind: "api_error",
      reason: `Error de la API de Claude${status}${detail ? `: ${detail}` : ""}`,
      hint: "Reintenta más tarde; si persiste, revisa el modelo (`agent.model` en `.github/agent-runner.yml` o la etiqueta `model:*`) y las credenciales de `sbx`.",
    };
  }

  const cause = terminalReason ? `${subtype} / ${terminalReason}` : subtype;
  return {
    kind: "execution_error",
    reason: `Claude terminó con error (${cause})${detail ? `: ${detail}` : ""}`,
    hint: "Revisa el log de la ejecución.",
  };
}
