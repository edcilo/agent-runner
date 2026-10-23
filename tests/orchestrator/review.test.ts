import { describe, expect, it, vi } from "vitest";
import { LABELS } from "../../src/config/config.js";
import type { MergedPullRequest } from "../../src/github/pulls.js";
import { AGENT_COMMENT_MARKER } from "../../src/github/task.js";
import { requestReview, type ReviewDeps } from "../../src/orchestrator/review.js";

const REPO = "edcilo/agent-runner-e2e";

function setup(
  pr: Partial<MergedPullRequest> = {},
  issue: { state?: string; labels?: string[]; pull_request?: unknown; author?: string } = {},
) {
  const comments: { number: number; body: string }[] = [];
  const calls: string[] = [];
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
    run: { url: "https://run/1", runner: "mac-agent" },
    log: () => {},
  };
  return { deps, comments, calls };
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
});
