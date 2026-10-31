import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SlotOwner } from "../../src/sandbox/slots.js";
import { formatRunProgress, readRunProgress, runProgressJson, type RunProgress } from "../../src/sandbox/run-progress.js";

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
      startedAt: "2026-10-29T12:53:49.981Z",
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

const line = (at: string, kind: "text" | "tool", text: string, failed = false) => ({
  at,
  kind,
  text,
  ...(failed ? { failed } : {}),
});

const runningRun: RunProgress = {
  issue: 16,
  state: "running",
  eventsFile: "/logs/issue-16-2026-10-29T12-53-49-981Z.events.jsonl",
  startedAt: "2026-10-29T12:53:49.981Z",
  slotSince: "2026-10-29T12:53:45.000Z",
  progress: {
    model: "claude-opus-5-5",
    firstEventAt: "2026-10-29T12:53:58.378Z",
    lastEventAt: "2026-10-29T12:54:30.000Z",
    turns: 2,
    tokens: 45_300,
    lines: [
      line("2026-10-29T12:53:58.378Z", "tool", "Bash Lee la tarea"),
      line("2026-10-29T12:54:23.147Z", "tool", "Edit `scripts/initials.sh`", true),
      line("2026-10-29T12:54:30.000Z", "text", "Corrijo el script."),
    ],
  },
};

const finishedRun: RunProgress = {
  ...runningRun,
  state: "finished",
  progress: {
    ...runningRun.progress,
    result: { ok: true, subtype: "success", numTurns: 6, durationMs: 57_298, costUsd: 0.3455, tokens: 208_569 },
  },
  record: record(16, "2026-10-29T12:53:49.981Z", "2026-10-29T12:54:49.768Z") as never,
  prUrl: `https://github.com/${REPO}/pull/17`,
};

describe("formatRunProgress", () => {
  const now = Date.parse("2026-10-29T12:56:49.981Z");

  it("en curso: encabezado con tiempo transcurrido y tokens aproximados, y una línea por acción", () => {
    expect(formatRunProgress(runningRun, { repo: REPO, now }).split("\n")).toEqual([
      `#16 · ${REPO} · en curso`,
      "Modelo claude-opus-5-5 · inicio 2026-10-29 12:53:49Z · lleva 3 min 0 s",
      "2 turnos · ≈ 45.3 k tokens (el costo se sabe al terminar)",
      "",
      "12:53:58  🔧 Bash Lee la tarea",
      "12:54:23  🔧 Edit `scripts/initials.sh` ✗",
      "12:54:30  💬 Corrijo el script.",
      "",
      `Log: ${runningRun.eventsFile}`,
    ]);
  });

  it("terminada con éxito: duración, tokens exactos, costo y PR", () => {
    const text = formatRunProgress(finishedRun, { repo: REPO, now });

    expect(text).toContain(`#16 · ${REPO} · terminada ✅`);
    expect(text).toContain("inicio 2026-10-29 12:53:49Z · duró 1 min 0 s");
    expect(text).toContain("6 turnos · 208.6 k tokens · ≈ $0.35 USD");
    expect(text).toContain(`PR: https://github.com/${REPO}/pull/17`);
  });

  it("terminada con fallo: el tipo y el motivo del registro; sin registro, el subtipo del resultado", () => {
    const failed = {
      ...finishedRun,
      record: { ...finishedRun.record!, result: { status: "failure", kind: "timeout", reason: "Se agotó el tiempo" } },
    } as RunProgress;
    expect(formatRunProgress(failed, { repo: REPO, now })).toContain("terminada ✗ (timeout): Se agotó el tiempo");

    const { record: _record, prUrl: _prUrl, ...noRecord } = finishedRun;
    const maxTurns = {
      ...noRecord,
      progress: { ...noRecord.progress, result: { ...noRecord.progress.result!, ok: false, subtype: "error_max_turns" } },
    };
    expect(formatRunProgress(maxTurns, { repo: REPO, now })).toContain("terminada ✗ (error_max_turns)");
  });

  it("interrumpida y preparando", () => {
    const interrupted = formatRunProgress({ ...runningRun, state: "interrupted" }, { repo: REPO, now });
    expect(interrupted).toContain("interrumpida (no terminó y ya no ocupa un lugar)");
    expect(interrupted).toContain("último evento 12:54:30Z");

    expect(
      formatRunProgress(
        { issue: 16, state: "starting", slotSince: "2026-10-29T12:56:00.000Z", progress: { turns: 0, tokens: 0, lines: [] } },
        { repo: REPO, now },
      ).split("\n"),
    ).toEqual([
      `#16 · ${REPO} · preparando (ocupa un lugar desde 12:56:00Z)`,
      "Sincroniza el repositorio y prepara el sandbox; el agente todavía no empieza.",
    ]);
  });

  it("por defecto las últimas 20 líneas, con aviso de las ocultas; --all las muestra todas", () => {
    const many = Array.from({ length: 25 }, (_, i) =>
      line(`2026-10-29T12:54:${String(i).padStart(2, "0")}.000Z`, "tool", `Bash paso ${i + 1}`),
    );
    const run = { ...runningRun, progress: { ...runningRun.progress, lines: many } };

    const text = formatRunProgress(run, { repo: REPO, now });
    expect(text).toContain("… 5 líneas anteriores (--all para verlas)");
    expect(text).not.toContain("paso 5\n");
    expect(text).toContain("12:54:05  🔧 Bash paso 6");
    expect(formatRunProgress(run, { repo: REPO, now, all: true })).toContain("12:54:00  🔧 Bash paso 1");
  });

  it("sin líneas todavía", () => {
    const run = { ...runningRun, progress: { turns: 0, tokens: 0, lines: [] } };
    expect(formatRunProgress(run, { repo: REPO, now })).toContain("(sin actividad del agente todavía)");
  });
});

describe("runProgressJson", () => {
  it("estado, encabezado y líneas, sin el registro completo", () => {
    expect(runProgressJson(finishedRun, REPO)).toEqual({
      repo: REPO,
      issue: 16,
      state: "finished",
      startedAt: "2026-10-29T12:53:49.981Z",
      slotSince: "2026-10-29T12:53:45.000Z",
      eventsFile: finishedRun.eventsFile,
      model: "claude-opus-5-5",
      turns: 2,
      tokens: 45_300,
      result: finishedRun.progress.result,
      outcome: { status: "success" },
      prUrl: `https://github.com/${REPO}/pull/17`,
      lines: finishedRun.progress.lines,
    });
  });

  it("con fallo incluye tipo y motivo; en curso no lleva resultado", () => {
    const failed = {
      ...finishedRun,
      record: { ...finishedRun.record!, result: { status: "failure", kind: "timeout", reason: "Se agotó" } },
    } as RunProgress;
    expect(runProgressJson(failed, REPO)).toMatchObject({ outcome: { status: "failure", kind: "timeout", reason: "Se agotó" } });

    const json = runProgressJson(runningRun, REPO);
    expect(json).not.toHaveProperty("result");
    expect(json).not.toHaveProperty("outcome");
  });
});
