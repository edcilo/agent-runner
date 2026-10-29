import type { Config } from "../config/config.js";
import type { Board } from "../github/board.js";
import {
  commentTemplates,
  type CommentGateway,
  type RunContext,
  type TargetBranchProblem,
} from "../github/comments.js";
import type { BranchFinder } from "../github/branches.js";
import type { RepoVisibility } from "../github/repo-files.js";
import { fetchTask, type IssueGateway } from "../github/issues.js";
import { allowedReview, hasReviewFeedback, lastActivityAt } from "../github/pr-review.js";
import { applyAgentState, clearFlag, type LabelGateway } from "../github/labels.js";
import { isValidBranchName, type Task } from "../github/task.js";
import { dockerLoginFailure, FAILURE_HINTS, isDockerLoginError, type FailureKind } from "../sandbox/failures.js";
import type { AgentResult, AgentRunner } from "./agent.js";
import { describeChanges, detectTaskChanges } from "./changes.js";
import { renderTaskFile, type PreviousWork } from "./task-file.js";
import type { Workspace } from "./workspace.js";

export interface RunDeps {
  config: Config;
  issues: IssueGateway;
  labels: LabelGateway;
  board: Board;
  comments: CommentGateway;
  agent: AgentRunner;
  workspace: Workspace;
  /** Para comprobar que existe la rama destino de la tarea. */
  branches: Pick<BranchFinder, "find">;
  /** Red de seguridad además de `init` y `doctor`: el agente no corre en repos públicos. */
  visibility: RepoVisibility;
  run: RunContext;
  log: (message: string) => void;
  /** Rama y PR de una ejecución anterior (solo con el agente real); se agregan a TASK.md. */
  previousWork?: (issueNumber: number) => Promise<PreviousWork>;
}

export type SkipReason = "closed" | "not-ready" | "author-not-allowed" | "sender-not-allowed";

export type RunResult =
  | { outcome: "skipped"; reason: SkipReason }
  | { outcome: "refused"; reason: "public-repo" }
  | { outcome: "invalid"; missing: string[] }
  | { outcome: "invalid"; targetBranch: string; problem: TargetBranchProblem }
  | { outcome: "succeeded"; prUrl?: string; requeued?: true }
  | { outcome: "failed"; kind: FailureKind; reason: string; requeued?: true };

export async function runTask(
  deps: RunDeps,
  issueNumber: number,
  options: { sender?: string } = {},
): Promise<RunResult> {
  const { config, log } = deps;
  const task = await fetchTask(deps.issues, issueNumber);

  const skip = validate(task, config, options.sender);
  if (skip) {
    log(`#${issueNumber}: se omite (${skip})`);
    return { outcome: "skipped", reason: skip };
  }

  // Si la consulta falla, el error se propaga antes de tocar la tarea (falla cerrado).
  if (await deps.visibility.isPublic()) {
    log(`#${issueNumber}: el repositorio es público; no se ejecuta el agente`);
    await applyAgentState(deps.labels, issueNumber, task.labels, "failed", config.labels);
    await deps.board.moveIssue(issueNumber, "blocked");
    await deps.comments.createComment(issueNumber, commentTemplates.publicRepo(deps.run));
    return { outcome: "refused", reason: "public-repo" };
  }

  if (task.missingSections.length > 0) {
    log(`#${issueNumber}: faltan secciones: ${task.missingSections.join(", ")}`);
    await applyAgentState(deps.labels, issueNumber, task.labels, "failed", config.labels);
    await deps.board.moveIssue(issueNumber, "blocked");
    await deps.comments.createComment(issueNumber, commentTemplates.invalidTask(deps.run, task.missingSections));
    return { outcome: "invalid", missing: task.missingSections };
  }

  const target = task.sections.targetBranch;
  if (target !== undefined) {
    const problem = await checkTargetBranch(deps, target);
    if (problem) {
      log(`#${issueNumber}: rama destino \`${target}\` no usable (${problem})`);
      await applyAgentState(deps.labels, issueNumber, task.labels, "failed", config.labels);
      await deps.board.moveIssue(issueNumber, "blocked");
      await deps.comments.createComment(issueNumber, commentTemplates.invalidBranch(deps.run, target, problem));
      return { outcome: "invalid", targetBranch: target, problem };
    }
  }
  const base = target ?? config.agent.baseBranch;

  log(`#${issueNumber}: tomada (rama destino ${base})`);
  const labels = await applyAgentState(deps.labels, issueNumber, task.labels, "working", config.labels);
  await deps.board.moveIssue(issueNumber, "inProgress");
  await deps.comments.createComment(issueNumber, commentTemplates.taken(deps.run));

  let agentResult: AgentResult;
  let previous: PreviousWork = {};
  try {
    previous = await lookupPreviousWork(deps, issueNumber);
    const taskFile = await deps.workspace.writeTaskFile(issueNumber, renderTaskFile(task, config.allowlist, previous));
    log(`#${issueNumber}: TASK.md en ${taskFile}`);
    agentResult = await runAgent(deps.agent, task, taskFile, base);
  } catch (error) {
    // Error del propio orquestador: se intenta no dejar la tarea atascada en In progress.
    const reason = errorMessage(error);
    log(`#${issueNumber}: error inesperado: ${reason}`);
    await finish(deps, issueNumber, labels, { status: "failure", kind: "orchestrator_error", reason }).catch((cleanupError: unknown) =>
      log(`#${issueNumber}: no se pudo marcar como fallida: ${errorMessage(cleanupError)}`),
    );
    throw error;
  }

  const result = await finish(deps, issueNumber, labels, agentResult);
  log(`#${issueNumber}: ${result.outcome}`);
  await reportOnPullRequest(deps, issueNumber, previous, agentResult);

  return (await requeueIfChanged(deps, task, agentResult)) ? { ...result, requeued: true } : result;
}

