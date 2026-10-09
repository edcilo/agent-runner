import type { Config } from "../config/config.js";
import type { Board } from "../github/board.js";
import { commentTemplates, type CommentGateway, type RunContext } from "../github/comments.js";
import { fetchTask, labelNames, type IssueGateway } from "../github/issues.js";
import { applyAgentState, clearFlag, type LabelGateway } from "../github/labels.js";
import type { Task } from "../github/task.js";
import { FAILURE_HINTS, type FailureKind } from "../sandbox/failures.js";
import type { AgentResult, AgentRunner } from "./agent.js";
import { renderTaskFile } from "./task-file.js";
import type { Workspace } from "./workspace.js";

export interface RunDeps {
  config: Config;
  issues: IssueGateway;
  labels: LabelGateway;
  board: Board;
  comments: CommentGateway;
  agent: AgentRunner;
  workspace: Workspace;
  run: RunContext;
  log: (message: string) => void;
}

export type SkipReason = "closed" | "not-ready" | "author-not-allowed" | "sender-not-allowed";

export type RunResult =
  | { outcome: "skipped"; reason: SkipReason }
  | { outcome: "invalid"; missing: string[] }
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

  if (task.missingSections.length > 0) {
    log(`#${issueNumber}: faltan secciones: ${task.missingSections.join(", ")}`);
    await applyAgentState(deps.labels, issueNumber, task.labels, "failed", config.labels);
    await deps.board.moveIssue(issueNumber, "blocked");
    await deps.comments.createComment(issueNumber, commentTemplates.invalidTask(deps.run, task.missingSections));
    return { outcome: "invalid", missing: task.missingSections };
  }

  log(`#${issueNumber}: tomada`);
  const labels = await applyAgentState(deps.labels, issueNumber, task.labels, "working", config.labels);
  await deps.board.moveIssue(issueNumber, "inProgress");
  await deps.comments.createComment(issueNumber, commentTemplates.taken(deps.run));

  let agentResult: AgentResult;
  try {
    const taskFile = await deps.workspace.writeTaskFile(issueNumber, renderTaskFile(task, config.allowlist));
    log(`#${issueNumber}: TASK.md en ${taskFile}`);
    agentResult = await runAgent(deps.agent, task, taskFile);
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

  return (await requeueIfChanged(deps, issueNumber)) ? { ...result, requeued: true } : result;
}

function validate(task: Task, config: Config, sender: string | undefined): SkipReason | undefined {
  if (task.state === "closed") return "closed";
  if (!task.labels.includes(config.labels.ready)) return "not-ready";
  if (!config.allowlist.includes(task.author)) return "author-not-allowed";
  if (sender !== undefined && !config.allowlist.includes(sender)) return "sender-not-allowed";
  return undefined;
}

async function runAgent(agent: AgentRunner, task: Task, taskFile: string): Promise<AgentResult> {
  try {
    return await agent.run({ task, taskFile });
  } catch (error) {
    return { status: "failure", kind: "agent_error", reason: errorMessage(error), hint: FAILURE_HINTS.agent_error };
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
  await deps.comments.createComment(issueNumber, commentTemplates.failed(deps.run, failure));
  return { outcome: "failed", kind: result.kind, reason: result.reason };
}

/**
 * `agent:changed` la pone otro workflow mientras el agente trabaja, así que se
 * releen las etiquetas desde GitHub. Volver a poner `agent:ready` (con el PAT)
 * dispara una nueva ejecución, que espera en cola a que termine esta.
 */
async function requeueIfChanged(deps: RunDeps, issueNumber: number): Promise<boolean> {
  const { config } = deps;
  let labels = labelNames(await deps.issues.getIssue(issueNumber));
  if (!labels.includes(config.labels.changed)) return false;

  deps.log(`#${issueNumber}: se editó durante la ejecución; se reencola`);
  labels = await clearFlag(deps.labels, issueNumber, labels, config.labels.changed);
  await deps.comments.createComment(issueNumber, commentTemplates.requeued(deps.run));
  await applyAgentState(deps.labels, issueNumber, labels, "ready", config.labels);
  await deps.board.moveIssue(issueNumber, "ready");
  return true;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
