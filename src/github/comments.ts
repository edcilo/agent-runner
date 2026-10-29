import type { Octokit } from "octokit";
import { formatUsage, type AgentUsage } from "../sandbox/claude-output.js";
import type { RepoRef } from "./issues.js";
import { metaComment, type CommentMeta } from "./meta.js";
import { AGENT_COMMENT_MARKER } from "./task.js";

/** Dónde corre la ejecución; vacío fuera de GitHub Actions. */
export interface RunContext {
  url?: string;
  runner?: string;
}

export interface CommentGateway {
  createComment(number: number, body: string): Promise<void>;
}

export function createCommentGateway(octokit: Octokit, { owner, repo }: RepoRef): CommentGateway {
  return {
    async createComment(number, body) {
      await octokit.rest.issues.createComment({ owner, repo, issue_number: number, body });
    },
  };
}

export function runContextFromEnv(env: Record<string, string | undefined> = process.env): RunContext {
  const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, RUNNER_NAME } = env;
  const context: RunContext = {};
  if (GITHUB_SERVER_URL && GITHUB_REPOSITORY && GITHUB_RUN_ID) {
    context.url = `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`;
  }
  if (RUNNER_NAME) context.runner = RUNNER_NAME;
  return context;
}

/** Máximo de caracteres del log incluidos en un comentario (GitHub admite ~65 000 por comentario). */
const MAX_LOG_CHARS = 3000;