/**
 * Si la ejecución recibió la revisión del PR (Fase 7, D4), también deja el resultado en el PR, donde la
 * persona revisa. Es informativo: un fallo al comentar se registra y no cambia el resultado.
 */
async function reportOnPullRequest(
  deps: RunDeps,
  issueNumber: number,
  previous: PreviousWork,
  result: AgentResult,
): Promise<void> {
  const { prNumber, review } = previous;
  if (prNumber === undefined || !review) return;
  const allowed = allowedReview(review, deps.config.allowlist);
  if (!hasReviewFeedback(allowed)) return;
  const reviewedAt = lastActivityAt(allowed);
  const body =
    result.status === "success"
      ? commentTemplates.reviewAddressed(deps.run, {
          issueNumber,
          ...(result.draft ? { draft: true } : {}),
          ...(result.summary ? { summary: result.summary } : {}),
          ...(reviewedAt ? { reviewedAt } : {}),
        })
      : commentTemplates.reviewFailed(deps.run, issueNumber, result.reason);
  try {
    await deps.comments.createComment(prNumber, body);
  } catch (error) {
    deps.log(`#${issueNumber}: no se pudo comentar en el PR #${prNumber}: ${errorMessage(error)}`);
  }
}

/** Un fallo al consultar el trabajo previo no bloquea la tarea: se sigue sin esa sección. */
async function lookupPreviousWork(deps: RunDeps, issueNumber: number): Promise<PreviousWork> {
  if (!deps.previousWork) return {};
  try {
    return await deps.previousWork(issueNumber);
  } catch (error) {
    deps.log(`#${issueNumber}: no se pudo consultar el trabajo previo: ${errorMessage(error)}`);
    return {};
  }
}

function validate(task: Task, config: Config, sender: string | undefined): SkipReason | undefined {
  if (task.state === "closed") return "closed";
  if (!task.labels.includes(config.labels.ready)) return "not-ready";
  if (!config.allowlist.includes(task.author)) return "author-not-allowed";
  if (sender !== undefined && !config.allowlist.includes(sender)) return "sender-not-allowed";
  return undefined;
}

async function checkTargetBranch(deps: RunDeps, branch: string): Promise<TargetBranchProblem | undefined> {
  if (!isValidBranchName(branch)) return "invalid-name";
  return (await deps.branches.find(branch)) ? undefined : "not-found";
}

