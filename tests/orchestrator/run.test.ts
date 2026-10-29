import { describe, expect, it, vi } from "vitest";
import { LABELS } from "../../src/config/config.js";
import { testConfig } from "../helpers/config.js";
import type { StatusKey } from "../../src/github/board.js";
import type { RawComment, RawIssue } from "../../src/github/issues.js";
import { parseMeta } from "../../src/github/meta.js";
import { AGENT_COMMENT_MARKER } from "../../src/github/task.js";
import type { AgentResult, AgentRunner } from "../../src/orchestrator/agent.js";
import { runTask, type RunDeps } from "../../src/orchestrator/run.js";

const VALID_BODY =
  "### Objetivo\n\nA\n\n### Contexto\n\nB\n\n### Criterios de aceptación\n\n- [ ] C\n\n### Cómo verificar\n\nD";

/** GitHub en memoria: issue, etiquetas, comentarios y movimientos del tablero. */
function fakeGitHub(issue: Partial<RawIssue> = {}) {
  const state = {
    labels: ["agent:ready"] as string[],
    comments: [] as string[],
    /** Número del issue o PR de cada comentario, en el mismo orden que `comments`. */
    commentTargets: [] as number[],
    moves: [] as StatusKey[],
    body: undefined as string | undefined,
    humanComments: [] as RawComment[],
  };
  const raw = (): RawIssue => ({
    number: 7,
    title: "Tarea",
    body: VALID_BODY,
    html_url: "https://github.com/edcilo/docker-sandbox-test/issues/7",
    state: "open",
    user: { login: "edcilo" },
    ...issue,
    ...(state.body === undefined ? {} : { body: state.body }),
    labels: state.labels.map((name) => ({ name })),
  });

  return {
    state,
    issues: {
      getIssue: vi.fn(async () => raw()),
      listComments: vi.fn(async (): Promise<RawComment[]> => state.humanComments),
    },
    labels: {
      addLabels: vi.fn(async (_n: number, labels: string[]) => {
        state.labels.push(...labels.filter((l) => !state.labels.includes(l)));
      }),
      removeLabel: vi.fn(async (_n: number, label: string) => {
        state.labels = state.labels.filter((l) => l !== label);
      }),
    },
    comments: {
      createComment: vi.fn(async (n: number, body: string) => {
        state.comments.push(body);
        state.commentTargets.push(n);
      }),
    },
    board: {
      moveIssue: vi.fn(async (_n: number, status: StatusKey) => {
        state.moves.push(status);
      }),
    },
  };
}

function agentReturning(result: AgentResult | (() => Promise<AgentResult>)): AgentRunner {
  return { run: vi.fn(typeof result === "function" ? result : async () => result) };
}

function setup(
  options: {
    issue?: Partial<RawIssue>;
    agent?: AgentRunner;
    sender?: string;
    branches?: string[];
    isPublic?: boolean | Error;
  } = {},
) {
  const github = fakeGitHub(options.issue);
  const existing = options.branches ?? ["main", "develop"];
  const branches = {
    find: vi.fn(async (name: string) => (existing.includes(name) ? { name, url: `https://github.com/x/y/tree/${name}` } : undefined)),
  };
  const visibility = {
    isPublic: vi.fn(async () => {
      if (options.isPublic instanceof Error) throw options.isPublic;
      return options.isPublic ?? false;
    }),
  };
  const workspace = { writeTaskFile: vi.fn(async () => "/work/issue-7/TASK.md") };
  const agent = options.agent ?? agentReturning({ status: "success" });
  const deps: RunDeps = {
    config: testConfig(),
    issues: github.issues,
    labels: github.labels,
    board: github.board,
    comments: github.comments,
    agent,
    workspace,
    branches,
    visibility,
    run: { url: "https://run/1", runner: "mac-agent" },
    log: () => {},
  };
  return { deps, github, workspace, agent, branches, visibility };
}

/** Primera línea significativa de cada comentario (sin la marca). */
const headlines = (comments: string[]) => comments.map((c) => c.split("\n")[1]);

