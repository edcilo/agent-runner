import { describe, expect, it } from "vitest";
import { formatDuration, formatUsage, parseClaudeOutput } from "../../src/sandbox/claude-output.js";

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

import { readFileSync } from "node:fs";
import { extractProgress, parseRateLimit } from "../../src/sandbox/claude-output.js";

const stream = readFileSync(new URL("../fixtures/claude-stream.jsonl", import.meta.url), "utf8");

describe("stream-json", () => {
  it("parseClaudeOutput toma el result de la última línea del stream", () => {
    expect(parseClaudeOutput(stream)).toMatchObject({ ok: true, subtype: "success", usage: { numTurns: 2 } });
  });

  it("el consumo incluye la utilización de Max del rate_limit_event", () => {
    expect(parseClaudeOutput(stream)?.usage.rateLimit).toEqual({
      fiveHourUtilization: 0.06,
      sevenDayUtilization: 0.07,
      resetsAt: 1791654600,
    });
  });

  it("extractProgress devuelve el último texto del agente", () => {
    expect(extractProgress(stream)).toMatch(/^\*\*4\*\*: según `ls`/);
  });

  it("sin texto, usa la descripción de la última herramienta", () => {
    const partial = stream.split("\n").slice(0, 5).join("\n"); // hasta el tool_result

    expect(extractProgress(partial)).toBe("Usando Bash: List .sh files in playground");
  });

  it("sin eventos útiles devuelve undefined", () => {
    expect(extractProgress("")).toBeUndefined();
    expect(extractProgress('{"type":"system","subtype":"init"}')).toBeUndefined();
  });

  it("parseRateLimit usa el último rate_limit_event y tolera su ausencia", () => {
    expect(parseRateLimit(stream)?.resetsAt).toBe(1791654600);
    expect(parseRateLimit('{"type":"result"}')).toBeUndefined();
  });
});

describe("extractProgress: longitud", () => {
  it("recorta un progreso muy largo a 800 caracteres con …", () => {
    const long = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "x".repeat(2000) }] } });

    const progress = extractProgress(long);

    expect(progress?.length).toBe(801);
    expect(progress?.endsWith("…")).toBe(true);
  });
});

describe("extractProgress: texto y última acción", () => {
  const ws = "/Users/me/.agent-runner/repos/demo";
  const text = (t: string) => JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: t }] } });
  const tool = (name: string, input: object) =>
    JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } });
  const result = JSON.stringify({ type: "user", message: { content: [{ type: "tool_result" }] } });

  it("combina el último texto con la última acción posterior, con la ruta relativa al workspace", () => {
    const events = [
      text("Reviso el repositorio."),
      tool("Bash", { command: "ls" }),
      result,
      text("Creé la rama; ahora escribo las cinco utilidades."),
      tool("Write", { file_path: `${ws}/playground/roman.sh`, content: "#!/bin/sh" }),
      result,
      tool("Edit", { file_path: `${ws}/playground/roman.sh`, old_string: "a", new_string: "b" }),
    ].join("\n");

    expect(extractProgress(events, ws)).toBe(
      "Creé la rama; ahora escribo las cinco utilidades.\n\nÚltima acción: Edit `playground/roman.sh`",
    );
  });

  it("si el texto es lo último, no agrega acción", () => {
    expect(extractProgress([tool("Bash", { command: "ls" }), text("Listo.")].join("\n"), ws)).toBe("Listo.");
  });

  it("sin workspace muestra la ruta completa", () => {
    expect(extractProgress(tool("Read", { file_path: "/tmp/a.txt" }))).toBe("Usando Read: `/tmp/a.txt`");
  });

  it("prefiere la descripción al comando en Bash", () => {
    expect(extractProgress(tool("Bash", { command: "ls -la", description: "Lista archivos" }))).toBe(
      "Usando Bash: Lista archivos",
    );
  });

  it("también acorta las rutas del workspace dentro de los comandos", () => {
    expect(extractProgress(tool("Bash", { command: `cd ${ws}/playground && cat ${ws}/a.sh; ls ${ws}` }), ws)).toBe(
      "Usando Bash: cd playground && cat a.sh; ls .",
    );
  });
});

describe("formatDuration", () => {
  it("segundos, minutos y, desde una hora, horas y minutos", () => {
    expect(formatDuration(42_400)).toBe("42 s");
    expect(formatDuration(3_599_000)).toBe("59 min 59 s");
    expect(formatDuration(29_074_000)).toBe("8 h 4 min");
  });
});
