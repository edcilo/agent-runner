import { describe, expect, it, vi } from "vitest";
import { LABELS } from "../../src/config/config.js";
import { testConfig } from "../helpers/config.js";
import type { StatusKey } from "../../src/github/board.js";
import type { RawIssue } from "../../src/github/issues.js";
import { AGENT_COMMENT_MARKER } from "../../src/github/task.js";
import { recoverTask, type RecoverDeps } from "../../src/orchestrator/recover.js";

function setup(labels: string[], { sandboxes = ["agent-docker-sandbox-test"], branch = false, pr = false } = {}) {
  const state = { labels: [...labels], comments: [] as string[], moves: [] as StatusKey[], removed: [] as string[] };
  const issue = (): RawIssue => ({
    number: 6,
    title: "x",
    html_url: "u",
    state: "open",
    user: { login: "edcilo" },
    labels: state.labels.map((name) => ({ name })),
  });
  const deps: RecoverDeps = {
    config: testConfig(),
    issues: { getIssue: vi.fn(async () => issue()), listComments: vi.fn(async () => []) },
    labels: {
      addLabels: vi.fn(async (_n: number, add: string[]) => void state.labels.push(...add)),
      removeLabel: vi.fn(async (_n: number, label: string) => {
        state.labels = state.labels.filter((l) => l !== label);
      }),
    },
    board: { moveIssue: vi.fn(async (_n: number, status: StatusKey) => void state.moves.push(status)) },
    comments: { createComment: vi.fn(async (_n: number, body: string) => void state.comments.push(body)) },
    sbx: {
      list: vi.fn(async () => sandboxes),
      remove: vi.fn(async (name: string) => void state.removed.push(name)),
    },
    branches: {
      find: vi.fn(async (name: string) => (branch ? { name, url: `https://github.com/x/y/tree/${name}` } : undefined)),
    },
    pulls: { findOpen: vi.fn(async () => (pr ? { number: 3, url: "https://github.com/x/y/pull/3", draft: false, base: "main" } : undefined)) },
    run: { url: "https://run/9", runner: "mac-agent" },
    log: () => {},
  };
  return { deps, state };
}

describe("recoverTask", () => {
  it("una ejecución interrumpida pasa a failed + Blocked, con comentario, y se elimina el sandbox", async () => {
    const { deps, state } = setup(["agent:working", "bug"], { branch: true, pr: true });

    const result = await recoverTask(deps, 6);

    expect(result).toEqual({ outcome: "recovered", sandboxRemoved: true });
    expect(state.removed).toEqual(["agent-docker-sandbox-test"]);
    expect(state.labels).toEqual(["bug", LABELS.failed]);
    expect(state.moves).toEqual(["blocked"]);
    expect(state.comments).toHaveLength(1);
    const comment = state.comments[0]!;
    expect(comment.startsWith(AGENT_COMMENT_MARKER)).toBe(true);
    expect(comment).toContain("se interrumpió");
    expect(comment).toContain("reinicio o apagado de la Mac");
    expect(comment).toContain("**Qué hacer:**");
    expect(comment).toContain("**Rama:** https://github.com/x/y/tree/agent/issue-6");
    expect(comment).toContain("Pull request: https://github.com/x/y/pull/3");
  });

  it("si el issue no está en agent:working no lo toca, pero elimina el sandbox huérfano", async () => {
    const { deps, state } = setup(["agent:failed"]);

    await expect(recoverTask(deps, 6)).resolves.toEqual({
      outcome: "skipped",
      reason: "not-working",
      sandboxRemoved: true,
    });
    expect(state.labels).toEqual(["agent:failed"]);
    expect(state.moves).toEqual([]);
    expect(state.comments).toEqual([]);
  });

  it("si no hay sandbox, no intenta eliminarlo", async () => {
    const { deps } = setup(["agent:review"], { sandboxes: ["edcilo-notes"] });

    await expect(recoverTask(deps, 6)).resolves.toMatchObject({ sandboxRemoved: false });
    expect(deps.sbx.remove).not.toHaveBeenCalled();
  });

  it("es idempotente: una segunda ejecución no duplica el comentario", async () => {
    const { deps, state } = setup(["agent:working"]);

    await recoverTask(deps, 6);
    await recoverTask(deps, 6);

    expect(state.comments).toHaveLength(1);
  });

  it("un error al eliminar el sandbox no impide recuperar el issue", async () => {
    const { deps, state } = setup(["agent:working"]);
    vi.mocked(deps.sbx.remove).mockRejectedValue(new Error("daemon caído"));

    await expect(recoverTask(deps, 6)).resolves.toEqual({ outcome: "recovered", sandboxRemoved: false });
    expect(state.labels).toEqual([LABELS.failed]);
  });
});
