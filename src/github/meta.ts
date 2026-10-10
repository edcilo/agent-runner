/** Metadatos invisibles en los comentarios del orquestador (p. ej. para reintentos). */
export interface CommentMeta {
  kind: string;
  /** Momento (ms) a partir del cual se puede reintentar. */
  retryAt?: number;
  attempt?: number;
}

const META = /<!-- agent-runner:meta (\{.*?\}) -->/;

export function metaComment(meta: CommentMeta): string {
  return `<!-- agent-runner:meta ${JSON.stringify(meta)} -->`;
}

export function parseMeta(body: string): CommentMeta | undefined {
  const json = META.exec(body)?.[1];
  if (!json) return undefined;
  try {
    const value = JSON.parse(json) as Partial<CommentMeta>;
    return typeof value.kind === "string" ? (value as CommentMeta) : undefined;
  } catch {
    return undefined;
  }
}