describe("runTask: validación", () => {
  it.each([
    ["el issue está cerrado", { issue: { state: "closed" } }, "closed"],
    ["el autor no está permitido", { issue: { user: { login: "intruso" } } }, "author-not-allowed"],
    ["el sender no está permitido", { sender: "intruso" }, "sender-not-allowed"],
  ])("sale sin cambios si %s", async (_desc, options, reason) => {
    const { deps, github, agent } = setup(options);

    const result = await runTask(deps, 7, "sender" in options ? { sender: options.sender } : {});

    expect(result).toEqual({ outcome: "skipped", reason });
    const { labels, comments, moves } = github.state;
    expect({ labels, comments, moves }).toEqual({ labels: ["agent:ready"], comments: [], moves: [] });
    expect(agent.run).not.toHaveBeenCalled();
  });

  it("sale sin cambios si el issue ya no tiene agent:ready", async () => {
    const { deps, github } = setup();
    github.state.labels = ["agent:review"];

    await expect(runTask(deps, 7)).resolves.toEqual({ outcome: "skipped", reason: "not-ready" });
    expect(github.state.comments).toEqual([]);
  });

  it("se niega a ejecutar el agente en un repo público", async () => {
    const { deps, github, agent, workspace } = setup({ isPublic: true });

    const result = await runTask(deps, 7);

    expect(result).toEqual({ outcome: "refused", reason: "public-repo" });
    expect(agent.run).not.toHaveBeenCalled();
    expect(workspace.writeTaskFile).not.toHaveBeenCalled();
    expect(github.state.labels).toEqual(["agent:failed"]);
    expect(github.state.moves).toEqual(["blocked"]);
    expect(headlines(github.state.comments)).toEqual([expect.stringMatching(/repositorio es público/)]);
  });

  it("si no se puede consultar la visibilidad, falla sin tocar la tarea", async () => {
    const { deps, github, agent } = setup({ isPublic: new Error("Bad credentials") });

    await expect(runTask(deps, 7)).rejects.toThrow("Bad credentials");
    expect(agent.run).not.toHaveBeenCalled();
    const { labels, comments, moves } = github.state;
    expect({ labels, comments, moves }).toEqual({ labels: ["agent:ready"], comments: [], moves: [] });
  });

  it("no consulta la visibilidad si la tarea se omite", async () => {
    const { deps, visibility } = setup({ issue: { state: "closed" } });

    await runTask(deps, 7);

    expect(visibility.isPublic).not.toHaveBeenCalled();
  });

  it("marca como fallida una tarea con secciones obligatorias faltantes", async () => {
    const { deps, github, agent } = setup({ issue: { body: "### Objetivo\n\nA" } });

    const result = await runTask(deps, 7);

    expect(result).toEqual({
      outcome: "invalid",
      missing: ["Contexto", "Criterios de aceptación", "Cómo verificar"],
    });
    expect(github.state.labels).toEqual([LABELS.failed]);
    expect(github.state.moves).toEqual(["blocked"]);
    expect(github.state.comments[0]).toContain("- Contexto\n- Criterios de aceptación\n- Cómo verificar");
    expect(agent.run).not.toHaveBeenCalled();
  });
});

describe("runTask: rama destino por tarea", () => {
  const withTarget = (value: string) => ({ issue: { body: `${VALID_BODY}\n\n### Rama destino\n\n${value}` } });

  it("sin rama destino usa pullRequest.base y no consulta GitHub", async () => {
    const { deps, agent, branches } = setup();

    await runTask(deps, 7);

    expect(agent.run).toHaveBeenCalledWith(expect.objectContaining({ base: "main" }));
    expect(branches.find).not.toHaveBeenCalled();
  });

  it("con una rama destino existente, el agente trabaja sobre ella", async () => {
    const { deps, agent, branches } = setup(withTarget("develop"));

    await expect(runTask(deps, 7)).resolves.toMatchObject({ outcome: "succeeded" });
    expect(branches.find).toHaveBeenCalledWith("develop");
    expect(agent.run).toHaveBeenCalledWith(expect.objectContaining({ base: "develop" }));
  });

  it("si la rama destino no existe, la tarea queda Blocked sin ejecutar al agente", async () => {
    const { deps, github, agent } = setup(withTarget("release/9"));

    const result = await runTask(deps, 7);

    expect(result).toEqual({ outcome: "invalid", targetBranch: "release/9", problem: "not-found" });
    expect(github.state.labels).toEqual([LABELS.failed]);
    expect(github.state.moves).toEqual(["blocked"]);
    expect(github.state.comments[0]).toContain("`release/9`");
    expect(agent.run).not.toHaveBeenCalled();
  });

  it("un nombre de rama inválido se rechaza sin consultar GitHub", async () => {
    const { deps, agent, branches } = setup(withTarget("a..b"));

    await expect(runTask(deps, 7)).resolves.toEqual({ outcome: "invalid", targetBranch: "a..b", problem: "invalid-name" });
    expect(branches.find).not.toHaveBeenCalled();
    expect(agent.run).not.toHaveBeenCalled();
  });

  it("cambiar la rama destino durante la ejecución reencola la tarea", async () => {
    const { deps, github } = setup(withTarget("develop"));
    deps.agent = agentReturning(async () => {
      github.state.body = `${VALID_BODY}\n\n### Rama destino\n\nmain`;
      return { status: "success" };
    });

    await expect(runTask(deps, 7)).resolves.toMatchObject({ requeued: true });
    expect(github.state.comments.at(-1)).toContain("Rama destino");
  });
});

