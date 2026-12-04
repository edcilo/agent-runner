import type { BranchFinder } from "../github/branches.js";
import type { PullRequestReviewReader } from "../github/pr-review.js";
import type { PullRequestFinder } from "../github/pulls.js";
import { agentBranch } from "../sandbox/prompts.js";
import type { PreviousWork } from "./task-file.js";
import { repoMessages } from "./messages.js";

export interface PreviousWorkDeps {
  branches: Pick<BranchFinder, "find">;
  pulls: Pick<PullRequestFinder, "findOpen">;
  reviews: PullRequestReviewReader;
  log: (message: string) => void;
}

/**
 * Rama, PR abierto y revisión del PR que dejó una ejecución anterior de la tarea. Un fallo al leer la
 * revisión no impide usar la rama y el PR: la tarea sigue sin esa sección.
 */
export function createPreviousWorkLookup(deps: PreviousWorkDeps): (issueNumber: number) => Promise<PreviousWork> {
  return async (issueNumber) => {
    const branch = agentBranch(issueNumber);
    const [found, pr] = await Promise.all([deps.branches.find(branch), deps.pulls.findOpen(branch)]);
    const work: PreviousWork = {
      ...(found ? { branchUrl: found.url } : {}),
      ...(pr ? { prUrl: pr.url, prNumber: pr.number } : {}),
    };
    if (!pr) return work;

    try {
      return { ...work, review: await deps.reviews.read(pr.number) };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      deps.log(repoMessages().log.reviewRead(issueNumber, pr.number, reason));
      return work;
    }
  };
}
