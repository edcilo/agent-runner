import { describeTool, parseClaudeOutput } from "./claude-output.js";

/** Un mensaje del agente o una acción (herramienta), en el orden del log de eventos. */
export interface ProgressLine {
  /** Hora del evento (ISO). */
  at?: string;
  kind: "text" | "tool";
  /** Una sola línea: el comienzo del mensaje o la herramienta con su archivo o comando. */
  text: string;
  /** La herramienta devolvió un error. */
  failed?: boolean;
}

export interface ProgressResult {
  ok: boolean;
  subtype: string;
  numTurns: number;
  durationMs: number;
  costUsd: number;
  tokens: number;
}

/** Lo que se sabe de una ejecución a partir de su `events.jsonl` (Fase 10). */
export interface Progress {
  model?: string;
  /** Repositorio montado en el sandbox; las rutas de las líneas son relativas a él. */
  workspace?: string;
  firstEventAt?: string;
  lastEventAt?: string;
  /** Respuestas del modelo en el hilo principal (sin subagentes). */
  turns: number;
  /**
   * Tokens hasta ahora: entrada exacta y salida aproximada (los eventos solo traen un conteo
   * parcial de la salida). Al terminar, `result.tokens` es el total exacto.
   */
  tokens: number;
  lines: ProgressLine[];
  /** Solo cuando Claude Code terminó (evento `result`). */
  result?: ProgressResult;
}

interface Block {
  type?: string;
  id?: string;
  text?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  is_error?: boolean;
}

interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

interface Event {
  type?: string;
  subtype?: string;
  model?: string;
  cwd?: string;
  timestamp?: string;
  parent_tool_use_id?: string | null;
  message?: { id?: string; content?: Block[]; usage?: Usage };
}

const MAX_LINE_CHARS = 160;

/**
 * Interpreta el log de eventos de una ejecución (stream-json, un evento por línea). Ignora lo que
 * no es JSON, incluida una última línea a medio escribir mientras el agente trabaja.
 */
export function parseProgress(content: string): Progress {
  const events = parseEvents(content);
  const init = events.find((event) => event.type === "system" && event.subtype === "init");
  const workspace = init?.cwd;
  // Los subagentes tienen su propio hilo: no cuentan como turnos ni como líneas.
  const main = events.filter((event) => event.type === "assistant" && !event.parent_tool_use_id);

  const failed = new Set(
    events
      .filter((event) => event.type === "user")
      .flatMap((event) => event.message?.content ?? [])
      .filter((block) => block.type === "tool_result" && block.is_error === true)
      .map((block) => block.tool_use_id),
  );

  const lines = main.flatMap((event) =>
    (event.message?.content ?? []).flatMap((block): ProgressLine[] => {
      const at = event.timestamp ? { at: event.timestamp } : {};
      if (block.type === "text") {
        const text = block.text?.split("\n").find((line) => line.trim())?.trim();
        return text ? [{ ...at, kind: "text", text: oneLine(text) }] : [];
      }
      if (block.type === "tool_use") {
        const text = oneLine(describeTool(block, workspace));
        return [{ ...at, kind: "tool", text, ...(block.id && failed.has(block.id) ? { failed: true } : {}) }];
      }
      return [];
    }),
  );

  // El uso de cada mensaje es el de su último evento (un mensaje puede llegar en varios).
  const usageByMessage = new Map<string, Usage>();
  for (const event of main) usageByMessage.set(event.message?.id ?? "", event.message?.usage ?? {});
  usageByMessage.delete("");

  const timestamps = main.flatMap((event) => (event.timestamp ? [event.timestamp] : []));
  const [firstEventAt] = timestamps;
  const lastEventAt = timestamps.at(-1);
  const output = events.some((event) => event.type === "result") ? parseClaudeOutput(content) : undefined;

  return {
    ...(init?.model ? { model: init.model } : {}),
    ...(workspace ? { workspace } : {}),
    ...(firstEventAt && lastEventAt ? { firstEventAt, lastEventAt } : {}),
    turns: usageByMessage.size,
    tokens: [...usageByMessage.values()].reduce((sum, usage) => sum + totalTokens(usage), 0),
    lines,
    ...(output
      ? {
          result: {
            ok: output.ok,
            subtype: output.subtype,
            numTurns: output.usage.numTurns,
            durationMs: output.usage.durationMs,
            costUsd: output.usage.costUsd,
            tokens:
              output.usage.inputTokens +
              output.usage.outputTokens +
              output.usage.cacheReadTokens +
              output.usage.cacheCreationTokens,
          },
        }
      : {}),
  };
}

function parseEvents(content: string): Event[] {
  return content.split("\n").flatMap((line) => {
    try {
      const value: unknown = JSON.parse(line);
      return value && typeof value === "object" ? [value as Event] : [];
    } catch {
      return [];
    }
  });
}

function totalTokens(usage: Usage): number {
  return (
    (usage.input_tokens ?? 0) +
    (usage.output_tokens ?? 0) +
    (usage.cache_read_input_tokens ?? 0) +
    (usage.cache_creation_input_tokens ?? 0)
  );
}

function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= MAX_LINE_CHARS ? flat : `${flat.slice(0, MAX_LINE_CHARS - 1)}…`;
}
