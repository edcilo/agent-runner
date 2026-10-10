import { mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRunLog, readRecentRuns, type RunRecord } from "../../src/sandbox/run-log.js";

const record: RunRecord = {
  issue: 8,
  startedAt: "2026-10-09T17:18:05.000Z",
  finishedAt: "2026-10-09T17:19:30.123Z",
  durationMs: 85_123,
  model: "claude-opus-5-5",
  sandbox: "agent-issue-8",
  mirrorSha: "2a3a368",
  result: { status: "success", prUrl: "https://github.com/x/y/pull/9" },
  claude: { exitCode: 0, timedOut: false, stderr: "", events: 8, eventsFile: "/logs/issue-8-x.events.jsonl" },
};

describe("createRunLog", () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("escribe el registro como JSON con nombre issue-<n>-<fecha> y devuelve la ruta", async () => {
    dir = await mkdtemp(join(tmpdir(), "agent-runner-logs-"));
    const logs = join(dir, "logs");

    const path = await createRunLog(logs).write(record);

    expect(path).toBe(join(logs, "issue-8-2026-10-09T17-19-30-123Z.json"));
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual(record);
    expect(await readdir(logs)).toEqual(["issue-8-2026-10-09T17-19-30-123Z.json"]);
  });

  it("crea el archivo con permisos solo para el usuario (0600)", async () => {
    dir = await mkdtemp(join(tmpdir(), "agent-runner-logs-"));

    const path = await createRunLog(dir).write(record);

    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });
});

describe("createRunLog.openEvents", () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("escribe los eventos a medida que llegan en issue-<n>-<fecha>.events.jsonl (0600)", async () => {
    dir = await mkdtemp(join(tmpdir(), "agent-runner-logs-"));
    const events = await createRunLog(dir).openEvents(8, "2026-10-10T05:49:24.515Z");

    events.write('{"type":"system"}\n');
    events.write('{"type":"assistant"}\n');
    await events.close();

    expect(events.path).toBe(join(dir, "issue-8-2026-10-10T05-49-24-515Z.events.jsonl"));
    expect(await readFile(events.path, "utf8")).toBe('{"type":"system"}\n{"type":"assistant"}\n');
    expect((await stat(events.path)).mode & 0o777).toBe(0o600);
  });
});

describe("readRecentRuns", () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("lee los registros JSON más recientes primero, ignorando eventos y archivos rotos", async () => {
    dir = await mkdtemp(join(tmpdir(), "agent-runner-recent-"));
    const log = createRunLog(dir);
    await log.write({ ...record, issue: 1, finishedAt: "2026-10-08T10:00:00.000Z" });
    await log.write({ ...record, issue: 2, finishedAt: "2026-10-10T10:00:00.000Z" });
    await log.write({ ...record, issue: 3, finishedAt: "2026-10-09T10:00:00.000Z" });
    const events = await log.openEvents(2, "2026-10-10T09:00:00.000Z");
    events.write('{"type":"system"}\n');
    await events.close();
    await writeFile(join(dir, "issue-9-roto.json"), "{no es json");

    const runs = await readRecentRuns(dir, 2);

    expect(runs.map((run) => run.issue)).toEqual([2, 3]);
  });

  it("devuelve [] si el directorio no existe", async () => {
    await expect(readRecentRuns("/no/existe/agent-runner", 5)).resolves.toEqual([]);
  });
});

