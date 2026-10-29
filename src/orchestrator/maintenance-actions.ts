import { commentTemplates } from "../github/comments.js";
import { labelNames } from "../github/issues.js";
import { applyAgentState } from "../github/labels.js";
import type { MaintenanceGithub } from "./maintain.js";
import type { RecoverDeps } from "./recover.js";
import type { AutoRetryKind } from "./usage-limit.js";

const RETRY_COMMENTS = {
  usage_limit: { retry: commentTemplates.usageLimitRetry, exhausted: commentTemplates.usageLimitExhausted },
  busy: { retry: commentTemplates.busyRetry, exhausted: commentTemplates.busyExhausted },
  docker_login: { retry: commentTemplates.dockerLoginRetry, exhausted: commentTemplates.dockerLoginExhausted },
} satisfies Record<AutoRetryKind, unknown>;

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
      await deps.comments.createComment(issue, RETRY_COMMENTS[kind].retry(run, attempt, max));
      await deps.board.moveIssue(issue, "ready");
      const current = labelNames(await deps.issues.getIssue(issue));
      await applyAgentState(deps.labels, issue, current, "ready", labels);
    },
    async markRetriesExhausted(issue, kind, max) {
      await deps.comments.createComment(issue, RETRY_COMMENTS[kind].exhausted(run, max));
    },
  };
}
