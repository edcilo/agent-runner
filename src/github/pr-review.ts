import type { Octokit } from "octokit";
import type { RepoRef } from "./issues.js";
import { AGENT_COMMENT_MARKER } from "./task.js";

export interface ReviewComment {
  author: string;
  body: string;
  createdAt: string;
}

/** Hilo de comentarios de línea de una revisión. */
export interface ReviewThread {
  path: string;
  /** Línea del comentario; en un hilo desactualizado, la original. Sin valor, comenta el archivo. */
  line?: number;
  /** Primera línea, solo si el comentario abarca un rango. */
  startLine?: number;
  resolved: boolean;
  /** El código comentado cambió desde el comentario. */
  outdated: boolean;
  comments: ReviewComment[];
}

/** Revisión de un PR: texto de las revisiones, hilos de línea y conversación, en orden cronológico. */
export interface PullRequestReview {
  reviews: ReviewComment[];
  threads: ReviewThread[];
  comments: ReviewComment[];
  /** Alguna lista superó el límite de la consulta: hay más comentarios en el PR. */
  truncated: boolean;
}

export interface PullRequestReviewReader {
  read(prNumber: number): Promise<PullRequestReview>;
}

/** Elementos por lista; con revisiones normales no se alcanza (ver `truncated`). */
const PAGE = 100;

const REVIEW_QUERY = /* GraphQL */ `
  query ($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) {
      pullRequest(number: $number) {
        reviews(first: ${PAGE}) { totalCount nodes { author { login } state body submittedAt } }
        reviewThreads(first: ${PAGE}) {
          totalCount
          nodes {
            isResolved isOutdated path line originalLine startLine
            comments(first: ${PAGE}) { totalCount nodes { author { login } state body createdAt } }
          }
        }
        comments(first: ${PAGE}) { totalCount nodes { author { login } body createdAt } }
      }
    }
  }
`;

interface Connection<T> {
  totalCount: number;
  nodes: T[];
}

type Author = { login: string } | null;

export interface ReviewResponse {
  repository: {
    pullRequest: {
      reviews: Connection<{ author: Author; state: string; body: string; submittedAt: string | null }>;
      reviewThreads: Connection<{
        isResolved: boolean;
        isOutdated: boolean;
        path: string;
        line: number | null;
        originalLine: number | null;
        startLine: number | null;
        comments: Connection<{ author: Author; state?: string; body: string; createdAt: string }>;
      }>;
      comments: Connection<{ author: Author; body: string; createdAt: string }>;
    } | null;
  } | null;
}

export function createPullRequestReviewReader(octokit: Octokit, { owner, repo }: RepoRef): PullRequestReviewReader {
  return {
    async read(number) {
      return parseReviewResponse(await octokit.graphql<ReviewResponse>(REVIEW_QUERY, { owner, repo, number }));
    },
  };
}

/**
 * Convierte la respuesta de la API. Descarta lo pendiente (borradores sin enviar, que el dueño del token
 * sí ve), las revisiones sin texto (una respuesta en un hilo crea una) y los comentarios del orquestador.
 */
export function parseReviewResponse(data: ReviewResponse): PullRequestReview {
  const pr = data.repository?.pullRequest;
  if (!pr) throw new Error("No se encontró el pull request");

  const reviews = pr.reviews.nodes
    .filter((review) => review.state !== "PENDING" && review.body.trim() !== "")
    .map((review) => toComment(review.author, review.body, review.submittedAt ?? ""));

  const threads = pr.reviewThreads.nodes.flatMap((thread): ReviewThread[] => {
    const comments = thread.comments.nodes
      .filter((comment) => comment.state !== "PENDING")
      .map((comment) => toComment(comment.author, comment.body, comment.createdAt));
    if (comments.length === 0) return [];
    const line = thread.line ?? thread.originalLine ?? undefined;
    const startLine = thread.startLine !== null && thread.startLine !== line ? thread.startLine : undefined;
    return [
      {
        path: thread.path,
        ...(line !== undefined ? { line } : {}),
        ...(startLine !== undefined ? { startLine } : {}),
        resolved: thread.isResolved,
        outdated: thread.isOutdated,
        comments,
      },
    ];
  });

  const comments = pr.comments.nodes
    .filter((comment) => !comment.body.includes(AGENT_COMMENT_MARKER))
    .map((comment) => toComment(comment.author, comment.body, comment.createdAt));

  const truncated = [pr.reviews, pr.reviewThreads, pr.comments, ...pr.reviewThreads.nodes.map((t) => t.comments)].some(
    (connection) => connection.totalCount > connection.nodes.length,
  );

  return {
    reviews: byDate(reviews),
    threads: [...threads].sort((a, b) => compareDates(a.comments[0]!, b.comments[0]!)),
    comments: byDate(comments),
    truncated,
  };
}

/**
 * Solo lo escrito por usuarios permitidos: igual que en el issue, un comentario del PR es entrada del
 * prompt. Un hilo sin comentarios permitidos se descarta.
 */
export function allowedReview(review: PullRequestReview, allowlist: readonly string[]): PullRequestReview {
  const allowed = (comments: ReviewComment[]) => comments.filter((comment) => allowlist.includes(comment.author));
  return {
    reviews: allowed(review.reviews),
    threads: review.threads.flatMap((thread) => {
      const comments = allowed(thread.comments);
      return comments.length > 0 ? [{ ...thread, comments }] : [];
    }),
    comments: allowed(review.comments),
    truncated: review.truncated,
  };
}

export function hasReviewFeedback({ reviews, threads, comments }: PullRequestReview): boolean {
  return reviews.length > 0 || threads.length > 0 || comments.length > 0;
}

function toComment(author: Author, body: string, createdAt: string): ReviewComment {
  return { author: author?.login ?? "", body, createdAt };
}

function byDate(comments: ReviewComment[]): ReviewComment[] {
  return [...comments].sort(compareDates);
}

function compareDates(a: ReviewComment, b: ReviewComment): number {
  return a.createdAt.localeCompare(b.createdAt);
}
