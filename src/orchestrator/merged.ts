import { commentTemplates, type CommentGateway, type RunContext } from "../github/comments.js";
import type { IssueGateway } from "../github/issues.js";
import type { PullRequestReader } from "../github/pulls.js";
import { repoMessages } from "./messages.js";

export interface MergedDeps {
  /** `owner/repo` del repositorio; la rama del PR debe ser de aquí, no de un fork. */
  repo: string;
  pulls: PullRequestReader;
  issues: Pick<IssueGateway, "getIssue">;
  closeIssue(number: number): Promise<void>;
  comments: CommentGateway;
  run: RunContext;
  log: (message: string) => void;
}

export type MergedResult =
  | { outcome: "closed"; issue: number; base: string }
  | { outcome: "skipped"; reason: "not-merged" | "not-agent-branch" }
  | { outcome: "skipped"; reason: "already-closed" | "not-an-issue"; issue: number };

const AGENT_BRANCH = /^agent\/issue-([1-9]\d*)$/;

/**
 * Al mergearse un PR del agente, cierra su issue con un comentario "Mergeado en `<rama>`".
 * GitHub solo cierra el issue (`Closes #n`) al mergear en la rama por defecto; esto cubre
 * cualquier otra rama destino. Es idempotente: si el issue ya está cerrado, no hace nada.
 */
export async function closeMergedTask(deps: MergedDeps, prNumber: number): Promise<MergedResult> {
  const { log } = deps;
  const pr = await deps.pulls.get(prNumber);
  if (!pr.merged) {
    log(repoMessages().log.closedUnmerged(prNumber));
    return { outcome: "skipped", reason: "not-merged" };
  }

  const match = AGENT_BRANCH.exec(pr.head);
  if (!match || pr.headRepo !== deps.repo) {
    log(repoMessages().log.notAgentBranch(prNumber, `${pr.headRepo ?? repoMessages().log.deletedFork}:${pr.head}`));
    return { outcome: "skipped", reason: "not-agent-branch" };
  }

  const issueNumber = Number(match[1]);
  const issue = await deps.issues.getIssue(issueNumber);
  if (issue.pull_request) {
    log(repoMessages().log.isPr(prNumber, issueNumber));
    return { outcome: "skipped", reason: "not-an-issue", issue: issueNumber };
  }
  if (issue.state === "closed") {
    log(repoMessages().log.alreadyClosed(prNumber, issueNumber));
    return { outcome: "skipped", reason: "already-closed", issue: issueNumber };
  }

  await deps.comments.createComment(issueNumber, commentTemplates.merged(deps.run, { base: pr.base, prUrl: pr.url }));
  await deps.closeIssue(issueNumber);
  log(repoMessages().log.mergedClosed(prNumber, issueNumber, pr.base));
  return { outcome: "closed", issue: issueNumber, base: pr.base };
}