describe("runTask: ejecución", () => {
  it("camino feliz: working → agente → review", async () => {
    const { deps, github, workspace, agent } = setup({
      agent: agentReturning({ status: "success", prUrl: "https://github.com/x/y/pull/3" }),
    });

    const result = await runTask(deps, 7);

    expect(result).toEqual({ outcome: "succeeded", prUrl: "https://github.com/x/y/pull/3" });
    expect(github.state.labels).toEqual([LABELS.review]);
    expect(github.state.moves).toEqual(["inProgress", "review"]);
    expect(headlines(github.state.comments)).toEqual([
      expect.stringContaining("Tarea tomada"),
      expect.stringContaining("Tarea completada"),
    ]);
    expect(github.state.comments[1]).toContain("https://github.com/x/y/pull/3");
    expect(workspace.writeTaskFile).toHaveBeenCalledWith(7, expect.stringContaining("# Tarea #7: Tarea"));
    expect(agent.run).toHaveBeenCalledWith(
      expect.objectContaining({ taskFile: "/work/issue-7/TASK.md", task: expect.objectContaining({ number: 7 }) }),
    );
  });

  it("todos los comentarios llevan la marca del orquestador", async () => {
    const { deps, github } = setup();

    await runTask(deps, 7);

    for (const comment of github.state.comments) expect(comment.startsWith(AGENT_COMMENT_MARKER)).toBe(true);
  });

  it("fallo del agente: working → failed + Blocked con motivo y log", async () => {
    const { deps, github } = setup({
      agent: agentReturning({
        status: "failure",
        kind: "execution_error",
        reason: "Tests en rojo",
        hint: "Revisa el log.",
        log: "FAIL x.test.ts",
      }),
    });

    const result = await runTask(deps, 7);

    expect(result).toEqual({ outcome: "failed", kind: "execution_error", reason: "Tests en rojo" });
    expect(github.state.comments[1]).toContain("**Qué hacer:** Revisa el log.");
    expect(github.state.labels).toEqual([LABELS.failed]);
    expect(github.state.moves).toEqual(["inProgress", "blocked"]);
    expect(github.state.comments[1]).toContain("Tests en rojo");
    expect(github.state.comments[1]).toContain("FAIL x.test.ts");
  });

  it("una excepción del agente se trata como fallo", async () => {
    const { deps, github } = setup({
      agent: agentReturning(async () => {
        throw new Error("sbx no responde");
      }),
    });

    await expect(runTask(deps, 7)).resolves.toEqual({ outcome: "failed", kind: "agent_error", reason: "sbx no responde" });
    expect(github.state.labels).toEqual([LABELS.failed]);
    expect(github.state.moves).toEqual(["inProgress", "blocked"]);
  });

  it("si sbx no tiene sesión de Docker, falla con docker_login, sus metadatos y sin reencolar (Fase 9)", async () => {
    const { deps, github } = setup();
    const raw = '"sbx secret ls" terminó con código 1: error: not signed in to Docker';
    deps.agent = agentReturning(async () => {
      github.state.labels.push(LABELS.changed);
      throw new Error(raw);
    });

    const result = await runTask(deps, 7);

    expect(result).toMatchObject({ outcome: "failed", kind: "docker_login" });
    expect(github.state.comments[1]).toContain("`sbx login`");
    expect(parseMeta(github.state.comments[1] ?? "")).toEqual({ kind: "docker_login" });
    expect(github.state.labels).toEqual([LABELS.failed]);
    expect(github.state.comments[2]).toContain("no se reencola");
  });

  it("un error inesperado tras tomar la tarea la marca como fallida y se relanza", async () => {
    const { deps, github, workspace } = setup();
    workspace.writeTaskFile.mockRejectedValue(new Error("disco lleno"));

    await expect(runTask(deps, 7)).rejects.toThrow("disco lleno");
    expect(github.state.labels).toEqual([LABELS.failed]);
    expect(github.state.moves).toEqual(["inProgress", "blocked"]);
    expect(github.state.comments[1]).toContain("disco lleno");
  });
});

