import type { Octokit } from "octokit";
import type { RepoRef } from "./issues.js";

export interface MaintenanceGateway {
  /** Números de los issues abiertos con la etiqueta (sin PRs). */
  openIssuesWithLabel(label: string): Promise<number[]>;
  /** Última vez (ms) que se puso la etiqueta en el issue, según su timeline. */
  lastLabeledAt(issue: number, label: string): Promise<number | undefined>;
  /** Issue abierto con ese título exacto. */
  findOpenIssue(title: string): Promise<{ number: number; body: string } | undefined>;
  createIssue(title: string, body: string): Promise<number>;
  updateIssueBody(issue: number, body: string): Promise<void>;
  /** Deja un comentario y cierra el issue como completado. */
  closeIssue(issue: number, comment: string): Promise<void>;
}

export function createMaintenanceGateway(octokit: Octokit, { owner, repo }: RepoRef): MaintenanceGateway {
  return {
    async openIssuesWithLabel(label) {
      const issues = await octokit.paginate(octokit.rest.issues.listForRepo, {
        owner,
        repo,
        state: "open",
        labels: label,
        per_page: 100,
      });
      return issues.filter((issue) => !issue.pull_request).map((issue) => issue.number);
    },
    async lastLabeledAt(issue, label) {
      const events = await octokit.paginate(octokit.rest.issues.listEventsForTimeline, {
        owner,
        repo,
        issue_number: issue,
        per_page: 100,
      });
      const times = events
        .filter((event) => event.event === "labeled" && "label" in event && event.label?.name === label)
        .map((event) => ("created_at" in event ? Date.parse(event.created_at) : Number.NaN))
        .filter((time) => !Number.isNaN(time));
      return times.length > 0 ? Math.max(...times) : undefined;
    },
    async findOpenIssue(title) {
      const issues = await octokit.paginate(octokit.rest.issues.listForRepo, { owner, repo, state: "open", per_page: 100 });
      const issue = issues.find((candidate) => !candidate.pull_request && candidate.title === title);
      return issue ? { number: issue.number, body: issue.body ?? "" } : undefined;
    },
    async createIssue(title, body) {
      const { data } = await octokit.rest.issues.create({ owner, repo, title, body });
      return data.number;
    },
    async updateIssueBody(issue, body) {
      await octokit.rest.issues.update({ owner, repo, issue_number: issue, body });
    },
    async closeIssue(issue, comment) {
      await octokit.rest.issues.createComment({ owner, repo, issue_number: issue, body: comment });
      await octokit.rest.issues.update({ owner, repo, issue_number: issue, state: "closed", state_reason: "completed" });
    },
  };
}
