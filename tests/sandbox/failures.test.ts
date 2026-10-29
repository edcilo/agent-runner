import { describe, expect, it } from "vitest";
import type { ClaudeOutput } from "../../src/sandbox/claude-output.js";
import { classifyClaudeFailure, dockerLoginFailure, isDockerLoginError } from "../../src/sandbox/failures.js";

const usage = {
  models: ["claude-opus-5-5"],
  numTurns: 3,
  durationMs: 1000,
  costUsd: 0.1,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
};

function output(partial: Partial<ClaudeOutput>): ClaudeOutput {
  return { ok: false, subtype: "success", result: "", errors: [], usage, ...partial };
}

describe("classifyClaudeFailure", () => {
  it("límite de uso por HTTP 429, con la hora de reinicio", () => {
    const failure = classifyClaudeFailure(
      output({ apiErrorStatus: 429, terminalReason: "api_error", result: "You've hit your session limit · resets 3:45pm" }),
    );

    expect(failure).toEqual({
      kind: "usage_limit",
      reason: "Se alcanzó el límite de uso de Claude (session limit · resets 3:45pm).",
      hint: "Vuelve a poner `agent:ready` después del reinicio del límite.",
    });
  });

  it("límite de uso reconocido por el texto aunque no haya HTTP", () => {
    const failure = classifyClaudeFailure(output({ result: "You've hit your weekly limit · resets Mon 12:00am" }));

    expect(failure.kind).toBe("usage_limit");
    expect(failure.reason).toContain("weekly limit · resets Mon 12:00am");
  });

  it("límite de uso sin texto reconocible", () => {
    expect(classifyClaudeFailure(output({ apiErrorStatus: 429, result: "Rate limited" })).reason).toBe(
      "Se alcanzó el límite de uso de Claude.",
    );
  });

  it("límite de turnos, usando errors[] cuando result viene vacío", () => {
    const failure = classifyClaudeFailure(
      output({ subtype: "error_max_turns", terminalReason: "max_turns", errors: ["Reached maximum number of turns (1)"] }),
    );

    expect(failure).toEqual({
      kind: "max_turns",
      reason: "El agente alcanzó el límite de turnos (Reached maximum number of turns (1)).",
      hint: "Divide la tarea en partes más pequeñas o aumenta `AGENT_MAX_TURNS`.",
    });
  });

  it("contexto demasiado largo", () => {
    expect(classifyClaudeFailure(output({ terminalReason: "prompt_too_long" }))).toMatchObject({
      kind: "prompt_too_long",
      hint: expect.stringContaining("Divide la tarea"),
    });
  });

  it("error de API con su código HTTP y mensaje", () => {
    const failure = classifyClaudeFailure(
      output({ apiErrorStatus: 404, terminalReason: "api_error", result: "There's an issue with the selected model (x)." }),
    );

    expect(failure).toEqual({
      kind: "api_error",
      reason: "Error de la API de Claude (HTTP 404): There's an issue with the selected model (x).",
      hint: "Reintenta más tarde; si persiste, revisa el modelo (`agent.model` en `.github/agent-runner.yml` o la etiqueta `model:*`) y las credenciales de `sbx`.",
    });
  });

  it("error de ejecución genérico con subtype, terminal_reason y detalle", () => {
    const failure = classifyClaudeFailure(
      output({ subtype: "error_during_execution", terminalReason: "aborted_tools", errors: ["tool crashed", "again"] }),
    );

    expect(failure).toEqual({
      kind: "execution_error",
      reason: "Claude terminó con error (error_during_execution / aborted_tools): tool crashed; again",
      hint: "Revisa el log de la ejecución.",
    });
  });
});

describe("sesión de Docker caducada en sbx (Fase 9)", () => {
  const raw = '"sbx secret ls" terminó con código 1: error: not signed in to Docker';

  it("reconoce el error de sbx sin importar mayúsculas ni el comando", () => {
    expect(isDockerLoginError(raw)).toBe(true);
    expect(isDockerLoginError('"sbx ls" terminó con código 1: Error: Not signed in to docker')).toBe(true);
    expect(isDockerLoginError('"sbx ls" terminó con código 1: daemon not running')).toBe(false);
  });

  it("el fallo docker_login dice qué hacer: sbx login en la Mac", () => {
    const failure = dockerLoginFailure(raw);

    expect(failure.kind).toBe("docker_login");
    expect(failure.reason).toContain("La sesión de Docker de `sbx` caducó");
    expect(failure.reason).toContain(raw);
    expect(failure.hint).toContain("`sbx login`");
    expect(failure.hint).toContain("Mac");
  });

  it("el motivo queda en una línea aunque sbx agregue una sugerencia en otra", () => {
    const failure = dockerLoginFailure('"sbx ls" terminó con código 1: error: not signed in to Docker\n  try: sbx login');

    expect(failure.reason).toBe(
      'La sesión de Docker de `sbx` caducó ("sbx ls" terminó con código 1: error: not signed in to Docker try: sbx login).',
    );
  });
});
