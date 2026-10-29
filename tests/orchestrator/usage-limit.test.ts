import { describe, expect, it } from "vitest";
import { metaComment } from "../../src/github/meta.js";
import type { RawComment } from "../../src/github/issues.js";
import { planAutoRetry } from "../../src/orchestrator/usage-limit.js";

const NOW = Date.parse("2026-10-10T15:00:00Z");
const HOUR = 60 * 60 * 1000;

const comment = (meta: object | undefined, at: number, author = "edcilo"): RawComment => ({
  user: { login: author },
  body: `<!-- agent-runner -->\n${meta ? metaComment(meta as never) : ""}\ntexto`,
  created_at: new Date(at).toISOString(),
});

describe("planAutoRetry: busy", () => {
  it("reintenta en el siguiente mantenimiento, sin esperar", () => {
    expect(planAutoRetry([comment({ kind: "busy" }, NOW - 60_000)], NOW, 3)).toEqual({
      action: "retry",
      kind: "busy",
      attempt: 1,
    });
  });

  it("cuenta sus reintentos aparte de los del límite de uso", () => {
    const comments = [
      comment({ kind: "usage_limit_retry", attempt: 1 }, NOW - 5 * HOUR),
      comment({ kind: "busy_retry", attempt: 1 }, NOW - 3 * HOUR),
      comment({ kind: "busy" }, NOW - HOUR),
    ];

    expect(planAutoRetry(comments, NOW, 3)).toEqual({ action: "retry", kind: "busy", attempt: 2 });
    expect(planAutoRetry(comments, NOW, 1)).toEqual({ action: "exhausted", kind: "busy" });
  });

  it("tras el aviso de agotado no vuelve a actuar", () => {
    const comments = [comment({ kind: "busy" }, NOW - 2 * HOUR), comment({ kind: "busy_exhausted" }, NOW - HOUR)];

    expect(planAutoRetry(comments, NOW, 3)).toEqual({ action: "none" });
  });
});

describe("planAutoRetry: docker_login (Fase 9)", () => {
  it("reintenta sin esperar y cuenta sus reintentos aparte", () => {
    expect(planAutoRetry([comment({ kind: "docker_login" }, NOW - HOUR)], NOW, 3)).toEqual({
      action: "retry",
      kind: "docker_login",
      attempt: 1,
    });

    const comments = [
      comment({ kind: "busy_retry", attempt: 1 }, NOW - 5 * HOUR),
      comment({ kind: "docker_login_retry", attempt: 1 }, NOW - 3 * HOUR),
      comment({ kind: "docker_login" }, NOW - HOUR),
    ];
    expect(planAutoRetry(comments, NOW, 3)).toEqual({ action: "retry", kind: "docker_login", attempt: 2 });
    expect(planAutoRetry(comments, NOW, 1)).toEqual({ action: "exhausted", kind: "docker_login" });
  });
});

describe("planAutoRetry", () => {
  it("sin metadatos no hace nada", () => {
    expect(planAutoRetry([comment(undefined, NOW - HOUR)], NOW, 3)).toEqual({ action: "none" });
  });

  it("si el último fallo no es usage_limit no hace nada", () => {
    expect(planAutoRetry([comment({ kind: "timeout" }, NOW - HOUR)], NOW, 3)).toEqual({ action: "none" });
  });

  it("espera hasta retryAt", () => {
    const comments = [comment({ kind: "usage_limit", retryAt: NOW + 10 * 60_000 }, NOW - HOUR)];

    expect(planAutoRetry(comments, NOW, 3)).toEqual({ action: "wait", kind: "usage_limit", retryAt: NOW + 10 * 60_000 });
  });

  it("reintenta al pasar retryAt (intento 1)", () => {
    const comments = [comment({ kind: "usage_limit", retryAt: NOW - 1000 }, NOW - HOUR)];

    expect(planAutoRetry(comments, NOW, 3)).toEqual({ action: "retry", kind: "usage_limit", attempt: 1 });
  });

  it("sin retryAt usa 60 min desde el fallo", () => {
    expect(planAutoRetry([comment({ kind: "usage_limit" }, NOW - 30 * 60_000)], NOW, 3)).toMatchObject({
      action: "wait",
    });
    expect(planAutoRetry([comment({ kind: "usage_limit" }, NOW - 61 * 60_000)], NOW, 3)).toEqual({
      action: "retry",
      kind: "usage_limit",
      attempt: 1,
    });
  });

  it("cuenta los reintentos previos", () => {
    const comments = [
      comment({ kind: "usage_limit", retryAt: NOW - 5 * HOUR }, NOW - 6 * HOUR),
      comment({ kind: "usage_limit_retry", attempt: 1 }, NOW - 5 * HOUR),
      comment({ kind: "usage_limit", retryAt: NOW - HOUR }, NOW - 2 * HOUR),
    ];

    expect(planAutoRetry(comments, NOW, 3)).toEqual({ action: "retry", kind: "usage_limit", attempt: 2 });
  });

  it("al llegar al máximo, se agota", () => {
    const comments = [
      comment({ kind: "usage_limit_retry", attempt: 1 }, NOW - 9 * HOUR),
      comment({ kind: "usage_limit_retry", attempt: 2 }, NOW - 6 * HOUR),
      comment({ kind: "usage_limit_retry", attempt: 3 }, NOW - 3 * HOUR),
      comment({ kind: "usage_limit", retryAt: NOW - HOUR }, NOW - 2 * HOUR),
    ];

    expect(planAutoRetry(comments, NOW, 3)).toEqual({ action: "exhausted", kind: "usage_limit" });
  });

  it("tras el aviso de agotado no vuelve a actuar", () => {
    const comments = [
      comment({ kind: "usage_limit", retryAt: NOW - HOUR }, NOW - 2 * HOUR),
      comment({ kind: "usage_limit_exhausted" }, NOW - HOUR),
    ];

    expect(planAutoRetry(comments, NOW, 3)).toEqual({ action: "none" });
  });

  it("ignora metadatos en comentarios de usuarios (solo cuentan los del orquestador)", () => {
    const fake = { ...comment({ kind: "usage_limit", retryAt: NOW - 1000 }, NOW - HOUR), body: '<!-- agent-runner:meta {"kind":"usage_limit"} -->' };

    expect(planAutoRetry([fake], NOW, 3)).toEqual({ action: "none" });
  });
});
