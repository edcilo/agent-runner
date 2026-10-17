import { describe, expect, it, vi } from "vitest";
import { createRepoFiles, createRepoVisibility } from "../../src/github/repo-files.js";

const repo = { owner: "edcilo", repo: "docker-sandbox-test" };
const notFound = () => Object.assign(new Error("Not Found"), { status: 404 });

describe("createRepoFiles", () => {
  it("devuelve la rama por defecto del repositorio", async () => {
    const get = vi.fn().mockResolvedValue({ data: { default_branch: "trunk" } });
    const octokit = { rest: { repos: { get, getContent: vi.fn() } } } as never;

    await expect(createRepoFiles(octokit, repo).defaultBranch()).resolves.toBe("trunk");
    expect(get).toHaveBeenCalledWith(repo);
  });

  it("lee y decodifica un archivo en la rama indicada", async () => {
    const content = Buffer.from("allowlist: [edcilo]\n", "utf8").toString("base64");
    const getContent = vi.fn().mockResolvedValue({ data: { type: "file", encoding: "base64", content } });
    const octokit = { rest: { repos: { get: vi.fn(), getContent } } } as never;

    await expect(createRepoFiles(octokit, repo).read(".github/agent-runner.yml", "main")).resolves.toBe(
      "allowlist: [edcilo]\n",
    );
    expect(getContent).toHaveBeenCalledWith({ ...repo, path: ".github/agent-runner.yml", ref: "main" });
  });

  it("devuelve undefined si el archivo no existe (404)", async () => {
    const getContent = vi.fn().mockRejectedValue(notFound());
    const octokit = { rest: { repos: { get: vi.fn(), getContent } } } as never;

    await expect(createRepoFiles(octokit, repo).read("x.yml", "main")).resolves.toBeUndefined();
  });

  it("falla si la ruta no es un archivo", async () => {
    const getContent = vi.fn().mockResolvedValue({ data: [{ type: "file" }] });
    const octokit = { rest: { repos: { get: vi.fn(), getContent } } } as never;

    await expect(createRepoFiles(octokit, repo).read(".github", "main")).rejects.toThrow(/no es un archivo/);
  });

  it("propaga otros errores", async () => {
    const getContent = vi.fn().mockRejectedValue(Object.assign(new Error("Forbidden"), { status: 403 }));
    const octokit = { rest: { repos: { get: vi.fn(), getContent } } } as never;

    await expect(createRepoFiles(octokit, repo).read("x.yml", "main")).rejects.toThrow("Forbidden");
  });
});

describe("createRepoVisibility", () => {
  it.each([
    [{ private: false, visibility: "public" }, true],
    [{ private: true, visibility: "private" }, false],
    [{ private: true, visibility: "internal" }, false],
  ])("con %o, isPublic es %s", async (data, expected) => {
    const get = vi.fn().mockResolvedValue({ data });
    const octokit = { rest: { repos: { get } } } as never;

    await expect(createRepoVisibility(octokit, repo).isPublic()).resolves.toBe(expected);
    expect(get).toHaveBeenCalledWith(repo);
  });

  it("propaga los errores de la API (falla cerrado)", async () => {
    const get = vi.fn().mockRejectedValue(new Error("Bad credentials"));
    const octokit = { rest: { repos: { get } } } as never;

    await expect(createRepoVisibility(octokit, repo).isPublic()).rejects.toThrow("Bad credentials");
  });
});
