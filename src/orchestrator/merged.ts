import { commentTemplates, type CommentGateway, type RunContext } from "../github/comments.js";
import type { IssueGateway } from "../github/issues.js";
import type { PullRequestReader } from "../github/pulls.js";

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
    log(`PR #${prNumber}: se cerró sin mergear; no se cierra nada`);
    return { outcome: "skipped", reason: "not-merged" };
  }

  const match = AGENT_BRANCH.exec(pr.head);
  if (!match || pr.headRepo !== deps.repo) {
    log(`PR #${prNumber}: ${pr.headRepo ?? "(fork borrado)"}:${pr.head} no es una rama del agente`);
    return { outcome: "skipped", reason: "not-agent-branch" };
  }

  const issueNumber = Number(match[1]);
  const issue = await deps.issues.getIssue(issueNumber);
  if (issue.pull_request) {
    log(`PR #${prNumber}: #${issueNumber} es un pull request, no un issue`);
    return { outcome: "skipped", reason: "not-an-issue", issue: issueNumber };
  }
  if (issue.state === "closed") {
    log(`PR #${prNumber}: #${issueNumber} ya está cerrado`);
    return { outcome: "skipped", reason: "already-closed", issue: issueNumber };
  }

  await deps.comments.createComment(issueNumber, commentTemplates.merged(deps.run, { base: pr.base, prUrl: pr.url }));
  await deps.closeIssue(issueNumber);
  log(`PR #${prNumber}: #${issueNumber} cerrado (mergeado en ${pr.base})`);
  return { outcome: "closed", issue: issueNumber, base: pr.base };
}
