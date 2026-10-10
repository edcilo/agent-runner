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
 * Último progreso del agente: el último texto que escribió o, si no hay, la herramienta que
 * estaba usando. Sirve para explicar hasta dónde llegó tras un timeout.
 */
export function extractProgress(stdout: string): string | undefined {
  const last = events(stdout).findLast((event) => event.type === "assistant" && event.message?.content?.length);
  const content = last?.message?.content ?? [];
  const text = content.filter((block) => block.type === "text" && block.text?.trim()).at(-1)?.text;
  if (text) return truncate(text.trim());

  const tool = content.filter((block) => block.type === "tool_use").at(-1);
  if (!tool) return undefined;
  const detail = tool.input?.["description"] ?? tool.input?.["command"];
  return truncate(`Usando ${tool.name ?? "una herramienta"}${typeof detail === "string" ? `: ${detail}` : ""}`);
}

const MAX_PROGRESS_CHARS = 800;

function truncate(text: string): string {
  return text.length <= MAX_PROGRESS_CHARS ? text : `${text.slice(0, MAX_PROGRESS_CHARS)}…`;
}

export function formatUsage(usage: AgentUsage): string {
  const total = usage.inputTokens + usage.outputTokens + usage.cacheReadTokens + usage.cacheCreationTokens;
  return [
    usage.models.length > 0 ? usage.models.join(", ") : "modelo desconocido",
    `${usage.numTurns} ${usage.numTurns === 1 ? "turno" : "turnos"}`,
    formatDuration(usage.durationMs),
    `${formatTokens(total)} tokens (salida ${formatTokens(usage.outputTokens)})`,
    `≈ $${usage.costUsd.toFixed(2)} USD a precio de lista`,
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

function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes > 0 ? `${minutes} min ${seconds % 60} s` : `${seconds} s`;
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)} k`;
  return String(n);
}
