import type { Octokit } from "octokit";
import type { RepoFiles } from "../config/repo-config.js";
import type { RepoRef } from "./issues.js";

export function createRepoFiles(octokit: Octokit, { owner, repo }: RepoRef): RepoFiles {
  return {
    async defaultBranch() {
      const { data } = await octokit.rest.repos.get({ owner, repo });
      return data.default_branch;
    },
    async read(path, ref) {
      try {
        const { data } = await octokit.rest.repos.getContent({ owner, repo, path, ref });
        if (Array.isArray(data) || data.type !== "file" || !("content" in data)) {
          throw new Error(`${path} no es un archivo en ${ref}`);
        }
        return Buffer.from(data.content, "base64").toString("utf8");
      } catch (error) {
        if ((error as { status?: number }).status === 404) return undefined;
        throw error;
      }
    },
  };
}

export interface RepoVisibility {
  /** true solo si el repo es público (`internal` y `private` no lo son). Los errores se propagan. */
  isPublic(): Promise<boolean>;
}

export function createRepoVisibility(octokit: Octokit, { owner, repo }: RepoRef): RepoVisibility {
  return {
    async isPublic() {
      const { data } = await octokit.rest.repos.get({ owner, repo });
      return !data.private;
    },
  };
}
