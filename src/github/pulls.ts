import type { Octokit } from "octokit";
import type { RepoRef } from "./issues.js";

export interface OpenPullRequest {
  number: number;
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
      return pr ? { number: pr.number, url: pr.html_url, draft: pr.draft === true, base: pr.base.ref } : undefined;
    },
  };
}

/** Datos de un PR que usan `merged` (al cerrarse) y `review` (al pedir que el agente atienda su revisión). */
export interface MergedPullRequest {
  number: number;
  url: string;
  merged: boolean;
  open: boolean;
  labels: string[];
  /** Rama en la que se mergeó. */
  base: string;
  /** Rama de origen del PR. */
  head: string;
  /** `owner/repo` de la rama de origen; undefined si el fork se borró. */
  headRepo: string | undefined;
}

export interface PullRequestReader {
  get(number: number): Promise<MergedPullRequest>;
}

export function createPullRequestReader(octokit: Octokit, { owner, repo }: RepoRef): PullRequestReader {
  return {
    async get(number) {
      const { data } = await octokit.rest.pulls.get({ owner, repo, pull_number: number });
      return {
        number: data.number,
        url: data.html_url,
        merged: data.merged === true,
        open: data.state === "open",
        labels: data.labels.map((label) => label.name),
        base: data.base.ref,
        head: data.head.ref,
        headRepo: data.head.repo?.full_name ?? undefined,
      };
    },
  };
}
