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
    t.requeued(run, "título"),
    t.changesPending(run, "título"),
    t.invalidTask(run, ["Contexto"]),
    t.invalidBranch(run, "develop", "not-found"),
    t.merged(run, { base: "develop", prUrl: "https://github.com/x/y/pull/20" }),
    t.waitingForSlot(run, 2, 30),
    t.publicRepo(run),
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

  it("requeued explica qué cambió y que se reencola", () => {
    expect(t.requeued(run, "título · Contexto")).toContain(
      "🔁 **La tarea cambió durante la ejecución** (título · Contexto). Se vuelve a encolar",
    );
  });

  it("changesPending avisa que no se reencola y cómo procesar los cambios", () => {
    const body = t.changesPending(run, "Objetivo");

    expect(body).toContain("(Objetivo)");
    expect(body).toContain("no se reencola");
    expect(body).toContain("`agent:ready`");
  });

  it("invalidTask lista las secciones faltantes y cómo continuar", () => {
    const body = t.invalidTask(run, ["Contexto", "Cómo verificar"]);

    expect(body).toContain("- Contexto\n- Cómo verificar");
    expect(body).toContain("`agent:ready`");
  });
});

describe("waitingForSlot", () => {
  it("explica que espera un lugar libre y hasta cuándo", () => {
    const body = t.waitingForSlot(run, 2, 30);

    expect(body).toContain("⏳ En espera de un lugar libre");
    expect(body).toContain("2 agentes");
    expect(body).toContain("30 min");
  });
});

describe("publicRepo", () => {
  it("explica que el agente solo trabaja en repos privados y cómo continuar", () => {
    const body = t.publicRepo(run);

    expect(body).toMatch(/repositorio es público/);
    expect(body).toMatch(/privado/);
    expect(body).toContain("`agent:ready`");
  });
});

describe("invalidBranch", () => {
  it("explica que la rama destino no existe y cómo continuar", () => {
    const body = t.invalidBranch(run, "develop", "not-found");

    expect(body).toContain("`develop`");
    expect(body).toMatch(/no existe/);
    expect(body).toContain("Rama destino");
    expect(body).toContain("`agent:ready`");
  });

  it("distingue un nombre de rama inválido", () => {
    expect(t.invalidBranch(run, "a..b", "invalid-name")).toMatch(/no es un nombre de rama válido/);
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

describe("commentTemplates: datos del agente real", () => {
  const usage = {
    models: ["claude-opus-5-5"],
    numTurns: 8,
    durationMs: 60_000,
    costUsd: 0.9,
    inputTokens: 10,
    outputTokens: 2_000,
    cacheReadTokens: 500_000,
    cacheCreationTokens: 40_000,
  };

  it("succeeded incluye el resumen del agente como cita", () => {
    const body = t.succeeded(run, { prUrl: "https://x/pull/9", summary: "Agregué /health.\nTests en verde." });

    expect(body).toContain("**Resumen del agente**\n\n> Agregué /health.\n> Tests en verde.");
  });

  it("succeeded advierte si el PR quedó en borrador", () => {
    expect(t.succeeded(run, { prUrl: "u", draft: true })).toContain("borrador");
    expect(t.succeeded(run, { prUrl: "u", draft: false })).not.toContain("borrador");
  });

  it("succeeded y failed muestran el consumo", () => {
    for (const body of [t.succeeded(run, { prUrl: "u", usage }), t.failed(run, { reason: "x", usage })]) {
      expect(body).toContain("**Consumo:** claude-opus-5-5 · 8 turnos · 1 min 0 s");
    }
  });

  it("sin consumo no agrega la línea", () => {
    expect(t.succeeded(run, { prUrl: "u" })).not.toContain("Consumo");
  });
});

describe("commentTemplates.failed: qué hacer y PR", () => {
  it("muestra la sugerencia y el enlace al PR si existen", () => {
    const body = t.failed(run, { reason: "PR en borrador", hint: "Revisa el PR.", prUrl: "https://x/pull/5" });

    expect(body).toContain("**Qué hacer:** Revisa el PR.");
    expect(body).toContain("Pull request: https://x/pull/5");
  });

  it("sin sugerencia ni PR no agrega esas líneas", () => {
    const body = t.failed(run, { reason: "x" });

    expect(body).not.toContain("Qué hacer");
    expect(body).not.toContain("Pull request");
  });
});

describe("commentTemplates.failed: rama del agente", () => {
  it("enlaza la rama si existe", () => {
    const body = t.failed(run, { reason: "x", branchUrl: "https://github.com/x/y/tree/agent/issue-8" });

    expect(body).toContain("**Rama:** https://github.com/x/y/tree/agent/issue-8");
  });
});

describe("commentTemplates.failed: último progreso", () => {
  it("cita el último progreso del agente si existe", () => {
    const body = t.failed(run, { reason: "timeout", progress: "Escribiendo los tests\nde calc" });

    expect(body).toContain("**Último progreso del agente**\n\n> Escribiendo los tests\n> de calc");
  });
});

describe("commentTemplates.expiredRequeued", () => {
  it("explica el reintento automático por expiración en la cola", () => {
    const body = t.expiredRequeued(run, 24);

    expect(body).toContain("🔁 **Reintento automático:**");
    expect(body).toContain("más de 24 h");
    expect(body.startsWith(AGENT_COMMENT_MARKER)).toBe(true);
  });
});

describe("commentTemplates: metadatos y reintentos por límite de uso", () => {
  it("failed incluye la línea de metadatos tras la marca", () => {
    const body = t.failed(run, { reason: "límite", meta: { kind: "usage_limit", retryAt: 123 } });

    expect(body.split("\n").slice(0, 2)).toEqual([
      AGENT_COMMENT_MARKER,
      '<!-- agent-runner:meta {"kind":"usage_limit","retryAt":123} -->',
    ]);
  });

  it("usageLimitRetry indica el intento y lleva su metadato", () => {
    const body = t.usageLimitRetry(run, 2, 3);

    expect(body).toContain("intento 2 de 3");
    expect(body).toContain('"kind":"usage_limit_retry","attempt":2');
  });

  it("busyRetry y busyExhausted explican el límite de agentes y llevan su metadato", () => {
    expect(t.busyRetry(run, 1, 3)).toContain('"kind":"busy_retry","attempt":1');
    expect(t.busyRetry(run, 1, 3)).toMatch(/lugar libre.*intento 1 de 3/s);
    expect(t.busyExhausted(run, 3)).toContain('"kind":"busy_exhausted"');
  });

  it("dockerLoginRetry y dockerLoginExhausted explican la sesión de Docker y llevan su metadato", () => {
    expect(t.dockerLoginRetry(run, 1, 3)).toContain('"kind":"docker_login_retry","attempt":1');
    expect(t.dockerLoginRetry(run, 1, 3)).toMatch(/sesión de Docker.*intento 1 de 3/s);
    expect(t.dockerLoginExhausted(run, 3)).toContain('"kind":"docker_login_exhausted"');
    expect(t.dockerLoginExhausted(run, 3)).toContain("agent:ready");
  });

  it("usageLimitExhausted avisa y lleva su metadato", () => {
    const body = t.usageLimitExhausted(run, 3);

    expect(body).toContain("3 reintentos");
    expect(body).toContain('"kind":"usage_limit_exhausted"');
  });
});

