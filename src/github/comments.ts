import type { Octokit } from "octokit";
import { formatUsage, type AgentUsage } from "../sandbox/claude-output.js";
import type { RepoRef } from "./issues.js";
import { metaComment, type CommentMeta } from "./meta.js";
import { AGENT_COMMENT_MARKER } from "./task.js";
import { repoMessages } from "../orchestrator/messages.js";

const m = () => repoMessages().comments;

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
    return compose(run, m().taken);
  },

  succeeded(
    run: RunContext,
    { prUrl, draft, summary, usage }: { prUrl?: string; draft?: boolean; summary?: string; usage?: AgentUsage },
  ): string {
    const parts = [m().succeeded, prUrl ? `Pull request: ${prUrl}` : m().noPr];
    if (draft) parts.push(m().draft);
    if (summary) parts.push(`${m().summary}\n\n${quote(summary)}`);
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
    let body = `${m().failed}\n\n${m().reason} ${reason}`;
    if (hint) body += `\n\n${m().whatToDo} ${hint}`;
    if (prUrl) body += `\n\nPull request: ${prUrl}`;
    if (branchUrl) body += `\n\n${m().branch} ${branchUrl}`;
    if (progress) body += `\n\n${m().lastProgress}\n\n${quote(progress)}`;
    if (log) body += `\n\n<details><summary>Log</summary>\n\n${codeBlock(tail(log))}\n\n</details>`;
    if (usage) body += `\n\n${usageLine(usage)}`;
    return compose(run, body, meta);
  },

  usageLimitRetry(run: RunContext, attempt: number, max: number): string {
    return compose(run, m().usageLimitRetry(attempt, max), { kind: "usage_limit_retry", attempt });
  },

  usageLimitExhausted(run: RunContext, max: number): string {
    return compose(run, m().usageLimitExhausted(max), { kind: "usage_limit_exhausted" });
  },

  busyRetry(run: RunContext, attempt: number, max: number): string {
    return compose(run, m().busyRetry(attempt, max), { kind: "busy_retry", attempt });
  },

  busyExhausted(run: RunContext, max: number): string {
    return compose(run, m().busyExhausted(max), { kind: "busy_exhausted" });
  },

  dockerLoginRetry(run: RunContext, attempt: number, max: number): string {
    return compose(run, m().dockerLoginRetry(attempt, max), { kind: "docker_login_retry", attempt });
  },

  dockerLoginExhausted(run: RunContext, max: number): string {
    return compose(run, m().dockerLoginExhausted(max), { kind: "docker_login_exhausted" });
  },

  /** `changes` describe qué cambió (p. ej. "título · Contexto · 1 comentario nuevo o editado"). */
  requeued(run: RunContext, changes: string): string {
    return compose(run, m().requeued(changes));
  },

  expiredRequeued(run: RunContext, hours: number): string {
    return compose(run, m().expiredRequeued(hours));
  },

  changesPending(run: RunContext, changes: string): string {
    return compose(run, m().changesPending(changes));
  },

  invalidTask(run: RunContext, missing: string[]): string {
    return compose(run, m().invalidTask(missing.map((heading) => `- ${heading}`).join("\n")));
  },

  waitingForSlot(run: RunContext, maxConcurrent: number, waitMinutes: number): string {
    return compose(run, m().waitingForSlot(maxConcurrent, waitMinutes));
  },

  /** En el PR: la revisión pasa al issue de la tarea (Fase 7, D2). */
  reviewAccepted(run: RunContext, issueNumber: number, state: "ready" | "changed"): string {
    return compose(run, m().reviewAccepted(issueNumber, state === "ready"));
  },

  /** En el issue: el agente vuelve a ejecutarse para atender la revisión del PR. */
  reviewRequested(run: RunContext, prUrl: string, state: "ready" | "changed"): string {
    return compose(run, m().reviewRequested(prUrl, state === "ready"));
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
    const parts = [m().reviewAddressed(issueNumber)];
    if (draft) parts.push(m().draft);
    if (summary) parts.push(`${m().summary}\n\n${quote(summary)}`);
    parts.push(m().anotherPass);
    // La marca dice hasta qué actividad atendió esta pasada: `review` no relanza sin nada posterior (Fase 8).
    return compose(run, parts.join("\n\n"), reviewedAt ? { kind: "review_addressed", reviewedAt } : undefined);
  },

  /** En el PR, si falló la ejecución que debía atender su revisión; el detalle queda en el issue. */
  reviewFailed(run: RunContext, issueNumber: number, reason: string): string {
    return compose(run, m().reviewFailed(reason, issueNumber));
  },

  /** En el PR: la etiqueta llegó sin nada nuevo desde la última pasada que atendió la revisión (Fase 8). */
  reviewUpToDate(run: RunContext, issueNumber: number, reviewedAt: string): string {
    return compose(run, m().reviewUpToDate(issueNumber, reviewedAt));
  },

  /** En el PR: la tarea está cerrada, así que no se ejecuta el agente. */
  reviewIssueClosed(run: RunContext, issueNumber: number): string {
    return compose(run, m().reviewIssueClosed(issueNumber));
  },

  merged(run: RunContext, { base, prUrl }: { base: string; prUrl: string }): string {
    return compose(run, m().merged(base, prUrl));
  },

  invalidBranch(run: RunContext, branch: string, problem: TargetBranchProblem): string {
    return compose(run, m().invalidBranch(branch, problem === "not-found"));
  },

  publicRepo(run: RunContext): string {
    return compose(run, m().publicRepo);
  },
};

/** Por qué no se puede usar la rama destino de una tarea. */
export type TargetBranchProblem = "not-found" | "invalid-name";

function compose(run: RunContext, body: string, meta?: CommentMeta): string {
  const header = meta ? `${AGENT_COMMENT_MARKER}\n${metaComment(meta)}` : AGENT_COMMENT_MARKER;
  return `${header}\n${body}\n\n<sub>${footer(run)}</sub>`;
}

function footer({ url, runner }: RunContext): string {
  const where = runner ? m().footerOn(runner) : "";
  return url ? `agent-runner · [run](${url})${where}` : `agent-runner · ${m().localRun}${where}`;
}

function quote(text: string): string {
  return text
    .trim()
    .split("\n")
    .map((line) => `> ${line}`.trimEnd())
    .join("\n");
}

function usageLine(usage: AgentUsage): string {
  return `${m().usage} ${formatUsage(usage)}`;
}

/** Conserva el final del log (donde suelen estar los errores), cortando en un salto de línea. */
function tail(log: string): string {
  if (log.length <= MAX_LOG_CHARS) return log;
  const cut = log.slice(-MAX_LOG_CHARS);
  return `${m().logTrimmed}\n${cut.slice(cut.indexOf("\n") + 1)}`;
}

/** Usa un cercado más largo que cualquier secuencia de comillas invertidas del contenido. */
function codeBlock(content: string): string {
  const longestRun = Math.max(0, ...(content.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longestRun + 1));
  return `${fence}\n${content}\n${fence}`;
}
