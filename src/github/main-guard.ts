import type { Octokit } from "octokit";
import type { GitIdentity } from "../sandbox/prompts.js";
import type { RepoRef } from "./issues.js";

export interface BranchCommit {
  sha: string;
  url: string;
  /** Primera línea del mensaje. */
  message: string;
  authorName: string;
  authorEmail: string;
  committerName: string;
  committerEmail: string;
}

export interface MainGuard {
  /** SHA actual de cada rama; las que no existen se omiten. */
  snapshot(branches: string[]): Promise<Record<string, string>>;
  /** Commits del agente (`identity`) en `branch` desde `baseSha` (vacío si no hay). */
  check(branch: string, baseSha: string, identity: GitIdentity): Promise<BranchCommit[]>;
}

/**
 * Capa 3: un commit es del agente si su autor o committer es la identidad del agente (correo y nombre).
 * El correo es el noreply de la persona dueña del token: sus propios commits con ese correo llevan otro
 * nombre y no cuentan. Un merge humano (autor humano, committer GitHub) con el agente como
 * `Co-authored-by` tampoco cuenta.
 */
export function findAgentCommits(commits: readonly BranchCommit[], identity: GitIdentity): BranchCommit[] {
  const email = identity.email.toLowerCase();
  const isAgent = (name: string, mail: string) => mail.toLowerCase() === email && name === identity.name;
  return commits.filter(
    (commit) => isAgent(commit.authorName, commit.authorEmail) || isAgent(commit.committerName, commit.committerEmail),
  );
}

export function createMainGuard(octokit: Octokit, { owner, repo }: RepoRef): MainGuard {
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

    async check(branch, baseSha, identity) {
      const { data: current } = await octokit.rest.repos.getBranch({ owner, repo, branch });
      const headSha = current.commit.sha;
      if (headSha === baseSha) return [];

      const { data } = await octokit.rest.repos.compareCommits({ owner, repo, base: baseSha, head: headSha });
      const commits = data.commits.map((item) => ({
        sha: item.sha,
        url: item.html_url,
        message: item.commit.message.split("\n")[0] ?? "",
        authorName: item.commit.author?.name ?? "",
        authorEmail: item.commit.author?.email ?? "",
        committerName: item.commit.committer?.name ?? "",
        committerEmail: item.commit.committer?.email ?? "",
      }));
      return findAgentCommits(commits, identity);
    },
  };
}
