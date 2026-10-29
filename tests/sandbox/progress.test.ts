import { describe, expect, it } from "vitest";
import { parseProgress } from "../../src/sandbox/progress.js";

const WS = "/Users/edcilo/.agent-runner/edcilo/agent-runner-e2e/repo";

const usage = (input: number, output: number) => ({
  input_tokens: input,
  output_tokens: output,
  cache_read_input_tokens: 0,
  cache_creation_input_tokens: 0,
});

function assistant(id: string, at: string, content: object[], tokens = usage(100, 10), parent: string | null = null) {
  return { type: "assistant", timestamp: at, parent_tool_use_id: parent, message: { id, content, usage: tokens } };
}

function toolResult(id: string, isError: boolean) {
  return { type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: isError }] } };
}

const events = [
  { type: "system", subtype: "init", model: "claude-opus-5-5", cwd: WS },
  assistant("m1", "2026-10-29T12:53:58.378Z", [
    { type: "tool_use", id: "t1", name: "Bash", input: { command: `cat /home/agent/task/TASK.md; cd ${WS} && git fetch` } },
  ]),
  toolResult("t1", false),
  assistant("m2", "2026-10-29T12:54:10.542Z", [{ type: "thinking", thinking: "pienso" }], usage(200, 5)),
  assistant("m2", "2026-10-29T12:54:23.147Z", [
    { type: "tool_use", id: "t2", name: "Edit", input: { file_path: `${WS}/scripts/initials.sh` } },
  ], usage(200, 40)),
  toolResult("t2", true),
  assistant("sub", "2026-10-29T12:54:24.000Z", [{ type: "text", text: "subagente" }], usage(999, 9), "t9"),
  assistant("m3", "2026-10-29T12:54:48.443Z", [{ type: "text", text: "\nAgregué `scripts/initials.sh`.\n- Pasa las pruebas." }], usage(300, 50)),
];

const jsonl = (list: object[]) => list.map((event) => JSON.stringify(event)).join("\n") + "\n";

const result = {
  type: "result",
  subtype: "success",
  is_error: false,
  result: "Listo",
  num_turns: 3,
  duration_ms: 57_298,
  total_cost_usd: 0.3455,
  usage: { input_tokens: 600, output_tokens: 4102, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
  modelUsage: { "claude-opus-5-5": {} },
};

describe("parseProgress", () => {
  it("encabezado de una ejecución en curso: modelo, repo, fechas, turnos y tokens", () => {
    const progress = parseProgress(jsonl(events));

    expect(progress).toMatchObject({
      model: "claude-opus-5-5",
      workspace: WS,
      firstEventAt: "2026-10-29T12:53:58.378Z",
      lastEventAt: "2026-10-29T12:54:48.443Z",
      turns: 3,
      // Último evento de cada mensaje del hilo principal: (100+10) + (200+40) + (300+50).
      tokens: 700,
    });
    expect(progress.result).toBeUndefined();
  });

  it("una línea por mensaje o acción, con hora, rutas relativas y ✗ si la acción falló", () => {
    expect(parseProgress(jsonl(events)).lines).toEqual([
      { at: "2026-10-29T12:53:58.378Z", kind: "tool", text: "Bash cat /home/agent/task/TASK.md; cd . && git fetch" },
      { at: "2026-10-29T12:54:23.147Z", kind: "tool", text: "Edit `scripts/initials.sh`", failed: true },
      { at: "2026-10-29T12:54:48.443Z", kind: "text", text: "Agregué `scripts/initials.sh`." },
    ]);
  });

  it("recorta las líneas largas a una sola línea", () => {
    const long = "x".repeat(300);
    const { lines } = parseProgress(
      jsonl([assistant("m1", "2026-10-29T12:00:00Z", [{ type: "tool_use", id: "t1", name: "Bash", input: { command: `echo\n${long}` } }])]),
    );

    expect(lines[0]?.text).not.toContain("\n");
    expect(lines[0]?.text.length).toBeLessThanOrEqual(160);
    expect(lines[0]?.text.endsWith("…")).toBe(true);
  });

  it("tolera una última línea a medio escribir y líneas que no son JSON", () => {
    const content = `ruido\n${jsonl(events)}{"type":"assistant","timest`;

    expect(parseProgress(content).lines).toHaveLength(3);
  });

  it("al terminar toma turnos, duración, tokens y costo del evento result", () => {
    const progress = parseProgress(jsonl([...events, result]));

    expect(progress.result).toEqual({
      ok: true,
      subtype: "success",
      numTurns: 3,
      durationMs: 57_298,
      costUsd: 0.3455,
      tokens: 4702,
    });
  });

  it("un log vacío no tiene líneas ni turnos", () => {
    expect(parseProgress("")).toEqual({ turns: 0, tokens: 0, lines: [] });
  });
});
