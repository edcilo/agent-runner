import type { Octokit } from "octokit";
import type { RepoRef } from "./issues.js";
import { parseMeta } from "./meta.js";
import { AGENT_COMMENT_MARKER } from "./task.js";
import { repoMessages } from "../orchestrator/messages.js";

export interface ReviewComment {
  author: string;
  body: string;
  /** Cuándo se publicó: un comentario de una revisión pendiente se fecha al enviarse la revisión. */
  createdAt: string;
  /** Última edición, si la hubo. */
  editedAt?: string;
}

/** Marca de un comentario "Revisión atendida": hasta qué actividad de la revisión recibió el agente. */
export interface ReviewAddressedMark {
  author: string;
  at: string;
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
  /** Marcas de las pasadas que atendieron la revisión (Fase 8). */
  addressed: ReviewAddressedMark[];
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
        reviews(first: ${PAGE}) { totalCount nodes { author { login } state body submittedAt lastEditedAt } }
        reviewThreads(first: ${PAGE}) {
          totalCount
          nodes {
            isResolved isOutdated path line originalLine startLine
            comments(first: ${PAGE}) {
              totalCount
              nodes { author { login } state body createdAt publishedAt lastEditedAt }
            }
          }
        }
        comments(first: ${PAGE}) { totalCount nodes { author { login } body createdAt publishedAt lastEditedAt } }
      }
    }
  }
`;

interface Connection<T> {
  totalCount: number;
  nodes: T[];
}

type Author = { login: string } | null;

/** Fechas de un comentario; `publishedAt` es nulo mientras está pendiente. */
interface CommentDates {
  createdAt: string;
  publishedAt?: string | null;
  lastEditedAt?: string | null;
}

export interface ReviewResponse {
  repository: {
    pullRequest: {
      reviews: Connection<{
        author: Author;
        state: string;
        body: string;
        submittedAt: string | null;
        lastEditedAt?: string | null;
      }>;
      reviewThreads: Connection<{
        isResolved: boolean;
        isOutdated: boolean;
        path: string;
        line: number | null;
        originalLine: number | null;
        startLine: number | null;
        comments: Connection<{ author: Author; state?: string; body: string } & CommentDates>;
      }>;
      comments: Connection<{ author: Author; body: string } & CommentDates>;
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
 * sí ve), las revisiones sin texto (una respuesta en un hilo crea una) y los comentarios del orquestador,
 * de los que solo conserva las marcas de "Revisión atendida".
 */
export function parseReviewResponse(data: ReviewResponse): PullRequestReview {
  const pr = data.repository?.pullRequest;
  if (!pr) throw new Error(repoMessages().errors.noPr);

  const reviews = pr.reviews.nodes
    .filter((review) => review.state !== "PENDING" && review.body.trim() !== "")
    .map((review) => toComment(review.author, review.body, review.submittedAt ?? "", review.lastEditedAt));

  const threads = pr.reviewThreads.nodes.flatMap((thread): ReviewThread[] => {
    const comments = thread.comments.nodes
      .filter((comment) => comment.state !== "PENDING")
      .map((comment) => fromDates(comment.author, comment.body, comment));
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
    .map((comment) => fromDates(comment.author, comment.body, comment));

  const addressed = pr.comments.nodes.flatMap((comment): ReviewAddressedMark[] => {
    if (!comment.body.includes(AGENT_COMMENT_MARKER)) return [];
    const meta = parseMeta(comment.body);
    return meta?.kind === "review_addressed" && meta.reviewedAt
      ? [{ author: comment.author?.login ?? "", at: meta.reviewedAt }]
      : [];
  });

  const truncated = [pr.reviews, pr.reviewThreads, pr.comments, ...pr.reviewThreads.nodes.map((t) => t.comments)].some(
    (connection) => connection.totalCount > connection.nodes.length,
  );

  return {
    reviews: byDate(reviews),
    threads: [...threads].sort((a, b) => compareDates(a.comments[0]!, b.comments[0]!)),
    comments: byDate(comments),
    addressed,
    truncated,
  };
}

/**
 * Solo lo escrito por usuarios permitidos: igual que en el issue, un comentario del PR es entrada del
 * prompt. Un hilo sin comentarios permitidos se descarta. Las marcas de atendida, igual: una ajena no
 * puede frenar una pasada.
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
    addressed: review.addressed.filter((mark) => allowlist.includes(mark.author)),
    truncated: review.truncated,
  };
}

export function hasReviewFeedback({ reviews, threads, comments }: PullRequestReview): boolean {
  return reviews.length > 0 || threads.length > 0 || comments.length > 0;
}

/** Fecha de la actividad más reciente de la revisión (publicación o edición); sin actividad, `undefined`. */
export function lastActivityAt({ reviews, threads, comments }: PullRequestReview): string | undefined {
  const all = [...reviews, ...threads.flatMap((thread) => thread.comments), ...comments];
  return latest(all.map((comment) => latest([comment.createdAt, comment.editedAt])));
}

/**
 * Hay algo que el agente aún no recibió: actividad posterior a la última marca de "atendida" (Fase 8).
 * Sin marca, cualquier actividad cuenta. Las fechas son ISO de GitHub, comparables como texto.
 */
export function hasNewActivity(review: PullRequestReview): boolean {
  const activity = lastActivityAt(review);
  if (activity === undefined) return false;
  const addressed = latest(review.addressed.map((mark) => mark.at));
  return addressed === undefined || activity > addressed;
}

function latest(dates: (string | null | undefined)[]): string | undefined {
  return dates.reduce<string | undefined>((max, date) => (date && (max === undefined || date > max) ? date : max), undefined);
}

function toComment(author: Author, body: string, createdAt: string, editedAt?: string | null): ReviewComment {
  return { author: author?.login ?? "", body, createdAt, ...(editedAt ? { editedAt } : {}) };
}

function fromDates(author: Author, body: string, { createdAt, publishedAt, lastEditedAt }: CommentDates): ReviewComment {
  return toComment(author, body, publishedAt ?? createdAt, lastEditedAt);
}

function byDate(comments: ReviewComment[]): ReviewComment[] {
  return [...comments].sort(compareDates);
}

function compareDates(a: ReviewComment, b: ReviewComment): number {
  return a.createdAt.localeCompare(b.createdAt);
}
