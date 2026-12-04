import { allowedReview, hasReviewFeedback, type PullRequestReview, type ReviewComment, type ReviewThread } from "../github/pr-review.js";
import type { Task, TaskSections } from "../github/task.js";
import { taskMessages } from "./task-messages.js";

/** Secciones en el orden del Issue Form, con su encabezado en el idioma del repo. */
export function sectionTitles(): [keyof TaskSections, string][] {
  return Object.entries(taskMessages().headings) as [keyof TaskSections, string][];
}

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
  const m = taskMessages().taskFile;
  const parts = [m.title(task.number, task.title), `Issue: ${task.url}`];

  for (const [key, title] of sectionTitles()) {
    const content = task.sections[key];
    if (content) parts.push(`## ${title}\n\n${content}`);
  }

  const comments = task.comments.filter((comment) => allowlist.includes(comment.author));
  if (comments.length > 0) {
    parts.push(`## ${m.comments}\n\n${renderComments(comments)}`);
  }

  if (previous.branchUrl || previous.prUrl) {
    const links = [
      ...(previous.branchUrl ? [`- ${m.branch}: ${previous.branchUrl}`] : []),
      ...(previous.prUrl ? [`- Pull request: ${previous.prUrl}`] : []),
    ];
    parts.push(`## ${m.rerunTitle}\n\n${m.rerun(links.join("\n"))}`);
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
  const m = taskMessages().taskFile;
  const parts = [m.review];
  if (review.truncated) parts.push(m.truncated(prUrl ?? m.thePr));
  if (review.reviews.length > 0) parts.push(`### ${m.reviews}\n\n${renderComments(review.reviews)}`);
  if (review.threads.length > 0) {
    parts.push(`### ${m.lineComments}\n\n${review.threads.map(renderThread).join("\n\n")}`);
  }
  if (review.comments.length > 0) parts.push(`### ${m.conversation}\n\n${renderComments(review.comments)}`);
  return parts.join("\n\n");
}

function renderThread(thread: ReviewThread): string {
  const m = taskMessages().taskFile;
  const where =
    thread.line === undefined
      ? `\`${thread.path}\` ${m.file}`
      : thread.startLine !== undefined
        ? `\`${thread.path}\`, ${m.lines(thread.startLine, thread.line)}`
        : `\`${thread.path}\`, ${m.line(thread.line)}`;
  const status = [thread.resolved ? m.resolved : m.pending, ...(thread.outdated ? [m.outdated] : [])];
  return `#### ${where} · ${status.join(" · ")}\n\n${renderComments(thread.comments)}`;
}

function renderComments(comments: readonly ReviewComment[]): string {
  return comments.map((c) => `**@${c.author}** (${c.createdAt}):\n\n${c.body}`).join("\n\n---\n\n");
}
