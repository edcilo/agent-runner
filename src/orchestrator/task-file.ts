import type { Task, TaskSections } from "../github/task.js";

export const SECTION_TITLES: [keyof TaskSections, string][] = [
  ["objective", "Objetivo"],
  ["context", "Contexto"],
  ["acceptanceCriteria", "Criterios de aceptación"],
  ["files", "Archivos o módulos implicados"],
  ["constraints", "Restricciones"],
  ["verification", "Cómo verificar"],
  ["targetBranch", "Rama destino"],
];

/** Rama y PR que el agente dejó en una ejecución anterior de la misma tarea. */
export interface PreviousWork {
  branchUrl?: string;
  prUrl?: string;
}

/**
 * Genera el TASK.md que lee el agente. Solo incluye comentarios de usuarios
 * permitidos: igual que el cuerpo del issue, un comentario es entrada del prompt.
 */
export function renderTaskFile(task: Task, allowlist: readonly string[], previous: PreviousWork = {}): string {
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

  if (previous.branchUrl || previous.prUrl) {
    const links = [
      ...(previous.branchUrl ? [`- Rama: ${previous.branchUrl}`] : []),
      ...(previous.prUrl ? [`- Pull request: ${previous.prUrl}`] : []),
    ];
    parts.push(
      `## Reejecución\n\nYa existe trabajo previo del agente para esta tarea:\n\n${links.join("\n")}\n\n` +
        "La tarea puede haber cambiado desde la ejecución anterior. Revisa la rama y el PR actuales, " +
        "actualízalos para que reflejen la versión vigente de esta tarea y no rehagas lo que ya cumple. " +
        "Si hay un PR, actualiza su descripción para explicar qué cambió en esta pasada.",
    );
  }

  return `${parts.join("\n\n")}\n`;
}
