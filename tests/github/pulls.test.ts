import { describe, expect, it, vi } from "vitest";
import { createPullRequestFinder, createPullRequestReader } from "../../src/github/pulls.js";

const repo = { owner: "edcilo", repo: "docker-sandbox-test" };

function octokitWith(data: unknown[]) {
  const list = vi.fn().mockResolvedValue({ data });
  return { octokit: { rest: { pulls: { list } } } as never, list };
}

describe("createPullRequestFinder", () => {
  it("busca PRs abiertos cuyo head es la rama del agente", async () => {
    const { octokit, list } = octokitWith([
      { number: 9, html_url: "https://github.com/edcilo/docker-sandbox-test/pull/9", draft: false, base: { ref: "develop" } },
    ]);

    const pr = await createPullRequestFinder(octokit, repo).findOpen("agent/issue-12");

    expect(pr).toEqual({ number: 9, url: "https://github.com/edcilo/docker-sandbox-test/pull/9", draft: false, base: "develop" });
    expect(list).toHaveBeenCalledWith({
      ...repo,
      state: "open",
      head: "edcilo:agent/issue-12",
      per_page: 5,
    });
  });

  it("indica si el PR es borrador", async () => {
    const { octokit } = octokitWith([{ number: 4, html_url: "u", draft: true, base: { ref: "main" } }]);

    await expect(createPullRequestFinder(octokit, repo).findOpen("agent/issue-12")).resolves.toEqual({
      number: 4,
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

describe("createPullRequestReader", () => {
  it("lee si el PR se mergeó o sigue abierto, sus etiquetas, su base, su rama y el repositorio de la rama", async () => {
    const get = vi.fn().mockResolvedValue({
      data: {
        number: 20,
        html_url: "https://github.com/edcilo/docker-sandbox-test/pull/20",
        merged: true,
        state: "closed",
        labels: [{ name: "agent:ready" }],
        base: { ref: "develop" },
        head: { ref: "agent/issue-12", repo: { full_name: "edcilo/docker-sandbox-test" } },
      },
    });
    const octokit = { rest: { pulls: { get } } } as never;

    await expect(createPullRequestReader(octokit, repo).get(20)).resolves.toEqual({
      number: 20,
      url: "https://github.com/edcilo/docker-sandbox-test/pull/20",
      merged: true,
      open: false,
      labels: ["agent:ready"],
      base: "develop",
      head: "agent/issue-12",
      headRepo: "edcilo/docker-sandbox-test",
    });
    expect(get).toHaveBeenCalledWith({ ...repo, pull_number: 20 });
  });

  it("un fork borrado no tiene repositorio", async () => {
    const get = vi.fn().mockResolvedValue({
      data: { number: 3, html_url: "u", merged: false, state: "closed", labels: [], base: { ref: "main" }, head: { ref: "x", repo: null } },
    });
    const octokit = { rest: { pulls: { get } } } as never;

    expect((await createPullRequestReader(octokit, repo).get(3)).headRepo).toBeUndefined();
  });
});