export const commentTemplates = {
  taken(run: RunContext): string {
    return compose(run, "🤖 **Tarea tomada por el agente.** La tarjeta pasa a *In progress*.");
  },

  succeeded(
    run: RunContext,
    { prUrl, draft, summary, usage }: { prUrl?: string; draft?: boolean; summary?: string; usage?: AgentUsage },
  ): string {
    const parts = [
      "✅ **Tarea completada.** La tarjeta pasa a *In review*.",
      prUrl ? `Pull request: ${prUrl}` : "Ejecución sin PR (agente simulado).",
    ];
    if (draft) parts.push("⚠️ El PR quedó en **borrador**: el agente reportó que la verificación no pasó.");
    if (summary) parts.push(`**Resumen del agente**\n\n${quote(summary)}`);
    if (usage) parts.push(usageLine(usage));
    return compose(run, parts.join("\n\n"));
  },

  failed(
    run: RunContext,
    {
      reason,
      hint,
      prUrl,
      branchUrl,
      progress,
      log,
      usage,
      meta,
    }: {
      reason: string;
      meta?: CommentMeta;
      hint?: string;
      prUrl?: string;
      branchUrl?: string;
      progress?: string;
      log?: string;
      usage?: AgentUsage;
    },
  ): string {
    let body = `❌ **La ejecución falló.** La tarjeta pasa a *Blocked*.\n\n**Motivo:** ${reason}`;
    if (hint) body += `\n\n**Qué hacer:** ${hint}`;
    if (prUrl) body += `\n\nPull request: ${prUrl}`;
    if (branchUrl) body += `\n\n**Rama:** ${branchUrl}`;
    if (progress) body += `\n\n**Último progreso del agente**\n\n${quote(progress)}`;
    if (log) body += `\n\n<details><summary>Log</summary>\n\n${codeBlock(tail(log))}\n\n</details>`;
    if (usage) body += `\n\n${usageLine(usage)}`;
    return compose(run, body, meta);
  },

  usageLimitRetry(run: RunContext, attempt: number, max: number): string {
    return compose(
      run,
      `🔁 **Reintento automático tras el límite de uso de Claude** (intento ${attempt} de ${max}). ` +
        "La tarjeta pasa a *Ready for agent*.",
      { kind: "usage_limit_retry", attempt },
    );
  },

  usageLimitExhausted(run: RunContext, max: number): string {
    return compose(
      run,
      `⚠️ Se alcanzaron los ${max} reintentos automáticos tras el límite de uso de Claude. ` +
        "Vuelve a poner `agent:ready` cuando quieras reintentar.",
      { kind: "usage_limit_exhausted" },
    );
  },

  busyRetry(run: RunContext, attempt: number, max: number): string {
    return compose(
      run,
      `🔁 **Reintento automático:** la ejecución anterior no consiguió un lugar libre en la Mac (intento ${attempt} de ${max}). ` +
        "La tarjeta pasa a *Ready for agent*.",
      { kind: "busy_retry", attempt },
    );
  },

  busyExhausted(run: RunContext, max: number): string {
    return compose(
      run,
      `⚠️ Se alcanzaron los ${max} reintentos automáticos por falta de un lugar libre en la Mac. ` +
        "Vuelve a poner `agent:ready` cuando quieras reintentar.",
      { kind: "busy_exhausted" },
    );
  },

  dockerLoginRetry(run: RunContext, attempt: number, max: number): string {
    return compose(
      run,
      `🔁 **Reintento automático:** la sesión de Docker de \`sbx\` vuelve a estar activa (intento ${attempt} de ${max}). ` +
        "La tarjeta pasa a *Ready for agent*.",
      { kind: "docker_login_retry", attempt },
    );
  },

  dockerLoginExhausted(run: RunContext, max: number): string {
    return compose(
      run,
      `⚠️ Se alcanzaron los ${max} reintentos automáticos tras la sesión de Docker caducada. ` +
        "Vuelve a poner `agent:ready` cuando quieras reintentar.",
      { kind: "docker_login_exhausted" },
    );
  },

  /** `changes` describe qué cambió (p. ej. "título · Contexto · 1 comentario nuevo o editado"). */
  requeued(run: RunContext, changes: string): string {
    return compose(
      run,
      `🔁 **La tarea cambió durante la ejecución** (${changes}). Se vuelve a encolar para procesar los cambios ` +
        "sobre la misma rama y el mismo PR.",
    );
  },

  expiredRequeued(run: RunContext, hours: number): string {
    return compose(
      run,
      `🔁 **Reintento automático:** la ejecución anterior expiró en la cola de GitHub (más de ${hours} h sin ` +
        "procesarse, por ejemplo con la Mac apagada). Se vuelve a encolar.",
    );
  },

  changesPending(run: RunContext, changes: string): string {
    return compose(
      run,
      `📝 La tarea cambió durante la ejecución (${changes}), pero **no se reencola** por el tipo de fallo. ` +
        "Los cambios se procesarán cuando vuelvas a poner `agent:ready`.",
    );
  },

  invalidTask(run: RunContext, missing: string[]): string {
    const list = missing.map((heading) => `- ${heading}`).join("\n");
    return compose(
      run,
      `⚠️ **La tarea no se puede ejecutar:** faltan secciones obligatorias o están vacías:\n\n${list}\n\n` +
        "Completa la descripción y vuelve a poner la etiqueta `agent:ready`.",
    );
  },

  waitingForSlot(run: RunContext, maxConcurrent: number, waitMinutes: number): string {
    return compose(
      run,
      `⏳ En espera de un lugar libre (${maxConcurrent} agentes ocupados en la Mac). ` +
        `La tarea empieza en cuanto se libere uno; si en ${waitMinutes} min no hay lugar, el mantenimiento la reintenta.`,
    );
  },

  /** En el PR: la revisión pasa al issue de la tarea (Fase 7, D2). */
  reviewAccepted(run: RunContext, issueNumber: number, state: "ready" | "changed"): string {
    const when =
      state === "ready"
        ? "El agente la atenderá en la próxima ejecución"
        : "El agente está trabajando en la tarea; la atenderá en cuanto termine";
    return compose(
      run,
      `🔁 **Revisión recibida.** ${when}, sobre esta misma rama y este PR (tarea #${issueNumber}). ` +
        "Para pedir otra pasada después, vuelve a poner la etiqueta `agent:ready` en el PR.",
    );
  },

  /** En el issue: el agente vuelve a ejecutarse para atender la revisión del PR. */
  reviewRequested(run: RunContext, prUrl: string, state: "ready" | "changed"): string {
    return compose(
      run,
      state === "ready"
        ? `🔁 **Revisión del PR** (${prUrl}): el agente vuelve a ejecutarse para atenderla. La tarjeta pasa a *Ready for agent*.`
        : `📝 **Revisión del PR** (${prUrl}) durante la ejecución: se vuelve a encolar al terminar la ejecución actual.`,
    );
  },

  /** En el PR, al terminar una ejecución que recibió su revisión. */
  reviewAddressed(
    run: RunContext,
    {
      issueNumber,
      draft,
      summary,
      reviewedAt,
    }: { issueNumber: number; draft?: boolean; summary?: string; reviewedAt?: string },
  ): string {
    const parts = [
      `✅ **Revisión atendida** (tarea #${issueNumber}). La descripción del PR explica qué se atendió en esta pasada.`,
    ];
    if (draft) parts.push("⚠️ El PR quedó en **borrador**: el agente reportó que la verificación no pasó.");
    if (summary) parts.push(`**Resumen del agente**\n\n${quote(summary)}`);
    parts.push("Para otra pasada, deja tus comentarios y vuelve a poner la etiqueta `agent:ready` en el PR.");
    // La marca dice hasta qué actividad atendió esta pasada: `review` no relanza sin nada posterior (Fase 8).
    return compose(run, parts.join("\n\n"), reviewedAt ? { kind: "review_addressed", reviewedAt } : undefined);
  },

  /** En el PR, si falló la ejecución que debía atender su revisión; el detalle queda en el issue. */
  reviewFailed(run: RunContext, issueNumber: number, reason: string): string {
    return compose(
      run,
      `❌ **No se pudo atender la revisión.** ${reason}\n\nEl detalle y qué hacer están en la tarea #${issueNumber}.`,
    );
  },

  /** En el PR: la tarea está cerrada, así que no se ejecuta el agente. */
  /** En el PR: la etiqueta llegó sin nada nuevo desde la última pasada que atendió la revisión (Fase 8). */
  reviewUpToDate(run: RunContext, issueNumber: number, reviewedAt: string): string {
    return compose(
      run,
      `ℹ️ **Sin comentarios nuevos:** el agente ya atendió la revisión de este PR (tarea #${issueNumber}; ` +
        `última actividad atendida: \`${reviewedAt}\`), así que no se lanza otra pasada.\n\n` +
        "Para pedir otra, deja un comentario nuevo (o edita uno) y vuelve a poner la etiqueta `agent:ready` en el PR. " +
        "Para repetir la tarea sin cambiar la revisión, pon `agent:ready` en el issue.",
    );
  },

  reviewIssueClosed(run: RunContext, issueNumber: number): string {
    return compose(
      run,
      `⚠️ **No se ejecuta el agente:** la tarea #${issueNumber} está cerrada. ` +
        "Reábrela y vuelve a poner la etiqueta `agent:ready` en el PR.",
    );
  },

  merged(run: RunContext, { base, prUrl }: { base: string; prUrl: string }): string {
    return compose(run, `✅ **Mergeado en \`${base}\`** (${prUrl}). Se cierra la tarea.`);
  },

  invalidBranch(run: RunContext, branch: string, problem: TargetBranchProblem): string {
    const what = problem === "not-found" ? "no existe en el repositorio" : "no es un nombre de rama válido";
    return compose(
      run,
      `⚠️ **La tarea no se puede ejecutar:** la **Rama destino** \`${branch}\` ${what}.\n\n` +
        "Corrige el campo (o déjalo vacío para usar la rama configurada) y vuelve a poner la etiqueta `agent:ready`.",
    );
  },

  publicRepo(run: RunContext): string {
    return compose(
      run,
      "⛔ **La tarea no se puede ejecutar:** el repositorio es público y el agente solo trabaja en repositorios " +
        "privados (corre en un runner self-hosted).\n\n" +
        "Haz privado el repositorio y vuelve a poner la etiqueta `agent:ready`.",
    );
  },
};

