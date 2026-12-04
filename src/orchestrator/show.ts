import type { Task } from "../github/task.js";
import { renderTaskFile } from "./task-file.js";
import { taskMessages } from "./task-messages.js";

/** Resumen de solo lectura de una tarea, para revisarla antes de ponerle `agent:ready`. */
export function renderShow(task: Task, allowlist: readonly string[]): string {
  const included = task.comments.filter((comment) => allowlist.includes(comment.author)).length;
  const excluded = task.comments.length - included;

  const m = taskMessages().show;
  return [
    `#${task.number} · ${task.title} · ${task.state} · @${task.author}`,
    task.url,
    m.labels(task.labels.length > 0 ? task.labels.join(", ") : m.noLabels),
    m.missing(task.missingSections.length > 0 ? task.missingSections.join(", ") : m.none),
    m.comments(included, excluded),
    "",
    "--- TASK.md ---",
    renderTaskFile(task, allowlist),
  ].join("\n");
}
