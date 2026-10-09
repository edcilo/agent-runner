import { describe, expect, it, vi } from "vitest";
import {
  commentTemplates as t,
  createCommentGateway,
  runContextFromEnv,
  type RunContext,
} from "../../src/github/comments.js";
import { AGENT_COMMENT_MARKER } from "../../src/github/task.js";

const run: RunContext = {
  url: "https://github.com/edcilo/docker-sandbox-test/actions/runs/42",
  runner: "mac-agent",
};
const local: RunContext = {};

describe("runContextFromEnv", () => {
  it("arma la URL del run y el runner desde las variables de GitHub Actions", () => {
    expect(
      runContextFromEnv({
        GITHUB_SERVER_URL: "https://github.com",
        GITHUB_REPOSITORY: "edcilo/docker-sandbox-test",
        GITHUB_RUN_ID: "42",
        RUNNER_NAME: "mac-agent",
      }),
    ).toEqual(run);
  });

  it("devuelve un contexto vacío fuera de GitHub Actions", () => {
    expect(runContextFromEnv({})).toEqual({});
  });
});

describe("commentTemplates", () => {
  const all = [
    t.taken(run),
    t.succeeded(run, { prUrl: "https://github.com/x/y/pull/3" }),
    t.failed(run, { reason: "boom" }),
    t.requeued(run),
    t.invalidTask(run, ["Contexto"]),
  ];

  it("todas empiezan con la marca del orquestador", () => {
    for (const body of all) expect(body.startsWith(AGENT_COMMENT_MARKER)).toBe(true);
  });

  it("enlazan el run y el runner cuando corren en GitHub Actions", () => {
    for (const body of all) {
      expect(body).toContain(`[run](${run.url})`);
      expect(body).toContain("`mac-agent`");
    }
  });

  it("indican ejecución local fuera de GitHub Actions", () => {
    expect(t.taken(local)).toContain("ejecución local");
  });

  it("taken anuncia que la tarea fue tomada", () => {
    expect(t.taken(run)).toContain("Tarea tomada");
  });

  it("succeeded incluye el PR", () => {
    expect(t.succeeded(run, { prUrl: "https://github.com/x/y/pull/3" })).toContain(
      "https://github.com/x/y/pull/3",
    );
  });

  it("succeeded sin PR lo indica explícitamente", () => {
    expect(t.succeeded(run, {})).toContain("sin PR");
  });

  it("failed incluye el motivo y el log plegado", () => {
    const body = t.failed(run, { reason: "Timeout del agente", log: "línea 1\nlínea 2" });

    expect(body).toContain("Timeout del agente");
    expect(body).toContain("<details>");
    expect(body).toContain("línea 1\nlínea 2");
  });

  it("failed sin log no agrega la sección plegable", () => {
    expect(t.failed(run, { reason: "x" })).not.toContain("<details>");
  });

  it("failed conserva solo el final de un log largo", () => {
    const log = Array.from({ length: 500 }, (_, i) => `línea ${i}`).join("\n");

    const body = t.failed(run, { reason: "x", log });

    expect(body).toContain("línea 499");
    expect(body).not.toContain("línea 0\n");
    expect(body).toContain("recortado");
    expect(body.length).toBeLessThan(5000);
  });

  it("failed no rompe el bloque de código si el log trae comillas invertidas", () => {
    const body = t.failed(run, { reason: "x", log: "antes\n```\ndespués" });

    expect(body).toContain("````\nantes\n```\ndespués\n````");
  });

  it("requeued explica que se reencola con los cambios", () => {
    expect(t.requeued(run)).toMatch(/edit[oó].*encola/is);
  });

  it("invalidTask lista las secciones faltantes y cómo continuar", () => {
    const body = t.invalidTask(run, ["Contexto", "Cómo verificar"]);

    expect(body).toContain("- Contexto\n- Cómo verificar");
    expect(body).toContain("`agent:ready`");
  });
});

describe("createCommentGateway", () => {
  it("publica con issues.createComment", async () => {
    const createComment = vi.fn().mockResolvedValue({});
    const octokit = { rest: { issues: { createComment } } };
    const repo = { owner: "edcilo", repo: "docker-sandbox-test" };

    await createCommentGateway(octokit as never, repo).createComment(7, "hola");

    expect(createComment).toHaveBeenCalledWith({ ...repo, issue_number: 7, body: "hola" });
  });
});
