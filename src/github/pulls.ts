import type { Octokit } from "octokit";
import type { RepoRef } from "./issues.js";

export interface OpenPullRequest {
  url: string;
  draft: boolean;
  /** Rama a la que apunta el PR. */
  base: string;
}

export interface PullRequestFinder {
  /** PR abierto cuyo head es `branch` (en el mismo repositorio), si existe. */
  findOpen(branch: string): Promise<OpenPullRequest | undefined>;
}

export function createPullRequestFinder(octokit: Octokit, { owner, repo }: RepoRef): PullRequestFinder {
  return {
    async findOpen(branch) {
      const { data } = await octokit.rest.pulls.list({
        owner,
        repo,
        state: "open",
        head: `${owner}:${branch}`,
        per_page: 5,
      });
      const pr = data[0];
      return pr ? { url: pr.html_url, draft: pr.draft === true, base: pr.base.ref } : undefined;
    },
  };
}