describe("runTask: edición durante la ejecución", () => {
  it("si aparece agent:changed, la quita y reencola con agent:ready", async () => {
    const { deps, github } = setup();
    deps.agent = agentReturning(async () => {
      github.state.labels.push(LABELS.changed); // lo pondría agent-edit.yml mientras el agente trabaja
      return { status: "success" };
    });

    const result = await runTask(deps, 7);

    expect(result).toEqual({ outcome: "succeeded", requeued: true });
    expect(github.state.labels).toEqual([LABELS.ready]);
    expect(github.state.moves).toEqual(["inProgress", "review", "ready"]);
    expect(headlines(github.state.comments)).toEqual([
      expect.stringContaining("Tarea tomada"),
      expect.stringContaining("Tarea completada"),
      expect.stringContaining("La tarea cambió durante la ejecución"),
    ]);
    expect(github.state.comments[2]).toContain("se marcó `agent:changed`");
  });

  it("también reencola si la ejecución falló", async () => {
    const { deps, github } = setup();
    deps.agent = agentReturning(async () => {
      github.state.labels.push(LABELS.changed);
      return { status: "failure", kind: "execution_error", reason: "x" };
    });

    await expect(runTask(deps, 7)).resolves.toEqual({
      outcome: "failed",
      kind: "execution_error",
      reason: "x",
      requeued: true,
    });
    expect(github.state.labels).toEqual([LABELS.ready]);
    expect(github.state.moves).toEqual(["inProgress", "blocked", "ready"]);
  });
});

describe("runTask: datos del agente en los comentarios", () => {
  it("el comentario de éxito incluye borrador, resumen y consumo", async () => {
    const { deps, github } = setup({
      agent: agentReturning({
        status: "success",
        prUrl: "https://github.com/x/y/pull/3",
        draft: true,
        summary: "Hecho.",
        usage: {
          models: ["claude-opus-5-5"],
          numTurns: 3,
          durationMs: 5_000,
          costUsd: 0.2,
          inputTokens: 1,
          outputTokens: 2,
          cacheReadTokens: 3,
          cacheCreationTokens: 4,
        },
      }),
    });

    await runTask(deps, 7);

    const comment = github.state.comments[1]!;
    expect(comment).toContain("borrador");
    expect(comment).toContain("> Hecho.");
    expect(comment).toContain("**Consumo:** claude-opus-5-5 · 3 turnos");
  });
});

