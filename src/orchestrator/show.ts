import type { Task } from "../github/task.js";
import { renderTaskFile } from "./task-file.js";

/** Resumen de solo lectura de una tarea, para revisarla antes de ponerle `agent:ready`. */
export function renderShow(task: Task, allowlist: readonly string[]): string {
  const included = task.comments.filter((comment) => allowlist.includes(comment.author)).length;
  const excluded = task.comments.length - included;

  return [
    `#${task.number} · ${task.title} · ${task.state} · @${task.author}`,
    task.url,
    `Etiquetas: ${task.labels.length > 0 ? task.labels.join(", ") : "(ninguna)"}`,
    `Secciones faltantes: ${task.missingSections.length > 0 ? task.missingSections.join(", ") : "ninguna"}`,
    `Comentarios incluidos: ${included} · excluidos (usuario no permitido): ${excluded}`,
    "",
    "--- TASK.md ---",
    renderTaskFile(task, allowlist),
  ].join("\n");
}
