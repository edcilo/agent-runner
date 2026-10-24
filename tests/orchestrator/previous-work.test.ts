import { describe, expect, it, vi } from "vitest";
import type { PullRequestReview } from "../../src/github/pr-review.js";
import { createPreviousWorkLookup, type PreviousWorkDeps } from "../../src/orchestrator/previous-work.js";

const review: PullRequestReview = {
  reviews: [{ author: "edcilo", body: "Renombra", createdAt: "2026-10-23T13:00:00Z" }],
  threads: [],
  comments: [],
  addressed: [],
  truncated: false,
};

function fakeDeps({ branch = true, pr = true } = {}): PreviousWorkDeps & { logs: string[] } {
  const logs: string[] = [];
  return {
    branches: {
      find: vi.fn(async (name: string) => (branch ? { name, url: `https://github.com/x/y/tree/${name}` } : undefined)),
    },
    pulls: {
      findOpen: vi.fn(async () => (pr ? { number: 13, url: "https://github.com/x/y/pull/13", draft: false, base: "main" } : undefined)),
    },
    reviews: { read: vi.fn(async () => review) },
    log: (message) => logs.push(message),
    logs,
  };
}

describe("createPreviousWorkLookup", () => {
  it("devuelve la rama, el PR abierto y su revisión", async () => {
    const deps = fakeDeps();

    await expect(createPreviousWorkLookup(deps)(12)).resolves.toEqual({
      branchUrl: "https://github.com/x/y/tree/agent/issue-12",
      prUrl: "https://github.com/x/y/pull/13",
      prNumber: 13,
      review,
    });
    expect(deps.branches.find).toHaveBeenCalledWith("agent/issue-12");
    expect(deps.pulls.findOpen).toHaveBeenCalledWith("agent/issue-12");
    expect(deps.reviews.read).toHaveBeenCalledWith(13);
  });

  it("sin PR abierto no lee ninguna revisión", async () => {
    const deps = fakeDeps({ pr: false });

    await expect(createPreviousWorkLookup(deps)(12)).resolves.toEqual({
      branchUrl: "https://github.com/x/y/tree/agent/issue-12",
    });
    expect(deps.reviews.read).not.toHaveBeenCalled();
  });

  it("sin rama ni PR devuelve un objeto vacío", async () => {
    await expect(createPreviousWorkLookup(fakeDeps({ branch: false, pr: false }))(12)).resolves.toEqual({});
  });

  it("si la revisión no se puede leer, sigue con la rama y el PR y lo registra", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.reviews.read).mockRejectedValue(new Error("GraphQL caído"));

    await expect(createPreviousWorkLookup(deps)(12)).resolves.toEqual({
      branchUrl: "https://github.com/x/y/tree/agent/issue-12",
      prUrl: "https://github.com/x/y/pull/13",
      prNumber: 13,
    });
    expect(deps.logs).toEqual(["#12: no se pudo leer la revisión del PR #13: GraphQL caído"]);
  });
});
