import type { Config } from "../config/config.js";
import { labelNames, type IssueGateway } from "../github/issues.js";
import type { LabelGateway } from "../github/labels.js";

export interface CloseDeps {
  config: Config;
  issues: IssueGateway;
  labels: LabelGateway;
  log: (message: string) => void;
}

export type CloseResult = { outcome: "cleaned"; removed: string[] } | { outcome: "skipped"; reason: "open" };

/**
 * Al cerrarse un issue, quita las etiquetas `agent:*` (estados y `agent:changed`).
 * No comenta ni mueve la tarjeta (ya pasa a Done). Si el issue sigue abierto no hace nada,
 * para no borrar el estado de una tarea activa.
 */
export async function cleanupClosedTask(deps: CloseDeps, issueNumber: number): Promise<CloseResult> {
  const issue = await deps.issues.getIssue(issueNumber);
  if (issue.state !== "closed") {
    deps.log(`#${issueNumber}: sigue abierto; no se quitan etiquetas`);
    return { outcome: "skipped", reason: "open" };
  }

  const agentLabels: string[] = Object.values(deps.config.labels);
  const removed = labelNames(issue).filter((label) => agentLabels.includes(label));
  for (const label of removed) await deps.labels.removeLabel(issueNumber, label);

  deps.log(`#${issueNumber}: etiquetas quitadas: ${removed.length > 0 ? removed.join(", ") : "ninguna"}`);
  return { outcome: "cleaned", removed };
}
