import type { Octokit } from "octokit";
import type { RepoRef } from "./issues.js";

export interface BranchRef {
  name: string;
  url: string;
}

export interface BranchFinder {
  /** La rama si existe en el repositorio; undefined si no. */
  find(branch: string): Promise<BranchRef | undefined>;
  /** Borra la rama; si ya no existe, no hace nada. */
  remove(branch: string): Promise<void>;
}

export function createBranchFinder(octokit: Octokit, { owner, repo }: RepoRef): BranchFinder {
  return {
    async find(branch) {
      try {
        const { data } = await octokit.rest.repos.getBranch({ owner, repo, branch });
        return { name: data.name, url: `https://github.com/${owner}/${repo}/tree/${data.name}` };
      } catch (error) {
        if ((error as { status?: number }).status === 404) return undefined;
        throw error;
      }
    },
    async remove(branch) {
      try {
        await octokit.rest.git.deleteRef({ owner, repo, ref: `heads/${branch}` });
      } catch (error) {
        // 404/422: la referencia ya no existe; el resultado deseado ya se cumple.
        const status = (error as { status?: number }).status;
        if (status !== 404 && status !== 422) throw error;
      }
    },
  };
}
