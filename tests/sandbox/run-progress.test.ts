import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SlotOwner } from "../../src/sandbox/slots.js";
import { readRunProgress } from "../../src/sandbox/run-progress.js";

const REPO = "edcilo/agent-runner-e2e";

const jsonl = (list: object[]) => list.map((event) => JSON.stringify(event)).join("\n") + "\n";

const working = [
  { type: "system", subtype: "init", model: "claude-opus-5-5", cwd: "/w" },
  {
    type: "assistant",
    timestamp: "2026-10-29T12:54:00.000Z",
    parent_tool_use_id: null,
    message: { id: "m1", content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }] },
  },
];

const result = {
  type: "result",
  subtype: "success",
  is_error: false,
  result: "Listo",
  num_turns: 1,
  duration_ms: 1000,
  total_cost_usd: 0.1,
  usage: { input_tokens: 10, output_tokens: 5 },
  modelUsage: { "claude-opus-5-5": {} },
};

function record(issue: number, startedAt: string, finishedAt: string, extra: object = {}) {
  return {
    issue,
    startedAt,
    finishedAt,
    durationMs: 60_000,
    model: "claude-opus-5-5",
    sandbox: "agent-agent-runner-e2e",
    mirrorSha: "abc",
    result: { status: "success", prUrl: `https://github.com/${REPO}/pull/17` },
    claude: { exitCode: 0, timedOut: false, stderr: "", events: 3 },
    ...extra,
  };
}

const owner = (issue: number, startedAt: string, repo = REPO): SlotOwner => ({ repo, issue, pid: 1, startedAt });

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "run-progress-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function read(issue: number, busy: SlotOwner[] = []) {
  return readRunProgress({ logsDir: dir, repo: REPO, busy: async () => busy }, issue);
}

describe("readRunProgress", () => {
  it("sin ejecuciones ni lugar ocupado devuelve undefined (también si no existe la carpeta)", async () => {
    await writeFile(join(dir, "issue-160-2026-10-29T12-00-00-000Z.events.jsonl"), jsonl(working));

    await expect(read(16)).resolves.toBeUndefined();
    await expect(
      readRunProgress({ logsDir: join(dir, "no-existe"), repo: REPO, busy: async () => [] }, 16),
    ).resolves.toBeUndefined();
  });

  it("toma la ejecución más reciente del issue y la marca en curso si ocupa un lugar", async () => {
    await writeFile(join(dir, "issue-16-2026-10-29T10-00-00-000Z.events.jsonl"), jsonl([...working, result]));
    await writeFile(join(dir, "issue-16-2026-10-29T12-53-49-981Z.events.jsonl"), jsonl(working));

    const run = await read(16, [owner(16, "2026-10-29T12:53:40.000Z")]);

    expect(run).toMatchObject({
      issue: 16,
      state: "running",
      eventsFile: join(dir, "issue-16-2026-10-29T12-53-49-981Z.events.jsonl"),
      slotSince: "2026-10-29T12:53:40.000Z",
      progress: { model: "claude-opus-5-5", turns: 1 },
    });
    expect(run?.progress.result).toBeUndefined();
    expect(run?.record).toBeUndefined();
  });

  it("un lugar de otro repo o de otro issue no cuenta: sin resultado queda interrumpida", async () => {
    await writeFile(join(dir, "issue-16-2026-10-29T12-53-49-981Z.events.jsonl"), jsonl(working));

    const run = await read(16, [owner(16, "2026-10-29T12:53:40.000Z", "edcilo/otro"), owner(17, "2026-10-29T12:53:40.000Z")]);

    expect(run).toMatchObject({ state: "interrupted" });
    expect(run).not.toHaveProperty("slotSince");
  });

  it("terminada: con evento result y el .json final de esa ejecución (con su PR)", async () => {
    await writeFile(join(dir, "issue-16-2026-10-29T12-53-49-981Z.events.jsonl"), jsonl([...working, result]));
    await writeFile(
      join(dir, "issue-16-2026-10-29T12-54-49-768Z.json"),
      JSON.stringify(record(16, "2026-10-29T12:53:49.981Z", "2026-10-29T12:54:49.768Z")),
    );
    // De otra ejecución del mismo issue: no se confunde.
    await writeFile(
      join(dir, "issue-16-2026-10-29T10-01-00-000Z.json"),
      JSON.stringify(record(16, "2026-10-29T10:00:00.000Z", "2026-10-29T10:01:00.000Z", { result: { status: "failure" } })),
    );

    const run = await read(16);

    expect(run).toMatchObject({
      state: "finished",
      prUrl: `https://github.com/${REPO}/pull/17`,
      record: { finishedAt: "2026-10-29T12:54:49.768Z" },
      progress: { result: { ok: true, costUsd: 0.1 } },
    });
  });

  it("terminada también sin evento result si ya está el .json final (p. ej. timeout)", async () => {
    await writeFile(join(dir, "issue-16-2026-10-29T12-53-49-981Z.events.jsonl"), jsonl(working));
    await writeFile(
      join(dir, "issue-16-2026-10-29T13-23-50-000Z.json"),
      JSON.stringify(
        record(16, "2026-10-29T12:53:49.981Z", "2026-10-29T13:23:50.000Z", {
          result: { status: "failure", kind: "timeout", reason: "Se agotó el tiempo" },
        }),
      ),
    );

    await expect(read(16)).resolves.toMatchObject({ state: "finished", record: { result: { kind: "timeout" } } });
    await expect(read(16)).resolves.not.toHaveProperty("prUrl");
  });

  it("preparando: ocupa un lugar pero aún no abre el log (sin ejecuciones o con una anterior)", async () => {
    await expect(read(16, [owner(16, "2026-10-29T14:00:00.000Z")])).resolves.toEqual({
      issue: 16,
      state: "starting",
      slotSince: "2026-10-29T14:00:00.000Z",
      progress: { turns: 0, tokens: 0, lines: [] },
    });

    await writeFile(join(dir, "issue-16-2026-10-29T12-53-49-981Z.events.jsonl"), jsonl([...working, result]));
    await expect(read(16, [owner(16, "2026-10-29T14:00:00.000Z")])).resolves.toMatchObject({
      state: "starting",
      progress: { turns: 0, lines: [] },
    });
  });

  it("ignora .json ilegibles", async () => {
    await writeFile(join(dir, "issue-16-2026-10-29T12-53-49-981Z.events.jsonl"), jsonl(working));
    await writeFile(join(dir, "issue-16-2026-10-29T12-54-49-768Z.json"), "{roto");

    await expect(read(16)).resolves.toMatchObject({ state: "interrupted" });
  });
});
