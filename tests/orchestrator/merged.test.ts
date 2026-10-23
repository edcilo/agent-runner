import { describe, expect, it, vi } from "vitest";
import type { MergedPullRequest } from "../../src/github/pulls.js";
import { AGENT_COMMENT_MARKER } from "../../src/github/task.js";
import { closeMergedTask, type MergedDeps } from "../../src/orchestrator/merged.js";

const REPO = "edcilo/docker-sandbox-test";

function setup(pr: Partial<MergedPullRequest> = {}, issue: { state?: string; pull_request?: unknown } = {}) {
  const comments: string[] = [];
  const deps: MergedDeps = {
    repo: REPO,
    pulls: {
      get: vi.fn(async (number: number) => ({
        number,
        url: `https://github.com/${REPO}/pull/${number}`,
        merged: true,
        open: false,
        labels: [],
        base: "develop",
        head: "agent/issue-12",
        headRepo: REPO,
        ...pr,
      })),
    },
    issues: {
      getIssue: vi.fn(async (number: number) => ({
        number,
        title: "x",
        html_url: "u",
        state: "open",
        user: { login: "edcilo" },
        labels: [],
        ...issue,
      })),
    },
    closeIssue: vi.fn(async () => {}),
    comments: { createComment: vi.fn(async (_n: number, body: string) => void comments.push(body)) },
    run: { url: "https://run/1", runner: "mac-agent" },
    log: () => {},
  };
  return { deps, comments };
}

describe("closeMergedTask", () => {
  it("cierra el issue del agente con un comentario que nombra la rama", async () => {
    const { deps, comments } = setup();

    await expect(closeMergedTask(deps, 20)).resolves.toEqual({ outcome: "closed", issue: 12, base: "develop" });
    expect(deps.issues.getIssue).toHaveBeenCalledWith(12);
    expect(comments).toHaveLength(1);
    expect(comments[0]).toContain(AGENT_COMMENT_MARKER);
    expect(comments[0]).toContain("Mergeado en `develop`");
    expect(comments[0]).toContain(`https://github.com/${REPO}/pull/20`);
    expect(deps.closeIssue).toHaveBeenCalledWith(12);
  });

  it("comenta antes de cerrar", async () => {
    const { deps } = setup();
    const order: string[] = [];
    vi.mocked(deps.comments.createComment).mockImplementation(async () => void order.push("comment"));
    vi.mocked(deps.closeIssue).mockImplementation(async () => void order.push("close"));

    await closeMergedTask(deps, 20);

    expect(order).toEqual(["comment", "close"]);
  });

  it("es idempotente: si GitHub ya cerró el issue, no hace nada", async () => {
    const { deps, comments } = setup({ base: "main" }, { state: "closed" });

    await expect(closeMergedTask(deps, 20)).resolves.toEqual({ outcome: "skipped", reason: "already-closed", issue: 12 });
    expect(comments).toEqual([]);
    expect(deps.closeIssue).not.toHaveBeenCalled();
  });

  it("un PR cerrado sin mergear no cierra nada", async () => {
    const { deps } = setup({ merged: false });

    await expect(closeMergedTask(deps, 20)).resolves.toEqual({ outcome: "skipped", reason: "not-merged" });
    expect(deps.issues.getIssue).not.toHaveBeenCalled();
  });

  it.each([
    ["una rama que no es del agente", { head: "feature/x" }],
    ["una rama parecida", { head: "agent/issue-12-extra" }],
    ["un número inválido", { head: "agent/issue-0" }],
    ["un fork, aunque la rama se llame igual", { headRepo: "intruso/docker-sandbox-test" }],
    ["un fork borrado", { headRepo: undefined }],
  ])("ignora %s", async (_desc, pr) => {
    const { deps } = setup(pr as Partial<MergedPullRequest>);

    await expect(closeMergedTask(deps, 20)).resolves.toEqual({ outcome: "skipped", reason: "not-agent-branch" });
    expect(deps.issues.getIssue).not.toHaveBeenCalled();
    expect(deps.closeIssue).not.toHaveBeenCalled();
  });

  it("no cierra un PR aunque el número coincida", async () => {
    const { deps } = setup({}, { pull_request: {} });

    await expect(closeMergedTask(deps, 20)).resolves.toEqual({ outcome: "skipped", reason: "not-an-issue", issue: 12 });
    expect(deps.closeIssue).not.toHaveBeenCalled();
  });
});
