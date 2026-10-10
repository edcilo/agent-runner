import { describe, expect, it, vi } from "vitest";
import { createBranchFinder } from "../../src/github/branches.js";

const repo = { owner: "edcilo", repo: "docker-sandbox-test" };

describe("createBranchFinder", () => {
  it("devuelve nombre y URL si la rama existe", async () => {
    const getBranch = vi.fn().mockResolvedValue({ data: { name: "agent/issue-8" } });
    const octokit = { rest: { repos: { getBranch } } } as never;

    await expect(createBranchFinder(octokit, repo).find("agent/issue-8")).resolves.toEqual({
      name: "agent/issue-8",
      url: "https://github.com/edcilo/docker-sandbox-test/tree/agent/issue-8",
    });
    expect(getBranch).toHaveBeenCalledWith({ ...repo, branch: "agent/issue-8" });
  });

  it("devuelve undefined si la rama no existe (404)", async () => {
    const getBranch = vi.fn().mockRejectedValue(Object.assign(new Error("Not Found"), { status: 404 }));
    const octokit = { rest: { repos: { getBranch } } } as never;

    await expect(createBranchFinder(octokit, repo).find("agent/issue-8")).resolves.toBeUndefined();
  });

  it("propaga otros errores", async () => {
    const getBranch = vi.fn().mockRejectedValue(Object.assign(new Error("Forbidden"), { status: 403 }));
    const octokit = { rest: { repos: { getBranch } } } as never;

    await expect(createBranchFinder(octokit, repo).find("agent/issue-8")).rejects.toThrow("Forbidden");
  });
});

describe("createBranchFinder.remove", () => {
  it("borra la referencia heads/<rama>", async () => {
    const deleteRef = vi.fn().mockResolvedValue({});
    const octokit = { rest: { repos: { getBranch: vi.fn() }, git: { deleteRef } } } as never;

    await createBranchFinder(octokit, repo).remove("agent/issue-12");

    expect(deleteRef).toHaveBeenCalledWith({ ...repo, ref: "heads/agent/issue-12" });
  });

  it.each([404, 422])("tolera que la rama ya no exista (%i)", async (status) => {
    const deleteRef = vi.fn().mockRejectedValue(Object.assign(new Error("gone"), { status }));
    const octokit = { rest: { repos: { getBranch: vi.fn() }, git: { deleteRef } } } as never;

    await expect(createBranchFinder(octokit, repo).remove("agent/issue-12")).resolves.toBeUndefined();
  });

  it("propaga otros errores", async () => {
    const deleteRef = vi.fn().mockRejectedValue(Object.assign(new Error("Forbidden"), { status: 403 }));
    const octokit = { rest: { repos: { getBranch: vi.fn() }, git: { deleteRef } } } as never;

    await expect(createBranchFinder(octokit, repo).remove("agent/issue-12")).rejects.toThrow("Forbidden");
  });
});

