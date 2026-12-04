import type { Config } from "../config/config.js";
import type { Board } from "../github/board.js";
import { commentTemplates, type CommentGateway, type RunContext } from "../github/comments.js";
import { labelNames, type IssueGateway } from "../github/issues.js";
import { applyAgentState, type LabelGateway } from "../github/labels.js";
import { allowedReview, hasNewActivity, type PullRequestReviewReader } from "../github/pr-review.js";
import type { PullRequestReader } from "../github/pulls.js";
import { repoMessages } from "./messages.js";

export interface ReviewDeps {
  /** `owner/repo` del repositorio; la rama del PR debe ser de aquí, no de un fork. */
  repo: string;
  allowlist: readonly string[];
  labels: Config["labels"];
  pulls: PullRequestReader;
  issues: Pick<IssueGateway, "getIssue">;
  labelGateway: LabelGateway;
  board: Pick<Board, "moveIssue">;
  comments: CommentGateway;
  reviews: PullRequestReviewReader;
  run: RunContext;
  log: (message: string) => void;
}

export type ReviewResult =
  | { outcome: "queued"; issue: number; state: "ready" | "changed" }
  | { outcome: "skipped"; reason: "sender-not-allowed" | "not-open" | "not-agent-branch" | "label-missing" }
  | { outcome: "skipped"; reason: "not-an-issue" | "author-not-allowed" | "issue-closed" | "no-new-feedback"; issue: number };

const AGENT_BRANCH = /^agent\/issue-([1-9]\d*)$/;

/**
 * `agent:ready` en un PR del agente (Fase 7, D2): no ejecuta al agente, releva la petición al issue de la
 * tarea para reutilizar la ejecución normal (cola, límite de agentes y tablero). Con el agente trabajando
 * pone `agent:changed`, que lo reencola al terminar. Lo que no pasa las validaciones no se toca. Si una
 * pasada ya atendió toda la revisión, no lanza otra (Fase 8).
 */
export async function requestReview(deps: ReviewDeps, prNumber: number, { sender }: { sender: string }): Promise<ReviewResult> {
  const { log, labels } = deps;
  const skip = <R extends ReviewResult>(result: R, why: string): R => {
    log(repoMessages().log.skipped(prNumber, why));
    return result;
  };

  if (!deps.allowlist.includes(sender)) {
    return skip({ outcome: "skipped", reason: "sender-not-allowed" }, repoMessages().log.skip.senderNotAllowed(sender));
  }

  const pr = await deps.pulls.get(prNumber);
  if (!pr.open) return skip({ outcome: "skipped", reason: "not-open" }, repoMessages().log.skip.notOpen);
  const match = AGENT_BRANCH.exec(pr.head);
  if (!match || pr.headRepo !== deps.repo) {
    return skip({ outcome: "skipped", reason: "not-agent-branch" }, repoMessages().log.skip.notAgentBranch(`${pr.headRepo ?? repoMessages().log.deletedFork}:${pr.head}`));
  }
  // Un evento repetido (o la etiqueta ya quitada) no vuelve a encolar.
  if (!pr.labels.includes(labels.ready)) {
    return skip({ outcome: "skipped", reason: "label-missing" }, repoMessages().log.skip.labelMissing(labels.ready));
  }

  const issueNumber = Number(match[1]);
  const issue = await deps.issues.getIssue(issueNumber);
  if (issue.pull_request) {
    return skip({ outcome: "skipped", reason: "not-an-issue", issue: issueNumber }, repoMessages().log.skip.isPr(issueNumber));
  }
  if (!deps.allowlist.includes(issue.user?.login ?? "")) {
    return skip({ outcome: "skipped", reason: "author-not-allowed", issue: issueNumber }, repoMessages().log.skip.authorNotAllowed(issueNumber));
  }

  await deps.labelGateway.removeLabel(prNumber, labels.ready);

  if (issue.state === "closed") {
    await deps.comments.createComment(prNumber, commentTemplates.reviewIssueClosed(deps.run, issueNumber));
    return skip({ outcome: "skipped", reason: "issue-closed", issue: issueNumber }, repoMessages().log.skip.issueClosed(issueNumber));
  }

  const current = labelNames(issue);
  const state = current.includes(labels.working) ? "changed" : "ready";

  // Con el agente trabajando no se sabe qué llegará a ver: se reencola siempre.
  if (state === "ready") {
    const reviewedAt = await addressedWithoutNews(deps, prNumber);
    if (reviewedAt !== undefined) {
      await deps.comments.createComment(prNumber, commentTemplates.reviewUpToDate(deps.run, issueNumber, reviewedAt));
      return skip(
        { outcome: "skipped", reason: "no-new-feedback", issue: issueNumber },
        repoMessages().log.skip.upToDate(reviewedAt),
      );
    }
  }

  await deps.comments.createComment(prNumber, commentTemplates.reviewAccepted(deps.run, issueNumber, state));
  await deps.comments.createComment(issueNumber, commentTemplates.reviewRequested(deps.run, pr.url, state));

  if (state === "changed") {
    if (!current.includes(labels.changed)) await deps.labelGateway.addLabels(issueNumber, [labels.changed]);
  } else {
    // Con el PAT, poner agent:ready dispara agent-run.yml; si ya estaba, la ejecución en cola leerá la revisión.
    await applyAgentState(deps.labelGateway, issueNumber, current, "ready", labels);
    await deps.board.moveIssue(issueNumber, "ready");
  }
  log(repoMessages().log.reviewRelayed(prNumber, issueNumber, state === "ready" ? labels.ready : labels.changed));
  return { outcome: "queued", issue: issueNumber, state };
}

/**
 * Fecha de la última marca de "atendida" si no hay actividad posterior; si no, `undefined` (se releva).
 * Sin marca, o si no se puede leer la revisión, se releva: mejor una pasada de más que perder una revisión.
 * La etiqueta suele llegar mientras el agente trabaja y su job espera al runner: al correr, la pasada ya
 * terminó y su marca dice si vio todo.
 */
async function addressedWithoutNews(deps: ReviewDeps, prNumber: number): Promise<string | undefined> {
  try {
    const review = allowedReview(await deps.reviews.read(prNumber), deps.allowlist);
    if (review.addressed.length === 0 || hasNewActivity(review)) return undefined;
    return review.addressed.map((mark) => mark.at).reduce((max, at) => (at > max ? at : max));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    deps.log(repoMessages().log.reviewReadRelay(prNumber, reason));
    return undefined;
  }
}
