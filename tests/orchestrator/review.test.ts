import { describe, expect, it, vi } from "vitest";
import { LABELS } from "../../src/config/config.js";
import type { PullRequestReview } from "../../src/github/pr-review.js";
import type { MergedPullRequest } from "../../src/github/pulls.js";
import { AGENT_COMMENT_MARKER } from "../../src/github/task.js";
import { requestReview, type ReviewDeps } from "../../src/orchestrator/review.js";

const REPO = "edcilo/agent-runner-e2e";

/** Revisión ya atendida: la marca cubre el último comentario. */
const addressedReview: PullRequestReview = {
  reviews: [],
  threads: [],
  comments: [{ author: "edcilo", body: "Renombra", createdAt: "2026-10-23T19:19:36Z" }],
  addressed: [{ author: "edcilo", at: "2026-10-23T19:19:36Z" }],
  truncated: false,
};

function setup(
  pr: Partial<MergedPullRequest> = {},
  issue: { state?: string; labels?: string[]; pull_request?: unknown; author?: string } = {},
  review: Partial<PullRequestReview> = {},
) {
  const comments: { number: number; body: string }[] = [];
  const calls: string[] = [];
  const logs: string[] = [];
  const deps: ReviewDeps = {
    repo: REPO,
    allowlist: ["edcilo"],
    labels: LABELS,
    pulls: {
      get: vi.fn(async (number: number) => ({
        number,
        url: `https://github.com/${REPO}/pull/${number}`,
        merged: false,
        open: true,
        labels: [LABELS.ready],
        base: "main",
        head: "agent/issue-12",
        headRepo: REPO,
        ...pr,
      })),
    },
    issues: {
      getIssue: vi.fn(async (number: number) => ({
        number,
        title: "x",
        html_url: `https://github.com/${REPO}/issues/${number}`,
        state: issue.state ?? "open",
        user: { login: issue.author ?? "edcilo" },
        labels: issue.labels ?? [LABELS.review],
        ...(issue.pull_request ? { pull_request: issue.pull_request } : {}),
      })),
    },
    labelGateway: {
      addLabels: vi.fn(async (number: number, labels: string[]) => void calls.push(`add #${number} ${labels.join(",")}`)),
      removeLabel: vi.fn(async (number: number, label: string) => void calls.push(`remove #${number} ${label}`)),
    },
    board: { moveIssue: vi.fn(async (number: number, status: string) => void calls.push(`board #${number} ${status}`)) },
    comments: {
      createComment: vi.fn(async (number: number, body: string) => {
        comments.push({ number, body });
        calls.push(`comment #${number}`);
      }),
    },
    reviews: {
      read: vi.fn(async () => ({ reviews: [], threads: [], comments: [], addressed: [], truncated: false, ...review })),
    },
    run: { url: "https://run/1", runner: "mac-agent" },
    log: (message) => void logs.push(message),
  };
  return { deps, comments, calls, logs };
}

