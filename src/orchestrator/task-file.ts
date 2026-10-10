import type { Task, TaskSections } from "../github/task.js";

export const SECTION_TITLES: [keyof TaskSections, string][] = [
  ["objective", "Objetivo"],
  ["context", "Contexto"],
  ["acceptanceCriteria", "Criterios de aceptación"],
  ["files", "Archivos o módulos implicados"],
  ["constraints", "Restricciones"],
  ["verification", "Cómo verificar"],
];

/**
 * Genera el TASK.md que lee el agente. Solo incluye comentarios de usuarios
 * permitidos: igual que el cuerpo del issue, un comentario es entrada del prompt.
 */
export function renderTaskFile(task: Task, allowlist: readonly string[]): string {
  const parts = [`# Tarea #${task.number}: ${task.title}`, `Issue: ${task.url}`];

  for (const [key, title] of SECTION_TITLES) {
    const content = task.sections[key];
    if (content) parts.push(`## ${title}\n\n${content}`);
  }

  const comments = task.comments.filter((comment) => allowlist.includes(comment.author));
  if (comments.length > 0) {
    const rendered = comments.map((c) => `**@${c.author}** (${c.createdAt}):\n\n${c.body}`);
    parts.push(`## Comentarios\n\n${rendered.join("\n\n---\n\n")}`);
  }

  return `${parts.join("\n\n")}\n`;
}
