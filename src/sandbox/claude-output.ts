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
    },
  };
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
