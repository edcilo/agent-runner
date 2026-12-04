import { repoMessages } from "../orchestrator/messages.js";
/** Consumo de una ejecución de Claude Code (D9: medir para decidir entre Max y API). */
export interface AgentUsage {
  models: string[];
  numTurns: number;
  durationMs: number;
  /** Costo equivalente a precio de lista; con suscripción no se cobra aparte. */
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  /** Utilización de la suscripción (último `rate_limit_event` de stream-json). */
  rateLimit?: RateLimit;
}

export interface RateLimit {
  fiveHourUtilization?: number;
  sevenDayUtilization?: number;
  /** Reinicio del límite activo (epoch en segundos). */
  resetsAt?: number;
}

export interface ClaudeOutput {
  ok: boolean;
  subtype: string;
  /** Texto final del agente (su resumen); vacío en algunos errores. */
  result: string;
  /** Mensajes de error (p. ej. en `error_max_turns`). */
  errors: string[];
  terminalReason?: string;
  apiErrorStatus?: number;
  usage: AgentUsage;
}

interface RawResult {
  type?: string;
  subtype?: string;
  is_error?: boolean;
  result?: string;
  errors?: string[];
  terminal_reason?: string;
  api_error_status?: number | null;
  num_turns?: number;
  duration_ms?: number;
  total_cost_usd?: number;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
  };
  modelUsage?: Record<string, unknown>;
}

/** Interpreta la salida de `claude -p --output-format json`; undefined si no hay un resultado válido. */
export function parseClaudeOutput(stdout: string): ClaudeOutput | undefined {
  const raw = lastJsonLine(stdout);
  if (!raw || raw.type !== "result") return undefined;

  const subtype = raw.subtype ?? "unknown";
  const rateLimit = parseRateLimit(stdout);
  return {
    ok: subtype === "success" && raw.is_error !== true,
    subtype,
    result: raw.result ?? "",
    errors: raw.errors ?? [],
    ...(raw.terminal_reason ? { terminalReason: raw.terminal_reason } : {}),
    ...(raw.api_error_status ? { apiErrorStatus: raw.api_error_status } : {}),
    usage: {
      models: Object.keys(raw.modelUsage ?? {}),
      numTurns: raw.num_turns ?? 0,
      durationMs: raw.duration_ms ?? 0,
      costUsd: raw.total_cost_usd ?? 0,
      inputTokens: raw.usage?.input_tokens ?? 0,
      outputTokens: raw.usage?.output_tokens ?? 0,
      cacheReadTokens: raw.usage?.cache_read_input_tokens ?? 0,
      cacheCreationTokens: raw.usage?.cache_creation_input_tokens ?? 0,
      ...(rateLimit ? { rateLimit } : {}),
    },
  };
}

interface StreamEvent {
  type?: string;
  message?: { content?: { type?: string; text?: string; name?: string; input?: Record<string, unknown> }[] };
  rate_limit_info?: {
    resetsAt?: number;
    unifiedWindows?: { five_hour?: { utilization?: number }; seven_day?: { utilization?: number } };
  };
}

/** Eventos JSON de la salida (una línea por evento en stream-json); ignora líneas no JSON. */
function events(stdout: string): StreamEvent[] {
  return stdout.split("\n").flatMap((line) => {
    try {
      const value: unknown = JSON.parse(line);
      return value && typeof value === "object" ? [value as StreamEvent] : [];
    } catch {
      return [];
    }
  });
}

/** Utilización de la suscripción según el último `rate_limit_event`. */
export function parseRateLimit(stdout: string): RateLimit | undefined {
  const info = events(stdout).findLast((event) => event.type === "rate_limit_event")?.rate_limit_info;
  if (!info) return undefined;
  const windows = info.unifiedWindows;
  return {
    ...(windows?.five_hour?.utilization !== undefined ? { fiveHourUtilization: windows.five_hour.utilization } : {}),
    ...(windows?.seven_day?.utilization !== undefined ? { sevenDayUtilization: windows.seven_day.utilization } : {}),
    ...(info.resetsAt !== undefined ? { resetsAt: info.resetsAt } : {}),
  };
}

/**
 * Último progreso del agente: el último texto que escribió y, si después siguió trabajando, su
 * última acción (herramienta y archivo o descripción). Sirve para explicar hasta dónde llegó tras
 * un timeout. `workspace` permite mostrar las rutas relativas al repositorio.
 */
export function extractProgress(stdout: string, workspace?: string): string | undefined {
  const blocks = events(stdout)
    .filter((event) => event.type === "assistant")
    .flatMap((event) => event.message?.content ?? []);
  const textIndex = blocks.findLastIndex((block) => block.type === "text" && block.text?.trim());
  const toolIndex = blocks.findLastIndex((block) => block.type === "tool_use");

  const text = textIndex >= 0 ? truncate(blocks[textIndex]!.text!.trim()) : undefined;
  const action = toolIndex > textIndex ? describeTool(blocks[toolIndex]!, workspace) : undefined;
  const m = repoMessages().usage;
  if (text && action) return `${text}\n\n${m.lastAction(action)}`;
  if (text) return text;
  return action ? m.using(action.replace(/ /, ": ")) : undefined;
}

/** "Edit `playground/roman.sh`" o "Bash Lista archivos". */
export function describeTool(
  block: { name?: string; input?: Record<string, unknown> },
  workspace: string | undefined,
): string {
  const name = block.name ?? repoMessages().usage.aTool;
  const input = block.input ?? {};
  const path = input["file_path"] ?? input["path"];
  if (typeof path === "string") {
    const relative = workspace && path.startsWith(`${workspace}/`) ? path.slice(workspace.length + 1) : path;
    return truncate(`${name} \`${relative}\``);
  }
  const detail = input["description"] ?? input["command"];
  if (typeof detail !== "string") return name;
  const short = workspace ? detail.replaceAll(`${workspace}/`, "").replaceAll(workspace, ".") : detail;
  return truncate(`${name} ${short}`);
}

const MAX_PROGRESS_CHARS = 800;

function truncate(text: string): string {
  return text.length <= MAX_PROGRESS_CHARS ? text : `${text.slice(0, MAX_PROGRESS_CHARS)}…`;
}

export function formatUsage(usage: AgentUsage): string {
  const total = usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheCreationTokens;
  const m = repoMessages();
  return [
    usage.models.length > 0 ? usage.models.join(", ") : m.usage.unknownModel,
    m.reasons.turns(usage.numTurns),
    formatDuration(usage.durationMs),
    m.usage.tokens(formatTokens(total), formatTokens(usage.outputTokens)),
    m.usage.cost(usage.costUsd.toFixed(2)),
  ].join(" · ");
}

function lastJsonLine(stdout: string): RawResult | undefined {
  const lines = stdout.trim().split("\n").reverse();
  for (const line of lines) {
    try {
      const value: unknown = JSON.parse(line);
      if (value && typeof value === "object") return value as RawResult;
    } catch {
      // línea que no es JSON: se ignora
    }
  }
  return undefined;
}

export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  return minutes > 0 ? `${minutes} min ${seconds % 60} s` : `${seconds} s`;
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)} k`;
  return String(n);
}