/** Por qué no se puede usar la rama destino de una tarea. */
export type TargetBranchProblem = "not-found" | "invalid-name";

function compose(run: RunContext, body: string, meta?: CommentMeta): string {
  const header = meta ? `${AGENT_COMMENT_MARKER}\n${metaComment(meta)}` : AGENT_COMMENT_MARKER;
  return `${header}\n${body}\n\n<sub>${footer(run)}</sub>`;
}

function footer({ url, runner }: RunContext): string {
  const where = runner ? ` en \`${runner}\`` : "";
  return url ? `agent-runner · [run](${url})${where}` : `agent-runner · ejecución local${where}`;
}

function quote(text: string): string {
  return text
    .trim()
    .split("\n")
    .map((line) => `> ${line}`.trimEnd())
    .join("\n");
}

function usageLine(usage: AgentUsage): string {
  return `**Consumo:** ${formatUsage(usage)}`;
}

/** Conserva el final del log (donde suelen estar los errores), cortando en un salto de línea. */
function tail(log: string): string {
  if (log.length <= MAX_LOG_CHARS) return log;
  const cut = log.slice(-MAX_LOG_CHARS);
  return `… (log recortado, se muestran las últimas líneas)\n${cut.slice(cut.indexOf("\n") + 1)}`;
}

/** Usa un cercado más largo que cualquier secuencia de comillas invertidas del contenido. */
function codeBlock(content: string): string {
  const longestRun = Math.max(0, ...(content.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longestRun + 1));
  return `${fence}\n${content}\n${fence}`;
}
