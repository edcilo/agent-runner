import { allowedReview, hasReviewFeedback, type PullRequestReview, type ReviewComment, type ReviewThread } from "../github/pr-review.js";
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

/** Rama y PR que el agente dejó en una ejecución anterior de la misma tarea, con la revisión del PR. */
export interface PreviousWork {
  branchUrl?: string;
  prUrl?: string;
  prNumber?: number;
  review?: PullRequestReview;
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
    parts.push(`## Comentarios\n\n${renderComments(comments)}`);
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

  const review = previous.review && allowedReview(previous.review, allowlist);
  if (review && hasReviewFeedback(review)) parts.push(renderReview(review, previous.prUrl));

  return `${parts.join("\n\n")}\n`;
}

/**
 * Todo el historial de revisión del PR (D3 de la Fase 7). Los hilos llevan su ubicación y estado para que
 * el agente no rehaga lo resuelto; responde en la descripción del PR, no en los hilos (D4).
 */
function renderReview(review: PullRequestReview, prUrl: string | undefined): string {
  const parts = [
    "## Revisión del PR\n\n" +
      "Comentarios de la revisión del pull request, en orden cronológico. Atiende lo pendiente: los hilos " +
      "**resueltos** ya están atendidos y no debes rehacerlos; un hilo **desactualizado** se refiere a código que " +
      "cambió después del comentario, así que comprueba si sigue aplicando. Si no estás de acuerdo con un " +
      "comentario o no puedes atenderlo, no lo fuerces: explícalo. En la descripción del PR agrega qué atendiste en " +
      "esta pasada y qué no, con el motivo. No respondas en los hilos ni en la conversación del PR.",
  ];
  if (review.truncated) {
    parts.push(`> Hay más comentarios en ${prUrl ?? "el PR"} de los que caben aquí; revisa el PR completo con \`gh pr view --comments\`.`);
  }
  if (review.reviews.length > 0) parts.push(`### Revisiones\n\n${renderComments(review.reviews)}`);
  if (review.threads.length > 0) {
    parts.push(`### Comentarios de línea\n\n${review.threads.map(renderThread).join("\n\n")}`);
  }
  if (review.comments.length > 0) parts.push(`### Conversación del PR\n\n${renderComments(review.comments)}`);
  return parts.join("\n\n");
}

function renderThread(thread: ReviewThread): string {
  const where =
    thread.line === undefined
      ? `\`${thread.path}\` (archivo)`
      : thread.startLine !== undefined
        ? `\`${thread.path}\`, líneas ${thread.startLine}–${thread.line}`
        : `\`${thread.path}\`, línea ${thread.line}`;
  const status = [thread.resolved ? "resuelto" : "pendiente", ...(thread.outdated ? ["desactualizado"] : [])];
  return `#### ${where} · ${status.join(" · ")}\n\n${renderComments(thread.comments)}`;
}

function renderComments(comments: readonly ReviewComment[]): string {
  return comments.map((c) => `**@${c.author}** (${c.createdAt}):\n\n${c.body}`).join("\n\n---\n\n");
}
