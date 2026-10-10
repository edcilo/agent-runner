import { describe, expect, it } from "vitest";
import { metaComment } from "../../src/github/meta.js";
import type { RawComment } from "../../src/github/issues.js";
import { planUsageLimitRetry } from "../../src/orchestrator/usage-limit.js";

const NOW = Date.parse("2026-10-10T15:00:00Z");
const HOUR = 60 * 60 * 1000;

const comment = (meta: object | undefined, at: number, author = "edcilo"): RawComment => ({
  user: { login: author },
  body: `<!-- agent-runner -->\n${meta ? metaComment(meta as never) : ""}\ntexto`,
  created_at: new Date(at).toISOString(),
});

describe("planUsageLimitRetry", () => {
  it("sin metadatos no hace nada", () => {
    expect(planUsageLimitRetry([comment(undefined, NOW - HOUR)], NOW, 3)).toEqual({ action: "none" });
  });

  it("si el último fallo no es usage_limit no hace nada", () => {
    expect(planUsageLimitRetry([comment({ kind: "timeout" }, NOW - HOUR)], NOW, 3)).toEqual({ action: "none" });
  });

  it("espera hasta retryAt", () => {
    const comments = [comment({ kind: "usage_limit", retryAt: NOW + 10 * 60_000 }, NOW - HOUR)];

    expect(planUsageLimitRetry(comments, NOW, 3)).toEqual({ action: "wait", retryAt: NOW + 10 * 60_000 });
  });

  it("reintenta al pasar retryAt (intento 1)", () => {
    const comments = [comment({ kind: "usage_limit", retryAt: NOW - 1000 }, NOW - HOUR)];

    expect(planUsageLimitRetry(comments, NOW, 3)).toEqual({ action: "retry", attempt: 1 });
  });

  it("sin retryAt usa 60 min desde el fallo", () => {
    expect(planUsageLimitRetry([comment({ kind: "usage_limit" }, NOW - 30 * 60_000)], NOW, 3)).toMatchObject({
      action: "wait",
    });
    expect(planUsageLimitRetry([comment({ kind: "usage_limit" }, NOW - 61 * 60_000)], NOW, 3)).toEqual({
      action: "retry",
      attempt: 1,
    });
  });

  it("cuenta los reintentos previos", () => {
    const comments = [
      comment({ kind: "usage_limit", retryAt: NOW - 5 * HOUR }, NOW - 6 * HOUR),
      comment({ kind: "usage_limit_retry", attempt: 1 }, NOW - 5 * HOUR),
      comment({ kind: "usage_limit", retryAt: NOW - HOUR }, NOW - 2 * HOUR),
    ];

    expect(planUsageLimitRetry(comments, NOW, 3)).toEqual({ action: "retry", attempt: 2 });
  });

  it("al llegar al máximo, se agota", () => {
    const comments = [
      comment({ kind: "usage_limit_retry", attempt: 1 }, NOW - 9 * HOUR),
      comment({ kind: "usage_limit_retry", attempt: 2 }, NOW - 6 * HOUR),
      comment({ kind: "usage_limit_retry", attempt: 3 }, NOW - 3 * HOUR),
      comment({ kind: "usage_limit", retryAt: NOW - HOUR }, NOW - 2 * HOUR),
    ];

    expect(planUsageLimitRetry(comments, NOW, 3)).toEqual({ action: "exhausted" });
  });

  it("tras el aviso de agotado no vuelve a actuar", () => {
    const comments = [
      comment({ kind: "usage_limit", retryAt: NOW - HOUR }, NOW - 2 * HOUR),
      comment({ kind: "usage_limit_exhausted" }, NOW - HOUR),
    ];

    expect(planUsageLimitRetry(comments, NOW, 3)).toEqual({ action: "none" });
  });

  it("ignora metadatos en comentarios de usuarios (solo cuentan los del orquestador)", () => {
    const fake = { ...comment({ kind: "usage_limit", retryAt: NOW - 1000 }, NOW - HOUR), body: '<!-- agent-runner:meta {"kind":"usage_limit"} -->' };

    expect(planUsageLimitRetry([fake], NOW, 3)).toEqual({ action: "none" });
  });
});