describe("runTask: detección automática de cambios (Fase 4)", () => {
  it("si la descripción cambió durante la ejecución, reencola con el detalle", async () => {
    const { deps, github } = setup();
    deps.agent = agentReturning(async () => {
      github.state.body = VALID_BODY.replace("### Contexto\n\nB", "### Contexto\n\nB actualizado");
      return { status: "success" };
    });

    const result = await runTask(deps, 7);

    expect(result).toEqual({ outcome: "succeeded", requeued: true });
    expect(github.state.labels).toEqual([LABELS.ready]);
    expect(github.state.moves).toEqual(["inProgress", "review", "ready"]);
    expect(github.state.comments[2]).toContain("La tarea cambió durante la ejecución");
    expect(github.state.comments[2]).toContain("(Contexto)");
  });

  it("un comentario nuevo de un usuario permitido también reencola", async () => {
    const { deps, github } = setup();
    deps.agent = agentReturning(async () => {
      github.state.humanComments.push({ user: { login: "edcilo" }, body: "Agrega un test más", created_at: "t9" });
      return { status: "success" };
    });

    await expect(runTask(deps, 7)).resolves.toMatchObject({ requeued: true });
    expect(github.state.comments[2]).toContain("1 comentario nuevo o editado");
  });

  it("un comentario de un usuario no permitido no reencola", async () => {
    const { deps, github } = setup();
    deps.agent = agentReturning(async () => {
      github.state.humanComments.push({ user: { login: "intruso" }, body: "x", created_at: "t9" });
      return { status: "success" };
    });

    await expect(runTask(deps, 7)).resolves.toEqual({ outcome: "succeeded" });
    expect(github.state.labels).toEqual([LABELS.review]);
  });

  it("los comentarios del orquestador no cuentan como cambios", async () => {
    const { deps, github } = setup();

    await runTask(deps, 7);

    // Durante la ejecución el orquestador comentó "tomada" y "completada" (con la marca).
    expect(github.state.comments.length).toBe(2);
    expect(github.state.labels).toEqual([LABELS.review]);
  });

  it.each(["main_push", "usage_limit"] as const)(
    "tras %s no reencola: avisa que hay cambios pendientes y quita agent:changed",
    async (kind) => {
      const { deps, github } = setup();
      deps.agent = agentReturning(async () => {
        github.state.body = VALID_BODY.replace("### Objetivo\n\nA", "### Objetivo\n\nA2");
        github.state.labels.push(LABELS.changed);
        return { status: "failure", kind, reason: "x" };
      });

      const result = await runTask(deps, 7);

      expect(result).toEqual({ outcome: "failed", kind, reason: "x" });
      expect(github.state.labels).toEqual([LABELS.failed]);
      expect(github.state.moves).toEqual(["inProgress", "blocked"]);
      expect(github.state.comments[2]).toContain("no se reencola");
      expect(github.state.comments[2]).toContain("(Objetivo · se marcó `agent:changed`)");
    },
  );
});

describe("runTask: trabajo previo en TASK.md (Fase 4)", () => {
  it("si existe trabajo previo, TASK.md incluye la sección de reejecución", async () => {
    const { deps, workspace } = setup();
    deps.previousWork = vi.fn(async () => ({ branchUrl: "https://github.com/x/y/tree/agent/issue-7" }));

    await runTask(deps, 7);

    expect(deps.previousWork).toHaveBeenCalledWith(7);
    expect(workspace.writeTaskFile).toHaveBeenCalledWith(7, expect.stringContaining("## Reejecución"));
  });

  it("si la consulta de trabajo previo falla, sigue sin la sección", async () => {
    const { deps, workspace } = setup();
    deps.previousWork = vi.fn(async () => {
      throw new Error("API caída");
    });

    await expect(runTask(deps, 7)).resolves.toMatchObject({ outcome: "succeeded" });
    expect(workspace.writeTaskFile).toHaveBeenCalledWith(7, expect.not.stringContaining("## Reejecución"));
  });
});

