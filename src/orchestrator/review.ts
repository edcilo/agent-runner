import type { Config } from "../config/config.js";
import type { Board } from "../github/board.js";
import { commentTemplates, type CommentGateway, type RunContext } from "../github/comments.js";
import { labelNames, type IssueGateway } from "../github/issues.js";
import { applyAgentState, type LabelGateway } from "../github/labels.js";
import type { PullRequestReader } from "../github/pulls.js";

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
  run: RunContext;
  log: (message: string) => void;
}

export type ReviewResult =
  | { outcome: "queued"; issue: number; state: "ready" | "changed" }
  | { outcome: "skipped"; reason: "sender-not-allowed" | "not-open" | "not-agent-branch" | "label-missing" }
  | { outcome: "skipped"; reason: "not-an-issue" | "author-not-allowed" | "issue-closed"; issue: number };

const AGENT_BRANCH = /^agent\/issue-([1-9]\d*)$/;

/**
 * `agent:ready` en un PR del agente (Fase 7, D2): no ejecuta al agente, releva la petición al issue de la
 * tarea para reutilizar la ejecución normal (cola, límite de agentes y tablero). Con el agente trabajando
 * pone `agent:changed`, que lo reencola al terminar. Lo que no pasa las validaciones no se toca.
 */
export async function requestReview(deps: ReviewDeps, prNumber: number, { sender }: { sender: string }): Promise<ReviewResult> {
  const { log, labels } = deps;
  const skip = <R extends ReviewResult>(result: R, why: string): R => {
    log(`PR #${prNumber}: se omite (${why})`);
    return result;
  };

  if (!deps.allowlist.includes(sender)) {
    return skip({ outcome: "skipped", reason: "sender-not-allowed" }, `${sender} no está en la lista permitida`);
  }

  const pr = await deps.pulls.get(prNumber);
  if (!pr.open) return skip({ outcome: "skipped", reason: "not-open" }, "el PR no está abierto");
  const match = AGENT_BRANCH.exec(pr.head);
  if (!match || pr.headRepo !== deps.repo) {
    return skip({ outcome: "skipped", reason: "not-agent-branch" }, `${pr.headRepo ?? "(fork borrado)"}:${pr.head} no es una rama del agente`);
  }
  // Un evento repetido (o la etiqueta ya quitada) no vuelve a encolar.
  if (!pr.labels.includes(labels.ready)) {
    return skip({ outcome: "skipped", reason: "label-missing" }, `el PR ya no tiene ${labels.ready}`);
  }

  const issueNumber = Number(match[1]);
  const issue = await deps.issues.getIssue(issueNumber);
  if (issue.pull_request) {
    return skip({ outcome: "skipped", reason: "not-an-issue", issue: issueNumber }, `#${issueNumber} es un pull request`);
  }
  if (!deps.allowlist.includes(issue.user?.login ?? "")) {
    return skip({ outcome: "skipped", reason: "author-not-allowed", issue: issueNumber }, `el autor de #${issueNumber} no está permitido`);
  }

  await deps.labelGateway.removeLabel(prNumber, labels.ready);

  if (issue.state === "closed") {
    await deps.comments.createComment(prNumber, commentTemplates.reviewIssueClosed(deps.run, issueNumber));
    return skip({ outcome: "skipped", reason: "issue-closed", issue: issueNumber }, `#${issueNumber} está cerrado`);
  }

  const current = labelNames(issue);
  const state = current.includes(labels.working) ? "changed" : "ready";
  await deps.comments.createComment(prNumber, commentTemplates.reviewAccepted(deps.run, issueNumber, state));
  await deps.comments.createComment(issueNumber, commentTemplates.reviewRequested(deps.run, pr.url, state));

  if (state === "changed") {
    if (!current.includes(labels.changed)) await deps.labelGateway.addLabels(issueNumber, [labels.changed]);
  } else {
    // Con el PAT, poner agent:ready dispara agent-run.yml; si ya estaba, la ejecución en cola leerá la revisión.
    await applyAgentState(deps.labelGateway, issueNumber, current, "ready", labels);
    await deps.board.moveIssue(issueNumber, "ready");
  }
  log(`PR #${prNumber}: revisión relevada a #${issueNumber} (${state === "ready" ? labels.ready : labels.changed})`);
  return { outcome: "queued", issue: issueNumber, state };
}
