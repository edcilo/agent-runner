import type { Task, TaskComment } from "../github/task.js";
import { SECTION_TITLES } from "./task-file.js";

/** Qué cambió en la tarea mientras el agente trabajaba. */
export interface TaskChanges {
  title: boolean;
  /** Encabezados de las secciones modificadas, agregadas o vaciadas. */
  sections: string[];
  /** Comentarios nuevos o editados de usuarios permitidos. */
  comments: number;
}

/**
 * Compara la tarea que recibió el agente con la actual (D2). Solo cuentan el título, las
 * secciones del Issue Form y los comentarios de usuarios permitidos (los del orquestador ya
 * vienen excluidos por `fetchTask`). Devuelve undefined si no hay cambios.
 */
export function detectTaskChanges(
  before: Task,
  after: Task,
  allowlist: readonly string[],
): TaskChanges | undefined {
  const title = before.title !== after.title;
  const sections = SECTION_TITLES.filter(([key]) => before.sections[key] !== after.sections[key]).map(
    ([, heading]) => heading,
  );

  const previous = new Map(allowed(before.comments, allowlist).map((c) => [commentKey(c), c.body]));
  const comments = allowed(after.comments, allowlist).filter((c) => previous.get(commentKey(c)) !== c.body).length;

  return title || sections.length > 0 || comments > 0 ? { title, sections, comments } : undefined;
}

export function describeChanges({ title, sections, comments }: TaskChanges): string {
  const parts = [...(title ? ["título"] : []), ...sections];
  if (comments > 0) {
    parts.push(comments === 1 ? "1 comentario nuevo o editado" : `${comments} comentarios nuevos o editados`);
  }
  return parts.join(" · ");
}

function allowed(comments: TaskComment[], allowlist: readonly string[]): TaskComment[] {
  return comments.filter((comment) => allowlist.includes(comment.author));
}

/** Un comentario se identifica por autor y fecha de creación; si cambia su texto, fue editado. */
function commentKey({ author, createdAt }: TaskComment): string {
  return `${author}\u0000${createdAt}`;
}