describe("requestReview", () => {
  it("releva la revisión al issue: quita la etiqueta del PR, comenta y pone agent:ready", async () => {
    const { deps, comments, calls } = setup();

    await expect(requestReview(deps, 13, { sender: "edcilo" })).resolves.toEqual({
      outcome: "queued",
      issue: 12,
      state: "ready",
    });

    expect(calls).toEqual([
      "remove #13 agent:ready",
      "comment #13",
      "comment #12",
      "add #12 agent:ready",
      "remove #12 agent:review",
      "board #12 ready",
    ]);
    expect(comments[0]?.body).toContain(AGENT_COMMENT_MARKER);
    expect(comments[0]?.body).toContain("#12");
    expect(comments[1]?.body).toContain(AGENT_COMMENT_MARKER);
    expect(comments[1]?.body).toContain(`https://github.com/${REPO}/pull/13`);
  });

  it("si el agente está trabajando, pone agent:changed para reencolar al terminar", async () => {
    const { deps, comments, calls } = setup({}, { labels: [LABELS.working] });

    await expect(requestReview(deps, 13, { sender: "edcilo" })).resolves.toEqual({
      outcome: "queued",
      issue: 12,
      state: "changed",
    });

    expect(calls).toEqual(["remove #13 agent:ready", "comment #13", "comment #12", "add #12 agent:changed"]);
    expect(comments[1]?.body).toMatch(/al terminar/);
  });

  it("si el issue ya está en agent:ready, no vuelve a etiquetar (la ejecución en cola leerá la revisión)", async () => {
    const { deps, calls } = setup({}, { labels: [LABELS.ready] });

    await expect(requestReview(deps, 13, { sender: "edcilo" })).resolves.toMatchObject({ outcome: "queued", state: "ready" });
    expect(calls).toEqual(["remove #13 agent:ready", "comment #13", "comment #12", "board #12 ready"]);
  });

  it.each([
    ["sender-not-allowed", {}, {}, "mallory"],
    ["not-open", { open: false }, {}, "edcilo"],
    ["not-agent-branch", { head: "feature/x" }, {}, "edcilo"],
    ["not-agent-branch", { headRepo: "intruso/agent-runner-e2e" }, {}, "edcilo"],
    ["label-missing", { labels: [] as string[] }, {}, "edcilo"],
  ] as const)("omite sin tocar nada: %s", async (reason, pr, issue, sender) => {
    const { deps, calls } = setup(pr, issue);

    await expect(requestReview(deps, 13, { sender })).resolves.toEqual({ outcome: "skipped", reason });
    expect(calls).toEqual([]);
  });

  it("omite si el número de la rama es un PR o el autor del issue no está permitido", async () => {
    for (const [issue, reason] of [
      [{ pull_request: {} }, "not-an-issue"],
      [{ author: "mallory" }, "author-not-allowed"],
    ] as const) {
      const { deps, calls } = setup({}, issue);
      await expect(requestReview(deps, 13, { sender: "edcilo" })).resolves.toEqual({ outcome: "skipped", reason, issue: 12 });
      expect(calls).toEqual([]);
    }
  });

  it("con el issue cerrado, quita la etiqueta del PR y explica en el PR por qué no se ejecuta", async () => {
    const { deps, comments, calls } = setup({}, { state: "closed" });

    await expect(requestReview(deps, 13, { sender: "edcilo" })).resolves.toEqual({
      outcome: "skipped",
      reason: "issue-closed",
      issue: 12,
    });
    expect(calls).toEqual(["remove #13 agent:ready", "comment #13"]);
    expect(comments[0]?.body).toMatch(/está cerrada/);
  });

  describe("sin actividad nueva desde la última pasada atendida (Fase 8)", () => {
    it("quita la etiqueta del PR, lo explica en el PR y no toca el issue", async () => {
      const { deps, comments, calls } = setup({}, {}, addressedReview);

      await expect(requestReview(deps, 13, { sender: "edcilo" })).resolves.toEqual({
        outcome: "skipped",
        reason: "no-new-feedback",
        issue: 12,
      });
      expect(deps.reviews.read).toHaveBeenCalledWith(13);
      expect(calls).toEqual(["remove #13 agent:ready", "comment #13"]);
      expect(comments[0]?.body).toContain(AGENT_COMMENT_MARKER);
      expect(comments[0]?.body).toMatch(/Sin comentarios nuevos/);
      expect(comments[0]?.body).toContain("#12");
      expect(comments[0]?.body).toContain("2026-10-23T19:19:36Z");
    });

    it("con un comentario o una edición posterior a la marca, releva como siempre", async () => {
      for (const later of [
        { comments: [...addressedReview.comments, { author: "edcilo", body: "Otra", createdAt: "2026-10-23T19:30:00Z" }] },
        { comments: [{ ...addressedReview.comments[0]!, editedAt: "2026-10-23T19:30:00Z" }] },
      ]) {
        const { deps } = setup({}, {}, { ...addressedReview, ...later });
        await expect(requestReview(deps, 13, { sender: "edcilo" })).resolves.toMatchObject({ outcome: "queued", state: "ready" });
      }
    });

    it("sin marca previa releva aunque no haya comentarios, y una marca ajena no cuenta", async () => {
      for (const review of [{}, { ...addressedReview, addressed: [{ author: "mallory", at: "2026-10-23T23:59:59Z" }] }]) {
        const { deps } = setup({}, {}, review);
        await expect(requestReview(deps, 13, { sender: "edcilo" })).resolves.toMatchObject({ outcome: "queued", state: "ready" });
      }
    });

    it("con el agente trabajando no lee la revisión: pone agent:changed como siempre", async () => {
      const { deps } = setup({}, { labels: [LABELS.working] }, addressedReview);

      await expect(requestReview(deps, 13, { sender: "edcilo" })).resolves.toMatchObject({ outcome: "queued", state: "changed" });
      expect(deps.reviews.read).not.toHaveBeenCalled();
    });

    it("si no puede leer la revisión, releva igual y lo registra", async () => {
      const { deps, logs } = setup();
      vi.mocked(deps.reviews.read).mockRejectedValue(new Error("GraphQL caído"));

      await expect(requestReview(deps, 13, { sender: "edcilo" })).resolves.toMatchObject({ outcome: "queued", state: "ready" });
      expect(logs).toContain("PR #13: no se pudo leer la revisión (se releva igual): GraphQL caído");
    });
  });
});
