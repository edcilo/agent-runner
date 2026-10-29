import { describe, expect, it, vi } from "vitest";
import { testConfig } from "../helpers/config.js";
import type { StatusKey } from "../../src/github/board.js";
import type { RawIssue } from "../../src/github/issues.js";
import { createMaintenanceActions, type MaintenanceActionDeps } from "../../src/orchestrator/maintenance-actions.js";

function setup(labels: string[]) {
  const state = { labels: [...labels], comments: [] as string[], moves: [] as StatusKey[], order: [] as string[] };
  const deps: MaintenanceActionDeps = {
    config: testConfig(),
    issues: {
      getIssue: vi.fn(
        async (): Promise<RawIssue> => ({
          number: 5,
          title: "x",
          html_url: "u",
          state: "open",
          user: { login: "edcilo" },
          labels: state.labels.map((name) => ({ name })),
        }),
      ),
    },
    labels: {
      addLabels: vi.fn(async (_n: number, add: string[]) => {
        state.labels.push(...add);
        state.order.push(`+${add.join(",")}`);
      }),
      removeLabel: vi.fn(async (_n: number, label: string) => {
        state.labels = state.labels.filter((l) => l !== label);
        state.order.push(`-${label}`);
      }),
    },
    board: {
      moveIssue: vi.fn(async (_n: number, status: StatusKey) => {
        state.moves.push(status);
        state.order.push(`board:${status}`);
      }),
    },
    comments: {
      createComment: vi.fn(async (_n: number, body: string) => {
        state.comments.push(body);
        state.order.push("comment");
      }),
    },
    run: { url: "https://run/9", runner: "mac-agent" },
  };
  return { actions: createMaintenanceActions(deps), state };
}

describe("createMaintenanceActions", () => {
  it("retrigger comenta, mueve la tarjeta a Ready y vuelve a poner agent:ready al final", async () => {
    const { actions, state } = setup(["agent:ready"]);

    await actions.retrigger(5);

    expect(state.order).toEqual(["comment", "board:ready", "-agent:ready", "+agent:ready"]);
    expect(state.comments[0]).toContain("Reintento automático");
    expect(state.labels).toEqual(["agent:ready"]);
  });

  it("retryAutomatically comenta el intento, mueve a Ready y deja solo agent:ready", async () => {
    const { actions, state } = setup(["agent:failed", "bug"]);

    await actions.retryAutomatically(5, "usage_limit", 2, 3);

    expect(state.comments[0]).toContain("intento 2 de 3");
    expect(state.moves).toEqual(["ready"]);
    expect(state.labels.sort()).toEqual(["agent:ready", "bug"]);
    // La etiqueta, que dispara la ejecución, llega después del comentario y de la tarjeta.
    expect(state.order.slice(0, 3)).toEqual(["comment", "board:ready", "+agent:ready"]);
  });

  it("con busy usa su propio comentario", async () => {
    const { actions, state } = setup(["agent:failed"]);

    await actions.retryAutomatically(5, "busy", 1, 3);
    await actions.markRetriesExhausted(5, "busy", 3);

    expect(state.comments[0]).toContain('"kind":"busy_retry"');
    expect(state.comments[1]).toContain('"kind":"busy_exhausted"');
  });

  it("con docker_login usa su propio comentario", async () => {
    const { actions, state } = setup(["agent:failed"]);

    await actions.retryAutomatically(5, "docker_login", 1, 3);
    await actions.markRetriesExhausted(5, "docker_login", 3);

    expect(state.comments[0]).toContain('"kind":"docker_login_retry"');
    expect(state.comments[1]).toContain('"kind":"docker_login_exhausted"');
    expect(state.labels).toEqual(["agent:ready"]);
  });

  it("markRetriesExhausted solo comenta", async () => {
    const { actions, state } = setup(["agent:failed"]);

    await actions.markRetriesExhausted(5, "usage_limit", 3);

    expect(state.comments[0]).toContain("3 reintentos");
    expect(state.moves).toEqual([]);
    expect(state.labels).toEqual(["agent:failed"]);
  });
});
