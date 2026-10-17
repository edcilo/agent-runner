import { commentTemplates } from "../github/comments.js";
import { labelNames } from "../github/issues.js";
import { applyAgentState } from "../github/labels.js";
import type { MaintenanceGithub } from "./maintain.js";
import type { RecoverDeps } from "./recover.js";

export type MaintenanceActionDeps = Pick<RecoverDeps, "config" | "labels" | "board" | "comments" | "run"> & {
  issues: Pick<RecoverDeps["issues"], "getIssue">;
};

/**
 * Acciones del mantenimiento sobre un issue. En los reintentos, el comentario y la tarjeta van
 * antes que la etiqueta, que es lo que dispara la nueva ejecución.
 */
export function createMaintenanceActions(
  deps: MaintenanceActionDeps,
): Pick<MaintenanceGithub, "retrigger" | "retryAutomatically" | "markRetriesExhausted"> {
  const { config, run } = deps;
  const { labels } = config;
  return {
    async retrigger(issue) {
      await deps.comments.createComment(issue, commentTemplates.expiredRequeued(run, config.agent.readyExpiryHours));
      await deps.board.moveIssue(issue, "ready");
      // Quitar y volver a poner la etiqueta (con el PAT) genera un evento labeled nuevo.
      await deps.labels.removeLabel(issue, labels.ready);
      await deps.labels.addLabels(issue, [labels.ready]);
    },
    async retryAutomatically(issue, kind, attempt, max) {
      const comment = kind === "busy" ? commentTemplates.busyRetry : commentTemplates.usageLimitRetry;
      await deps.comments.createComment(issue, comment(run, attempt, max));
      await deps.board.moveIssue(issue, "ready");
      const current = labelNames(await deps.issues.getIssue(issue));
      await applyAgentState(deps.labels, issue, current, "ready", labels);
    },
    async markRetriesExhausted(issue, kind, max) {
      const comment = kind === "busy" ? commentTemplates.busyExhausted : commentTemplates.usageLimitExhausted;
      await deps.comments.createComment(issue, comment(run, max));
    },
  };
}
