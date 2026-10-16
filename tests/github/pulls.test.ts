import { describe, expect, it, vi } from "vitest";
import { createPullRequestFinder } from "../../src/github/pulls.js";

const repo = { owner: "edcilo", repo: "docker-sandbox-test" };

function octokitWith(data: unknown[]) {
  const list = vi.fn().mockResolvedValue({ data });
  return { octokit: { rest: { pulls: { list } } } as never, list };
}

describe("createPullRequestFinder", () => {
  it("busca PRs abiertos cuyo head es la rama del agente", async () => {
    const { octokit, list } = octokitWith([
      { html_url: "https://github.com/edcilo/docker-sandbox-test/pull/9", draft: false, base: { ref: "develop" } },
    ]);

    const pr = await createPullRequestFinder(octokit, repo).findOpen("agent/issue-12");

    expect(pr).toEqual({ url: "https://github.com/edcilo/docker-sandbox-test/pull/9", draft: false, base: "develop" });
    expect(list).toHaveBeenCalledWith({
      ...repo,
      state: "open",
      head: "edcilo:agent/issue-12",
      per_page: 5,
    });
  });

  it("indica si el PR es borrador", async () => {
    const { octokit } = octokitWith([{ html_url: "u", draft: true, base: { ref: "main" } }]);

    await expect(createPullRequestFinder(octokit, repo).findOpen("agent/issue-12")).resolves.toEqual({
      url: "u",
      draft: true,
      base: "main",
    });
  });

  it("devuelve undefined si no hay PR abierto", async () => {
    const { octokit } = octokitWith([]);

    await expect(createPullRequestFinder(octokit, repo).findOpen("agent/issue-12")).resolves.toBeUndefined();
  });
});
