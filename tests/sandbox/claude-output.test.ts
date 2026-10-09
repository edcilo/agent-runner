import { describe, expect, it } from "vitest";
import { formatUsage, parseClaudeOutput } from "../../src/sandbox/claude-output.js";

const success = {
  type: "result",
  subtype: "success",
  is_error: false,
  result: "Agregué /health.\nPR: https://github.com/x/y/pull/9",
  num_turns: 14,
  duration_ms: 125_400,
  total_cost_usd: 1.8734,
  usage: {
    input_tokens: 120,
    output_tokens: 9_800,
    cache_read_input_tokens: 1_450_000,
    cache_creation_input_tokens: 85_000,
  },
  modelUsage: { "claude-opus-5-5": { costUSD: 1.8734 } },
};

describe("parseClaudeOutput", () => {
  it("interpreta una ejecución exitosa con su consumo", () => {
    expect(parseClaudeOutput(JSON.stringify(success))).toEqual({
      ok: true,
      subtype: "success",
      result: success.result,
      errors: [],
      usage: {
        models: ["claude-opus-5-5"],
        numTurns: 14,
        durationMs: 125_400,
        costUsd: 1.8734,
        inputTokens: 120,
        outputTokens: 9_800,
        cacheReadTokens: 1_450_000,
        cacheCreationTokens: 85_000,
      },
    });
  });

  it("marca como no exitosa una salida con is_error", () => {
    const parsed = parseClaudeOutput(JSON.stringify({ ...success, is_error: true }));

    expect(parsed).toMatchObject({ ok: false, subtype: "success" });
  });

  it.each(["error_max_turns", "error_during_execution"])("marca como no exitoso el subtype %s", (subtype) => {
    expect(parseClaudeOutput(JSON.stringify({ ...success, subtype }))).toMatchObject({ ok: false, subtype });
  });

  it("lee terminal_reason, api_error_status y errors", () => {
    const parsed = parseClaudeOutput(
      JSON.stringify({
        ...success,
        is_error: true,
        terminal_reason: "api_error",
        api_error_status: 404,
        errors: ["x"],
      }),
    );

    expect(parsed).toMatchObject({ ok: false, terminalReason: "api_error", apiErrorStatus: 404, errors: ["x"] });
  });

  it("tolera campos de consumo ausentes", () => {
    const parsed = parseClaudeOutput(JSON.stringify({ type: "result", subtype: "success", is_error: false }));

    expect(parsed).toMatchObject({
      ok: true,
      result: "",
      usage: { models: [], numTurns: 0, costUsd: 0, inputTokens: 0 },
    });
  });

  it("usa la última línea JSON si hay texto previo en stdout", () => {
    const stdout = `aviso del CLI\n${JSON.stringify(success)}\n`;

    expect(parseClaudeOutput(stdout)).toMatchObject({ ok: true, subtype: "success" });
  });

  it.each(["", "no es json", '{"type":"assistant"}'])("devuelve undefined si no hay un resultado válido: %j", (stdout) => {
    expect(parseClaudeOutput(stdout)).toBeUndefined();
  });
});

describe("formatUsage", () => {
  it("resume modelo, turnos, duración, tokens y costo equivalente", () => {
    const parsed = parseClaudeOutput(JSON.stringify(success));

    expect(formatUsage(parsed!.usage)).toBe(
      "claude-opus-5-5 · 14 turnos · 2 min 5 s · 1.54 M tokens (salida 9.8 k) · ≈ $1.87 USD a precio de lista",
    );
  });

  it("formatea duraciones y tokens pequeños", () => {
    expect(
      formatUsage({
        models: [],
        numTurns: 1,
        durationMs: 4_200,
        costUsd: 0.07,
        inputTokens: 2,
        outputTokens: 4,
        cacheReadTokens: 18_000,
        cacheCreationTokens: 21_000,
      }),
    ).toBe("modelo desconocido · 1 turno · 4 s · 39.0 k tokens (salida 4) · ≈ $0.07 USD a precio de lista");
  });
});
