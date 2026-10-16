import { describe, expect, it, vi } from "vitest";
import { createMainGuard, findAgentCommits, type BranchCommit } from "../../src/github/main-guard.js";

const AGENT = "agent-runner@users.noreply.github.com";

const commit = (sha: string, author: string, committer: string): BranchCommit => ({
  sha,
  url: `https://github.com/edcilo/docker-sandbox-test/commit/${sha}`,
  message: `mensaje ${sha}`,
  authorEmail: author,
  committerEmail: committer,
});

describe("findAgentCommits", () => {
  it("detecta commits con autor o committer del agente", () => {
    const commits = [
      commit("a1", AGENT, AGENT),
      commit("b2", "person@example.com", "noreply@github.com"),
      commit("c3", "person@example.com", AGENT),
    ];

    expect(findAgentCommits(commits, AGENT).map((c) => c.sha)).toEqual(["a1", "c3"]);
  });

  it("no cuenta un merge humano con el agente como co-autor", () => {
    const merge = {
      ...commit("d4", "person@example.com", "noreply@github.com"),
      message: "feat: x (#9)\n\nCo-authored-by: agent-runner <agent-runner@users.noreply.github.com>",
    };

    expect(findAgentCommits([merge], AGENT)).toEqual([]);
  });

  it("compara correos sin distinguir mayúsculas", () => {
    expect(findAgentCommits([commit("e5", AGENT.toUpperCase(), "x")], AGENT)).toHaveLength(1);
  });
});

function octokitWith({ head, compare }: { head: string; compare?: unknown[] }) {
  const getBranch = vi.fn().mockResolvedValue({ data: { commit: { sha: head } } });
  const compareCommits = vi.fn().mockResolvedValue({ data: { commits: compare ?? [] } });
  return { octokit: { rest: { repos: { getBranch, compareCommits } } } as never, getBranch, compareCommits };
}

const repo = { owner: "edcilo", repo: "docker-sandbox-test" };

describe("createMainGuard.snapshot", () => {
  it("devuelve el SHA actual de cada rama y omite las que no existen", async () => {
    const getBranch = vi.fn(async ({ branch }: { branch: string }) => {
      if (branch === "release") throw Object.assign(new Error("Not Found"), { status: 404 });
      return { data: { commit: { sha: `${branch}-sha` } } };
    });
    const octokit = { rest: { repos: { getBranch, compareCommits: vi.fn() } } } as never;

    await expect(createMainGuard(octokit, repo, AGENT).snapshot(["main", "release", "develop"])).resolves.toEqual({
      main: "main-sha",
      develop: "develop-sha",
    });
  });

  it("propaga otros errores: sin instantánea no se puede verificar", async () => {
    const getBranch = vi.fn().mockRejectedValue(Object.assign(new Error("Forbidden"), { status: 403 }));
    const octokit = { rest: { repos: { getBranch, compareCommits: vi.fn() } } } as never;

    await expect(createMainGuard(octokit, repo, AGENT).snapshot(["main"])).rejects.toThrow("Forbidden");
  });
});

describe("createMainGuard", () => {
  it("no compara si main no cambió", async () => {
    const { octokit, getBranch, compareCommits } = octokitWith({ head: "base111" });

    await expect(createMainGuard(octokit, repo, AGENT).check("main", "base111")).resolves.toEqual([]);
    expect(getBranch).toHaveBeenCalledWith({ ...repo, branch: "main" });
    expect(compareCommits).not.toHaveBeenCalled();
  });

  it("si main cambió, compara y devuelve solo los commits del agente", async () => {
    const { octokit, compareCommits } = octokitWith({
      head: "new222",
      compare: [
        {
          sha: "agent01",
          html_url: "https://github.com/x/commit/agent01",
          commit: { message: "fix: directo\n\ncuerpo", author: { email: AGENT }, committer: { email: AGENT } },
        },
        {
          sha: "human02",
          html_url: "https://github.com/x/commit/human02",
          commit: { message: "feat: merge (#9)", author: { email: "person@example.com" }, committer: { email: "noreply@github.com" } },
        },
      ],
    });

    const commits = await createMainGuard(octokit, repo, AGENT).check("main", "base111");

    expect(compareCommits).toHaveBeenCalledWith({ ...repo, base: "base111", head: "new222" });
    expect(commits).toEqual([
      {
        sha: "agent01",
        url: "https://github.com/x/commit/agent01",
        message: "fix: directo",
        authorEmail: AGENT,
        committerEmail: AGENT,
      },
    ]);
  });

  it("tolera autor o committer ausentes", async () => {
    const { octokit } = octokitWith({
      head: "new222",
      compare: [{ sha: "x", html_url: "u", commit: { message: "m", author: null, committer: null } }],
    });

    await expect(createMainGuard(octokit, repo, AGENT).check("main", "base111")).resolves.toEqual([]);
  });
});