async function runAgent(agent: AgentRunner, task: Task, taskFile: string, base: string): Promise<AgentResult> {
  try {
    return await agent.run({ task, taskFile, base });
  } catch (error) {
    const message = errorMessage(error);
    if (isDockerLoginError(message)) return { status: "failure", ...dockerLoginFailure(message) };
    return { status: "failure", kind: "agent_error", reason: message, hint: FAILURE_HINTS.agent_error };
  }
}

async function finish(
  deps: RunDeps,
  issueNumber: number,
  labels: string[],
  result: AgentResult,
): Promise<Extract<RunResult, { outcome: "succeeded" | "failed" }>> {
  const { config } = deps;

  if (result.status === "success") {
    await applyAgentState(deps.labels, issueNumber, labels, "review", config.labels);
    await deps.board.moveIssue(issueNumber, "review");
    const { status: _status, ...details } = result;
    await deps.comments.createComment(issueNumber, commentTemplates.succeeded(deps.run, details));
    return { outcome: "succeeded", ...(result.prUrl ? { prUrl: result.prUrl } : {}) };
  }

  await applyAgentState(deps.labels, issueNumber, labels, "failed", config.labels);
  await deps.board.moveIssue(issueNumber, "blocked");
  const { status: _status, ...failure } = result;
  // Un límite de uso (al reiniciarse, D6/D6'), la falta de lugar (`busy`) o la sesión de Docker
  // caducada (Fase 9) dejan metadatos para que el mantenimiento reintente la tarea solo.
  const resetsAt = result.usage?.rateLimit?.resetsAt;
  const meta =
    result.kind === "usage_limit"
      ? { meta: { kind: "usage_limit", ...(resetsAt ? { retryAt: resetsAt * 1000 } : {}) } }
      : result.kind === "busy" || result.kind === "docker_login"
        ? { meta: { kind: result.kind } }
        : {};
  await deps.comments.createComment(issueNumber, commentTemplates.failed(deps.run, { ...failure, ...meta }));
  return { outcome: "failed", kind: result.kind, reason: result.reason };
}

/**
 * `agent:changed` la pone otro workflow mientras el agente trabaja, así que se
 * releen las etiquetas desde GitHub. Volver a poner `agent:ready` (con el PAT)
 * dispara una nueva ejecución, que espera en cola a que termine esta.
 */
/** Fallos tras los que no se reencola aunque la tarea haya cambiado (D3). */
const NO_REQUEUE_KINDS: readonly FailureKind[] = ["main_push", "usage_limit", "docker_login"];

/**
 * Al terminar, relee la tarea y la compara con la que recibió el agente (Fase 4). Si cambió
 * (o se puso `agent:changed` a mano), vuelve a poner `agent:ready` con el PAT, lo que dispara
 * una nueva ejecución que espera en cola a que termine esta.
 */
async function requeueIfChanged(deps: RunDeps, initial: Task, agentResult: AgentResult): Promise<boolean> {
  const { config, log } = deps;
  const issueNumber = initial.number;
  const current = await fetchTask(deps.issues, issueNumber);
  const changes = detectTaskChanges(initial, current, config.allowlist);
  const manual = current.labels.includes(config.labels.changed);
  if (!changes && !manual) return false;

  const detail = [changes ? describeChanges(changes) : "", manual ? "se marcó `agent:changed`" : ""]
    .filter(Boolean)
    .join(" · ");
  const labels = await clearFlag(deps.labels, issueNumber, current.labels, config.labels.changed);

  if (agentResult.status === "failure" && NO_REQUEUE_KINDS.includes(agentResult.kind)) {
    log(`#${issueNumber}: la tarea cambió (${detail}), pero no se reencola tras ${agentResult.kind}`);
    await deps.comments.createComment(issueNumber, commentTemplates.changesPending(deps.run, detail));
    return false;
  }

  log(`#${issueNumber}: la tarea cambió durante la ejecución (${detail}); se reencola`);
  await deps.comments.createComment(issueNumber, commentTemplates.requeued(deps.run, detail));
  await applyAgentState(deps.labels, issueNumber, labels, "ready", config.labels);
  await deps.board.moveIssue(issueNumber, "ready");
  return true;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
