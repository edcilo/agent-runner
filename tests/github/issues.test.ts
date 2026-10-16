import { describe, expect, it, vi } from "vitest";
import {
  createIssueCloser,
  createIssueGateway,
  fetchTask,
  type IssueGateway,
  type RawComment,
  type RawIssue,
} from "../../src/github/issues.js";
import { AGENT_COMMENT_MARKER } from "../../src/github/task.js";

const rawIssue: RawIssue = {
  number: 12,
  title: "Agregar endpoint /health",
  body: "### Objetivo\n\nA\n\n### Contexto\n\nB\n\n### Criterios de aceptación\n\n- [ ] C\n\n### Cómo verificar\n\nD",
  html_url: "https://github.com/edcilo/docker-sandbox-test/issues/12",
  state: "open",
  user: { login: "edcilo" },
  labels: [{ name: "agent:ready" }, "bug"],
};

function fakeGateway(issue: RawIssue, comments: RawComment[] = []): IssueGateway {
  return {
    getIssue: vi.fn().mockResolvedValue(issue),
    listComments: vi.fn().mockResolvedValue(comments),
  };
}

describe("fetchTask", () => {
  it("combina el issue, sus secciones y comentarios en un Task", async () => {
    const comments: RawComment[] = [
      { user: { login: "edcilo" }, body: "Usa Express", created_at: "2026-10-08T10:00:00Z" },
    ];

    const task = await fetchTask(fakeGateway(rawIssue, comments), 12);

    expect(task).toMatchObject({
      number: 12,
      title: "Agregar endpoint /health",
      url: "https://github.com/edcilo/docker-sandbox-test/issues/12",
      state: "open",
      author: "edcilo",
      labels: ["agent:ready", "bug"],
      missingSections: [],
      comments: [{ author: "edcilo", body: "Usa Express", createdAt: "2026-10-08T10:00:00Z" }],
    });
    expect(task.sections.objective).toBe("A");
    expect(task.body).toBe(rawIssue.body);
  });

  it("descarta los comentarios del propio orquestador", async () => {
    const comments: RawComment[] = [
      { user: { login: "edcilo" }, body: `${AGENT_COMMENT_MARKER}\n🤖 Tarea tomada`, created_at: "t1" },
      { user: { login: "edcilo" }, body: "Instrucción extra", created_at: "t2" },
    ];

    const task = await fetchTask(fakeGateway(rawIssue, comments), 12);

    expect(task.comments.map((c) => c.body)).toEqual(["Instrucción extra"]);
  });

  it("rechaza pull requests", async () => {
    const pr = { ...rawIssue, pull_request: { url: "x" } };

    await expect(fetchTask(fakeGateway(pr), 12)).rejects.toThrow(/pull request/i);
  });

  it("tolera autor y cuerpo ausentes", async () => {
    const task = await fetchTask(fakeGateway({ ...rawIssue, user: null, body: null }), 12);

    expect(task.author).toBe("");
    expect(task.body).toBe("");
    expect(task.missingSections).toHaveLength(4);
  });
});

describe("createIssueGateway", () => {
  it("consulta el issue y pagina los comentarios del repositorio configurado", async () => {
    const get = vi.fn().mockResolvedValue({ data: rawIssue });
    const listComments = vi.fn();
    const paginate = vi.fn().mockResolvedValue([{ user: null, body: "x", created_at: "t" }]);
    const octokit = { rest: { issues: { get, listComments } }, paginate };

    const gateway = createIssueGateway(octokit as never, { owner: "edcilo", repo: "docker-sandbox-test" });

    await expect(gateway.getIssue(12)).resolves.toBe(rawIssue);
    expect(get).toHaveBeenCalledWith({ owner: "edcilo", repo: "docker-sandbox-test", issue_number: 12 });

    await expect(gateway.listComments(12)).resolves.toHaveLength(1);
    expect(paginate).toHaveBeenCalledWith(listComments, {
      owner: "edcilo",
      repo: "docker-sandbox-test",
      issue_number: 12,
      per_page: 100,
    });
  });
});

describe("createIssueCloser", () => {
  it("cierra el issue como completado", async () => {
    const update = vi.fn().mockResolvedValue({});
    const octokit = { rest: { issues: { update } } } as never;

    await createIssueCloser(octokit, { owner: "edcilo", repo: "docker-sandbox-test" }).close(12);

    expect(update).toHaveBeenCalledWith({
      owner: "edcilo",
      repo: "docker-sandbox-test",
      issue_number: 12,
      state: "closed",
      state_reason: "completed",
    });
  });
});
