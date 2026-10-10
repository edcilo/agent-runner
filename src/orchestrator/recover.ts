import type { Config } from "../config/config.js";
import type { Board } from "../github/board.js";
import type { BranchFinder } from "../github/branches.js";
import { commentTemplates, type CommentGateway, type RunContext } from "../github/comments.js";
import { labelNames, type IssueGateway } from "../github/issues.js";
import { applyAgentState, type LabelGateway } from "../github/labels.js";
import type { PullRequestFinder } from "../github/pulls.js";
import { FAILURE_HINTS } from "../sandbox/failures.js";
import { agentBranch } from "../sandbox/prompts.js";
import { agentSandboxName, type SbxClient } from "../sandbox/sbx.js";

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
    log(`#${issueNumber}: no está en ${config.labels.working}; el issue no se modifica`);
    return { outcome: "skipped", reason: "not-working", sandboxRemoved };
  }

  log(`#${issueNumber}: ejecución interrumpida; se marca como fallida`);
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
      reason:
        "La ejecución se interrumpió antes de terminar (job cancelado, tiempo del job agotado, o reinicio o apagado de la Mac).",
      hint: FAILURE_HINTS.interrupted,
      ...(found ? { branchUrl: found.url } : {}),
      ...(pr ? { prUrl: pr.url } : {}),
    }),
  );
  return { outcome: "recovered", sandboxRemoved };
}

async function removeSandbox(deps: RecoverDeps, issueNumber: number): Promise<boolean> {
  const name = agentSandboxName(issueNumber);
  try {
    if (!(await deps.sbx.list()).includes(name)) return false;
    await deps.sbx.remove(name);
    deps.log(`#${issueNumber}: sandbox ${name} eliminado`);
    return true;
  } catch (error) {
    deps.log(`#${issueNumber}: no se pudo eliminar ${name}: ${(error as Error).message}`);
    return false;
  }
}
