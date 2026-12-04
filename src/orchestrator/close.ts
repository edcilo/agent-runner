import type { Config } from "../config/config.js";
import { labelNames, type IssueGateway } from "../github/issues.js";
import type { BranchFinder } from "../github/branches.js";
import type { LabelGateway } from "../github/labels.js";
import type { PullRequestFinder } from "../github/pulls.js";
import { agentBranch } from "../sandbox/prompts.js";
import { repoMessages } from "./messages.js";

export interface CloseDeps {
  config: Config;
  issues: IssueGateway;
  labels: LabelGateway;
  branches: BranchFinder;
  pulls: PullRequestFinder;
  log: (message: string) => void;
}

export type CloseResult =
  | { outcome: "cleaned"; removed: string[]; branch: "deleted" | "kept" | "none" }
  | { outcome: "skipped"; reason: "open" };

/**
 * Al cerrarse un issue, quita las etiquetas `agent:*` (estados y `agent:changed`) y borra la
 * rama `agent/issue-<n>` si quedó sin un PR abierto (p. ej. tras un timeout; D10). Las ramas
 * de PRs mergeados ya se borran solas. No comenta ni mueve la tarjeta (ya pasa a Done).
 * Si el issue sigue abierto no hace nada, para no borrar el estado de una tarea activa.
 */
export async function cleanupClosedTask(deps: CloseDeps, issueNumber: number): Promise<CloseResult> {
  const issue = await deps.issues.getIssue(issueNumber);
  if (issue.state !== "closed") {
    deps.log(repoMessages().log.stillOpen(issueNumber));
    return { outcome: "skipped", reason: "open" };
  }

  const agentLabels: string[] = Object.values(deps.config.labels);
  const removed = labelNames(issue).filter((label) => agentLabels.includes(label));
  for (const label of removed) await deps.labels.removeLabel(issueNumber, label);

  deps.log(repoMessages().log.labelsRemoved(issueNumber, removed.length > 0 ? removed.join(", ") : repoMessages().log.none));
  return { outcome: "cleaned", removed, branch: await cleanupBranch(deps, issueNumber) };
}

async function cleanupBranch(deps: CloseDeps, issueNumber: number): Promise<"deleted" | "kept" | "none"> {
  const branch = agentBranch(issueNumber);
  if (!(await deps.branches.find(branch))) return "none";

  const pr = await deps.pulls.findOpen(branch);
  if (pr) {
    deps.log(repoMessages().log.branchKept(issueNumber, branch, pr.url));
    return "kept";
  }
  await deps.branches.remove(branch);
  deps.log(`#${issueNumber}: rama ${branch} borrada (sin PR abierto)`);
  return "deleted";
}
