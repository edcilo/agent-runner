import type { Config } from "../config/config.js";
import type { Board } from "../github/board.js";
import type { BranchFinder } from "../github/branches.js";
import { commentTemplates, type CommentGateway, type RunContext } from "../github/comments.js";
import { labelNames, type IssueGateway } from "../github/issues.js";
import { applyAgentState, type LabelGateway } from "../github/labels.js";
import type { PullRequestFinder } from "../github/pulls.js";
import { failureHints } from "../sandbox/failures.js";
import { agentBranch } from "../sandbox/prompts.js";
import type { SbxClient } from "../sandbox/sbx.js";
import { repoMessages } from "./messages.js";

export interface RecoverDeps {
  config: Config;
  issues: IssueGateway;
  labels: LabelGateway;
  board: Board;
  comments: CommentGateway;
  sbx: Pick<SbxClient, "list" | "remove">;
  branches: Pick<BranchFinder, "find">;
  pulls: PullRequestFinder;
  run: RunContext;
  log: (message: string) => void;
}

export type RecoverResult =
  | { outcome: "recovered"; sandboxRemoved: boolean }
  | { outcome: "skipped"; reason: "not-working"; sandboxRemoved: boolean };

/**
 * Tras un job cancelado o agotado, o un reinicio de la Mac (el orquestador murió sin limpiar):
 * elimina el sandbox de la tarea y, si el issue quedó en `agent:working`, lo pasa a
 * `agent:failed` + Blocked con un comentario. Idempotente.
 */
export async function recoverTask(deps: RecoverDeps, issueNumber: number): Promise<RecoverResult> {
  const { config, log } = deps;
  const sandboxRemoved = await removeSandbox(deps, issueNumber);

  const labels = labelNames(await deps.issues.getIssue(issueNumber));
  if (!labels.includes(config.labels.working)) {
    log(repoMessages().log.notWorking(issueNumber, config.labels.working));
    return { outcome: "skipped", reason: "not-working", sandboxRemoved };
  }

  log(repoMessages().log.interrupted(issueNumber));
  await applyAgentState(deps.labels, issueNumber, labels, "failed", config.labels);
  await deps.board.moveIssue(issueNumber, "blocked");

  const branch = agentBranch(issueNumber);
  const [found, pr] = await Promise.all([
    deps.branches.find(branch).catch(() => undefined),
    deps.pulls.findOpen(branch).catch(() => undefined),
  ]);
  await deps.comments.createComment(
    issueNumber,
    commentTemplates.failed(deps.run, {
      reason: repoMessages().reasons.interrupted,
      hint: failureHints().interrupted,
      ...(found ? { branchUrl: found.url } : {}),
      ...(pr ? { prUrl: pr.url } : {}),
    }),
  );
  return { outcome: "recovered", sandboxRemoved };
}

async function removeSandbox(deps: RecoverDeps, issueNumber: number): Promise<boolean> {
  const name = deps.config.agent.sandboxName;
  try {
    if (!(await deps.sbx.list()).includes(name)) return false;
    await deps.sbx.remove(name);
    deps.log(repoMessages().log.sandboxRemoved(issueNumber, name));
    return true;
  } catch (error) {
    deps.log(repoMessages().log.removeFailed(issueNumber, name, (error as Error).message));
    return false;
  }
}