describe("runTask: revisión del PR (Fase 7)", () => {
  const review = {
    reviews: [{ author: "edcilo", body: "Renombra la función", createdAt: "2026-10-23T10:00:00Z" }],
    threads: [],
    comments: [],
    addressed: [],
    truncated: false,
  };
  const prUrl = "https://github.com/x/y/pull/13";

  it("con revisión, TASK.md la incluye y al terminar comenta el resumen también en el PR", async () => {
    const { deps, github, workspace } = setup({
      agent: agentReturning({ status: "success", prUrl, summary: "Renombré la función." }),
    });
    deps.previousWork = vi.fn(async () => ({ prUrl, prNumber: 13, review }));

    await expect(runTask(deps, 7)).resolves.toMatchObject({ outcome: "succeeded" });

    expect(workspace.writeTaskFile).toHaveBeenCalledWith(7, expect.stringContaining("## Revisión del PR"));
    expect(github.state.commentTargets).toEqual([7, 7, 13]);
    const prComment = github.state.comments[2] ?? "";
    expect(prComment).toContain(AGENT_COMMENT_MARKER);
    expect(prComment).toContain("Revisión atendida");
    expect(prComment).toContain("Renombré la función.");
    expect(prComment).toContain("#7");
  });

  it("el comentario de atendida marca la actividad más reciente que recibió el agente (Fase 8)", async () => {
    const { deps, github } = setup({ agent: agentReturning({ status: "success", prUrl }) });
    deps.previousWork = vi.fn(async () => ({
      prUrl,
      prNumber: 13,
      review: {
        ...review,
        threads: [
          {
            path: "a.ts",
            line: 1,
            resolved: false,
            outdated: false,
            comments: [{ author: "edcilo", body: "x", createdAt: "2026-10-23T10:30:00Z", editedAt: "2026-10-23T11:00:00Z" }],
          },
        ],
        // Lo de fuera de la lista no llega al agente: tampoco cuenta para la marca.
        comments: [{ author: "intruso", body: "y", createdAt: "2026-10-23T12:00:00Z" }],
      },
    }));

    await runTask(deps, 7);

    expect(github.state.commentTargets).toEqual([7, 7, 13]);
    expect(parseMeta(github.state.comments[2] ?? "")).toEqual({ kind: "review_addressed", reviewedAt: "2026-10-23T11:00:00Z" });
  });

  it("si falla, avisa en el PR y remite al issue", async () => {
    const { deps, github } = setup({ agent: agentReturning({ status: "failure", kind: "timeout", reason: "Se agotó el tiempo" }) });
    deps.previousWork = vi.fn(async () => ({ prUrl, prNumber: 13, review }));

    await runTask(deps, 7);

    expect(github.state.commentTargets).toEqual([7, 7, 13]);
    expect(github.state.comments[2]).toContain("No se pudo atender la revisión");
    expect(github.state.comments[2]).toContain("Se agotó el tiempo");
    expect(github.state.comments[2]).toContain("#7");
    // Una pasada fallida no cuenta como atendida.
    expect(parseMeta(github.state.comments[2] ?? "")).toBeUndefined();
  });

  it("sin revisión, o sin comentarios de usuarios permitidos, no comenta en el PR", async () => {
    for (const work of [
      { prUrl, prNumber: 13 },
      { prUrl, prNumber: 13, review: { ...review, reviews: [{ ...review.reviews[0]!, author: "intruso" }] } },
    ]) {
      const { deps, github } = setup({ agent: agentReturning({ status: "success", prUrl }) });
      deps.previousWork = vi.fn(async () => work);

      await runTask(deps, 7);

      expect(github.state.commentTargets).toEqual([7, 7]);
    }
  });

  it("un fallo al comentar en el PR no cambia el resultado", async () => {
    const { deps, github } = setup({ agent: agentReturning({ status: "success", prUrl }) });
    deps.previousWork = vi.fn(async () => ({ prUrl, prNumber: 13, review }));
    const original = github.comments.createComment.getMockImplementation()!;
    github.comments.createComment.mockImplementation(async (n: number, body: string) => {
      if (n === 13) throw new Error("API caída");
      await original(n, body);
    });

    await expect(runTask(deps, 7)).resolves.toMatchObject({ outcome: "succeeded" });
    expect(github.state.labels).toEqual([LABELS.review]);
  });
});

describe("runTask: metadatos de usage_limit (Fase 5)", () => {
  it("el comentario de fallo guarda retryAt desde rate_limit.resetsAt", async () => {
    const { deps, github } = setup({
      agent: agentReturning({
        status: "failure",
        kind: "usage_limit",
        reason: "límite",
        usage: {
          models: [],
          numTurns: 1,
          durationMs: 1,
          costUsd: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          rateLimit: { resetsAt: 1791654600 },
        },
      }),
    });

    await runTask(deps, 7);

    expect(github.state.comments[1]).toContain('"kind":"usage_limit","retryAt":1791654600000');
  });

  it("sin resetsAt guarda el metadato sin retryAt", async () => {
    const { deps, github } = setup({
      agent: agentReturning({ status: "failure", kind: "usage_limit", reason: "límite" }),
    });

    await runTask(deps, 7);

    expect(github.state.comments[1]).toContain('<!-- agent-runner:meta {"kind":"usage_limit"} -->');
  });

  it("un fallo busy deja su metadato para el reintento automático", async () => {
    const { deps, github } = setup({
      agent: agentReturning({ status: "failure", kind: "busy", reason: "sin lugar" }),
    });

    await runTask(deps, 7);

    expect(github.state.comments[1]).toContain('<!-- agent-runner:meta {"kind":"busy"} -->');
  });
});

