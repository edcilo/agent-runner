import type { Octokit } from "octokit";
import type { RepoRef } from "./issues.js";

export interface BranchCommit {
  sha: string;
  url: string;
  /** Primera línea del mensaje. */
  message: string;
  authorEmail: string;
  committerEmail: string;
}

export interface MainGuard {
  /** SHA actual de cada rama; las que no existen se omiten. */
  snapshot(branches: string[]): Promise<Record<string, string>>;
  /** Commits del agente en `branch` desde `baseSha` (vacío si no hay). */
  check(branch: string, baseSha: string): Promise<BranchCommit[]>;
}

/**
 * Capa 3: un commit es del agente si su autor o committer es la identidad del agente.
 * Un merge humano (autor humano, committer GitHub) con el agente como `Co-authored-by` no cuenta.
 */
export function findAgentCommits(commits: readonly BranchCommit[], agentEmail: string): BranchCommit[] {
  const email = agentEmail.toLowerCase();
  return commits.filter(
    (commit) => commit.authorEmail.toLowerCase() === email || commit.committerEmail.toLowerCase() === email,
  );
}

export function createMainGuard(octokit: Octokit, { owner, repo }: RepoRef, agentEmail: string): MainGuard {
  return {
    async snapshot(branches) {
      const shas: Record<string, string> = {};
      for (const branch of branches) {
        try {
          const { data } = await octokit.rest.repos.getBranch({ owner, repo, branch });
          shas[branch] = data.commit.sha;
        } catch (error) {
          if ((error as { status?: number }).status !== 404) throw error;
        }
      }
      return shas;
    },

    async check(branch, baseSha) {
      const { data: current } = await octokit.rest.repos.getBranch({ owner, repo, branch });
      const headSha = current.commit.sha;
      if (headSha === baseSha) return [];

      const { data } = await octokit.rest.repos.compareCommits({ owner, repo, base: baseSha, head: headSha });
      const commits = data.commits.map((item) => ({
        sha: item.sha,
        url: item.html_url,
        message: item.commit.message.split("\n")[0] ?? "",
        authorEmail: item.commit.author?.email ?? "",
        committerEmail: item.commit.committer?.email ?? "",
      }));
      return findAgentCommits(commits, agentEmail);
    },
  };
}
