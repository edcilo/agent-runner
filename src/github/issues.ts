import type { Octokit } from "octokit";
import { AGENT_COMMENT_MARKER, parseIssueBody, type Task } from "./task.js";
import { repoMessages } from "../orchestrator/messages.js";

/** Subconjunto de la respuesta REST de un issue que usa el orquestador. */
export interface RawIssue {
  number: number;
  title: string;
  body?: string | null;
  html_url: string;
  state: string;
  user: { login: string } | null;
  labels: (string | { name?: string })[];
  pull_request?: unknown;
}

export interface RawComment {
  user: { login: string } | null;
  body?: string;
  created_at: string;
}

export interface IssueGateway {
  getIssue(number: number): Promise<RawIssue>;
  listComments(number: number): Promise<RawComment[]>;
}

export interface RepoRef {
  owner: string;
  repo: string;
}

export function createIssueGateway(octokit: Octokit, { owner, repo }: RepoRef): IssueGateway {
  return {
    async getIssue(number) {
      const { data } = await octokit.rest.issues.get({ owner, repo, issue_number: number });
      return data;
    },
    async listComments(number) {
      return octokit.paginate(octokit.rest.issues.listComments, {
        owner,
        repo,
        issue_number: number,
        per_page: 100,
      });
    },
  };
}

export function labelNames(issue: Pick<RawIssue, "labels">): string[] {
  return issue.labels
    .map((label) => (typeof label === "string" ? label : label.name))
    .filter((name): name is string => Boolean(name));
}

export async function fetchTask(gateway: IssueGateway, number: number): Promise<Task> {
  const issue = await gateway.getIssue(number);
  if (issue.pull_request) {
    throw new Error(repoMessages().errors.isPr(number));
  }

  const comments = await gateway.listComments(number);
  const { sections, missing } = parseIssueBody(issue.body);

  return {
    number: issue.number,
    title: issue.title,
    url: issue.html_url,
    state: issue.state === "closed" ? "closed" : "open",
    author: issue.user?.login ?? "",
    labels: labelNames(issue),
    body: issue.body ?? "",
    sections,
    missingSections: missing,
    comments: comments
      .filter((comment) => !comment.body?.includes(AGENT_COMMENT_MARKER))
      .map((comment) => ({
        author: comment.user?.login ?? "",
        body: comment.body ?? "",
        createdAt: comment.created_at,
      })),
  };
}

export interface IssueCloser {
  /** Cierra el issue como completado. */
  close(number: number): Promise<void>;
}

export function createIssueCloser(octokit: Octokit, { owner, repo }: RepoRef): IssueCloser {
  return {
    async close(number) {
      await octokit.rest.issues.update({ owner, repo, issue_number: number, state: "closed", state_reason: "completed" });
    },
  };
}
