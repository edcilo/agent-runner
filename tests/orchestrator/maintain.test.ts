import { describe, expect, it, vi } from "vitest";
import { testConfig } from "../helpers/config.js";
import { metaComment } from "../../src/github/meta.js";
import { maintain, type MaintainDeps } from "../../src/orchestrator/maintain.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-10-10T12:00:00Z");
const OWN = "agent-docker-sandbox-test";

/** Config de prueba con logs en /logs y TASK.md en /work. */
function maintainConfig(env: Record<string, string> = {}) {
  const config = testConfig(env);
  return { ...config, workDir: "/work", agent: { ...config.agent, logsDir: "/logs" } };
}

function setup({
  sandboxes = [OWN, "edcilo-notes", "agent-otro-repo", "agent-issue-7"],
  logs = [] as { name: string; ageDays: number }[],
  work = [] as { name: string; ageDays: number; dir?: boolean }[],
  meta = undefined as { createdAt: string; mcp?: "static" } | undefined,
} = {}) {
  const removedPaths: string[] = [];
  const entries: Record<string, { name: string; path: string; mtimeMs: number; isDirectory: boolean }[]> = {
    "/logs": logs.map(({ name, ageDays }) => ({ name, path: `/logs/${name}`, mtimeMs: NOW - ageDays * DAY, isDirectory: false })),
    "/work": work.map(({ name, ageDays, dir = true }) => ({
      name,
      path: `/work/${name}`,
      mtimeMs: NOW - ageDays * DAY,
      isDirectory: dir,
    })),
  };
  const deps: MaintainDeps = {
    config: maintainConfig(),
    sbx: {
      list: vi.fn(async () => sandboxes),
      remove: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
      removeSecret: vi.fn(async () => {}),
    },
    sandboxState: { read: vi.fn(async () => meta), write: vi.fn(async () => {}), remove: vi.fn(async () => {}) },
    fs: {
      list: vi.fn(async (dir: string) => entries[dir] ?? []),
      remove: vi.fn(async (path: string) => void removedPaths.push(path)),
    },
    now: () => NOW,
    log: () => {},
  };
  return { deps, removedPaths };
}

function withGithub(
  deps: MaintainDeps,
  {
    working = [] as number[],
    ready = [] as number[],
    failed = [] as number[],
    labeledHoursAgo = {} as Record<number, number | undefined>,
  } = {},
) {
  deps.github = {
    openIssuesWithLabel: vi.fn(async (label: string) =>
      label === "agent:working" ? working : label === "agent:ready" ? ready : label === "agent:failed" ? failed : [],
    ),
    lastLabeledAt: vi.fn(async (issue: number) => {
      const hours = labeledHoursAgo[issue];
      return hours === undefined ? undefined : NOW - hours * 60 * 60 * 1000;
    }),
    recover: vi.fn(async () => ({ outcome: "recovered" as const, sandboxRemoved: false })),
    retrigger: vi.fn(async () => {}),
    orchestratorComments: vi.fn(async () => []),
    retryAutomatically: vi.fn(async () => {}),
    markRetriesExhausted: vi.fn(async () => {}),
    findOpenIssue: vi.fn(async () => undefined),
    createIssue: vi.fn(async () => 99),
    updateIssueBody: vi.fn(async () => {}),
    closeIssue: vi.fn(async () => {}),
  };
  return deps.github;
}

describe("maintain: limpieza", () => {
  it("elimina el sandbox de este repositorio sin metadatos, y no toca los de otros repos", async () => {
    const { deps } = setup();

    const report = await maintain(deps, { dryRun: false });

    expect(report.sandboxes).toEqual([OWN]);
    expect(deps.sbx.remove).toHaveBeenCalledTimes(1);
    expect(deps.sbx.remove).toHaveBeenCalledWith(OWN);
    expect(deps.sandboxState.remove).toHaveBeenCalled();
  });

  it("elimina el sandbox si pasó de AGENT_SANDBOX_MAX_AGE_DAYS", async () => {
    const { deps } = setup({ meta: { createdAt: new Date(NOW - 8 * DAY).toISOString() } });

    const report = await maintain(deps, { dryRun: false });

    expect(report.sandboxes).toEqual([OWN]);
    expect(deps.sbx.remove).toHaveBeenCalledWith(OWN);
  });

  it("un sandbox reciente se conserva: solo se detiene y se le quita el token", async () => {
    const { deps } = setup({ meta: { createdAt: new Date(NOW - 2 * DAY).toISOString(), mcp: "static" } });

    const report = await maintain(deps, { dryRun: false });

    expect(report.sandboxes).toEqual([]);
    expect(report.stoppedSandboxes).toEqual([OWN]);
    expect(deps.sbx.remove).not.toHaveBeenCalled();
    expect(deps.sbx.removeSecret).toHaveBeenCalledWith(OWN);
    expect(deps.sbx.stop).toHaveBeenCalledWith(OWN);
  });

  it("un sandbox reciente creado con MCP dinámico se elimina: el agente podría agregar servidores", async () => {
    const { deps } = setup({ meta: { createdAt: new Date(NOW - 2 * DAY).toISOString() } });

    const report = await maintain(deps, { dryRun: false });

    expect(report.sandboxes).toEqual([OWN]);
    expect(deps.sbx.remove).toHaveBeenCalledWith(OWN);
  });

  it("sin sandbox del repositorio no hace nada con sandboxes", async () => {
    const { deps } = setup({ sandboxes: ["agent-otro-repo"] });

    const report = await maintain(deps, { dryRun: false });

    expect(report.sandboxes).toEqual([]);
    expect(report.stoppedSandboxes).toEqual([]);
    expect(deps.sbx.stop).not.toHaveBeenCalled();
  });

  it("borra logs del agente con más de 30 días", async () => {
    const { deps, removedPaths } = setup({
      logs: [
        { name: "issue-8-2026-08-01T00-00-00-000Z.json", ageDays: 70 },
        { name: "issue-8-2026-08-01T00-00-00-000Z.events.jsonl", ageDays: 70 },
        { name: "issue-15-2026-10-10T05-50-14-718Z.json", ageDays: 0 },
        { name: "notas-personales.txt", ageDays: 90 },
      ],
    });

    const report = await maintain(deps, { dryRun: false });

    expect(report.logs).toEqual([
      "issue-8-2026-08-01T00-00-00-000Z.json",
      "issue-8-2026-08-01T00-00-00-000Z.events.jsonl",
    ]);
    expect(removedPaths).toEqual([
      "/logs/issue-8-2026-08-01T00-00-00-000Z.json",
      "/logs/issue-8-2026-08-01T00-00-00-000Z.events.jsonl",
    ]);
  });

  it("borra carpetas issue-<n> de TASK.md con más de 30 días, solo si son directorios", async () => {
    const { deps, removedPaths } = setup({
      work: [
        { name: "issue-4", ageDays: 45 },
        { name: "issue-15", ageDays: 2 },
        { name: "issue-9", ageDays: 45, dir: false },
        { name: "otra", ageDays: 45 },
      ],
    });

    const report = await maintain(deps, { dryRun: false });

    expect(report.workDirs).toEqual(["issue-4"]);
    expect(removedPaths).toEqual(["/work/issue-4"]);
  });

  it("respeta AGENT_RETENTION_DAYS", async () => {
    const { deps } = setup({ logs: [{ name: "issue-1-x.json", ageDays: 8 }] });
    deps.config = maintainConfig({ AGENT_RETENTION_DAYS: "7" });

    await expect(maintain(deps, { dryRun: false })).resolves.toMatchObject({ logs: ["issue-1-x.json"] });
  });

  it("dry-run reporta lo mismo sin eliminar nada", async () => {
    const { deps, removedPaths } = setup({
      logs: [{ name: "issue-8-old.json", ageDays: 70 }],
      work: [{ name: "issue-4", ageDays: 45 }],
    });

    const report = await maintain(deps, { dryRun: true });

    expect(report).toMatchObject({
      dryRun: true,
      sandboxes: [OWN],
      logs: ["issue-8-old.json"],
      workDirs: ["issue-4"],
    });
    expect(deps.sbx.remove).not.toHaveBeenCalled();
    expect(removedPaths).toEqual([]);
  });

  it("un error al eliminar un elemento se reporta y no detiene el resto", async () => {
    const { deps } = setup({ logs: [{ name: "issue-8-old.json", ageDays: 70 }] });
    vi.mocked(deps.sbx.remove).mockRejectedValueOnce(new Error("daemon caído"));

    const report = await maintain(deps, { dryRun: false });

    expect(report.sandboxes).toEqual([]);
    expect(report.errors).toEqual([`sandbox ${OWN}: daemon caído`]);
    expect(report.logs).toEqual(["issue-8-old.json"]);
  });
});

describe("maintain: tareas atascadas y expiradas", () => {
  it("recupera los issues abiertos en agent:working", async () => {
    const { deps } = setup({ sandboxes: [] });
    const github = withGithub(deps, { working: [12, 14] });

    const report = await maintain(deps, { dryRun: false });

    expect(report.recovered).toEqual([12, 14]);
    expect(github.recover).toHaveBeenCalledWith(12);
    expect(github.recover).toHaveBeenCalledWith(14);
  });

  it("vuelve a disparar agent:ready con más de 24 h", async () => {
    const { deps } = setup({ sandboxes: [] });
    const github = withGithub(deps, { ready: [20, 21, 22], labeledHoursAgo: { 20: 30, 21: 2 } });

    const report = await maintain(deps, { dryRun: false });

    expect(report.retriggered).toEqual([20]);
    expect(github.retrigger).toHaveBeenCalledTimes(1);
    expect(github.retrigger).toHaveBeenCalledWith(20);
  });

  it("respeta AGENT_READY_EXPIRY_HOURS", async () => {
    const { deps } = setup({ sandboxes: [] });
    deps.config = testConfig({ AGENT_READY_EXPIRY_HOURS: "1" });
    withGithub(deps, { ready: [21], labeledHoursAgo: { 21: 2 } });

    await expect(maintain(deps, { dryRun: false })).resolves.toMatchObject({ retriggered: [21] });
  });

  it("dry-run lista sin recuperar ni reintentar", async () => {
    const { deps } = setup({ sandboxes: [] });
    const github = withGithub(deps, { working: [12], ready: [20], labeledHoursAgo: { 20: 30 } });

    const report = await maintain(deps, { dryRun: true });

    expect(report).toMatchObject({ recovered: [12], retriggered: [20] });
    expect(github.recover).not.toHaveBeenCalled();
    expect(github.retrigger).not.toHaveBeenCalled();
  });

  it("un error en un issue se reporta y no detiene el resto", async () => {
    const { deps } = setup({ sandboxes: [] });
    const github = withGithub(deps, { working: [12, 14] });
    vi.mocked(github.recover).mockRejectedValueOnce(new Error("API caída"));

    const report = await maintain(deps, { dryRun: false });

    expect(report.recovered).toEqual([14]);
    expect(report.errors).toEqual(["recover #12: API caída"]);
  });

  it("sin dependencias de GitHub solo limpia", async () => {
    const { deps } = setup({ sandboxes: [] });

    await expect(maintain(deps, { dryRun: false })).resolves.toMatchObject({ recovered: [], retriggered: [] });
  });
});

describe("maintain: reintento tras usage_limit", () => {
  const limitComment = (retryAt: number) => ({
    user: { login: "edcilo" },
    body: `<!-- agent-runner -->\n${metaComment({ kind: "usage_limit", retryAt })}\n❌`,
    created_at: new Date(NOW - 2 * 60 * 60 * 1000).toISOString(),
  });

  it("reintenta un issue en agent:failed cuyo límite ya se reinició", async () => {
    const { deps } = setup({ sandboxes: [] });
    const github = withGithub(deps, { failed: [30] });
    vi.mocked(github.orchestratorComments).mockResolvedValue([limitComment(NOW - 1000)]);

    const report = await maintain(deps, { dryRun: false });

    expect(report.usageLimitRetries).toEqual([30]);
    expect(github.retryAutomatically).toHaveBeenCalledWith(30, "usage_limit", 1, 3);
  });

  it("reintenta un issue que falló por busy y lo reporta aparte", async () => {
    const { deps } = setup({ sandboxes: [] });
    const github = withGithub(deps, { failed: [31] });
    vi.mocked(github.orchestratorComments).mockResolvedValue([
      { user: { login: "edcilo" }, body: `<!-- agent-runner -->\n${metaComment({ kind: "busy" })}\n❌`, created_at: new Date(NOW - 60_000).toISOString() },
    ]);

    const report = await maintain(deps, { dryRun: false });

    expect(report.busyRetries).toEqual([31]);
    expect(report.usageLimitRetries).toEqual([]);
    expect(github.retryAutomatically).toHaveBeenCalledWith(31, "busy", 1, 3);
  });

  it("no reintenta antes de retryAt", async () => {
    const { deps } = setup({ sandboxes: [] });
    const github = withGithub(deps, { failed: [30] });
    vi.mocked(github.orchestratorComments).mockResolvedValue([limitComment(NOW + 60_000)]);

    await expect(maintain(deps, { dryRun: false })).resolves.toMatchObject({ usageLimitRetries: [] });
    expect(github.retryAutomatically).not.toHaveBeenCalled();
  });

  it("al agotar los reintentos lo avisa una vez", async () => {
    const { deps } = setup({ sandboxes: [] });
    deps.config = testConfig({ AGENT_USAGE_LIMIT_MAX_RETRIES: "1" });
    const github = withGithub(deps, { failed: [30] });
    vi.mocked(github.orchestratorComments).mockResolvedValue([
      { user: { login: "edcilo" }, body: `<!-- agent-runner -->\n${metaComment({ kind: "usage_limit_retry", attempt: 1 })}`, created_at: new Date(NOW - 3 * 3600_000).toISOString() },
      limitComment(NOW - 1000),
    ]);

    const report = await maintain(deps, { dryRun: false });

    expect(report.usageLimitExhausted).toEqual([30]);
    expect(github.markRetriesExhausted).toHaveBeenCalledWith(30, "usage_limit", 1);
  });

  it("dry-run no reintenta", async () => {
    const { deps } = setup({ sandboxes: [] });
    const github = withGithub(deps, { failed: [30] });
    vi.mocked(github.orchestratorComments).mockResolvedValue([limitComment(NOW - 1000)]);

    await expect(maintain(deps, { dryRun: true })).resolves.toMatchObject({ usageLimitRetries: [30] });
    expect(github.retryAutomatically).not.toHaveBeenCalled();
  });
});

describe("maintain: vencimiento de tokens", () => {
  const token = (name: string, daysLeft: number | undefined) => ({
    name,
    expiresAt: vi.fn(async () => (daysLeft === undefined ? undefined : NOW + daysLeft * DAY + 1000)),
  });

  it("reporta los tokens que vencen en 14 días o menos y abre el issue", async () => {
    const { deps } = setup({ sandboxes: [] });
    const github = withGithub(deps);
    deps.tokens = [token("AGENT_GH_TOKEN", 10), token("AGENT_SANDBOX_GH_TOKEN", 60)];

    const report = await maintain(deps, { dryRun: false });

    expect(report.expiringTokens).toEqual([
      { name: "AGENT_GH_TOKEN", expiresAt: new Date(NOW + 10 * DAY + 1000).toISOString(), daysLeft: 10 },
    ]);
    expect(report.tokenIssue).toBe("created");
    expect(github.createIssue).toHaveBeenCalledWith("Rotar tokens del agente", expect.stringContaining("AGENT_GH_TOKEN"));
  });

  it("si el issue ya existe, actualiza el cuerpo solo cuando cambia", async () => {
    const { deps } = setup({ sandboxes: [] });
    const github = withGithub(deps);
    deps.tokens = [token("AGENT_GH_TOKEN", 10)];
    vi.mocked(github.findOpenIssue).mockResolvedValue({ number: 40, body: "viejo" });

    await expect(maintain(deps, { dryRun: false })).resolves.toMatchObject({ tokenIssue: "updated" });
    expect(github.updateIssueBody).toHaveBeenCalledWith(40, expect.stringContaining("| 10 |"));

    const body = vi.mocked(github.updateIssueBody).mock.calls[0]![1];
    vi.mocked(github.findOpenIssue).mockResolvedValue({ number: 40, body });
    vi.mocked(github.updateIssueBody).mockClear();

    await expect(maintain(deps, { dryRun: false })).resolves.toMatchObject({ tokenIssue: "unchanged" });
    expect(github.updateIssueBody).not.toHaveBeenCalled();
  });

  it("respeta AGENT_TOKEN_EXPIRY_WARN_DAYS y omite tokens sin vencimiento", async () => {
    const { deps } = setup({ sandboxes: [] });
    deps.config = testConfig({ AGENT_TOKEN_EXPIRY_WARN_DAYS: "5" });
    const github = withGithub(deps);
    deps.tokens = [token("AGENT_GH_TOKEN", 10), token("OTRO", undefined)];

    const report = await maintain(deps, { dryRun: false });

    expect(report.expiringTokens).toEqual([]);
    expect(report.tokenIssue).toBeUndefined();
    expect(github.createIssue).not.toHaveBeenCalled();
  });

  it("dry-run reporta sin abrir el issue", async () => {
    const { deps } = setup({ sandboxes: [] });
    const github = withGithub(deps);
    deps.tokens = [token("AGENT_GH_TOKEN", 3)];

    const report = await maintain(deps, { dryRun: true });

    expect(report.expiringTokens).toHaveLength(1);
    expect(github.createIssue).not.toHaveBeenCalled();
  });

  it("un error al leer un token se reporta sin mostrar el token", async () => {
    const { deps } = setup({ sandboxes: [] });
    withGithub(deps);
    deps.tokens = [{ name: "AGENT_SANDBOX_GH_TOKEN", expiresAt: vi.fn(async () => Promise.reject(new Error("HTTP 502"))) }];

    const report = await maintain(deps, { dryRun: false });

    expect(report.errors).toEqual(["token AGENT_SANDBOX_GH_TOKEN: HTTP 502"]);
  });

  const badCredentials = () => Object.assign(new Error("Bad credentials"), { status: 401 });

  it("un token inválido (401) abre el issue y no cuenta como error", async () => {
    const { deps } = setup({ sandboxes: [] });
    const github = withGithub(deps);
    deps.tokens = [
      token("AGENT_GH_TOKEN", 60),
      { name: "AGENT_SANDBOX_GH_TOKEN", expiresAt: vi.fn(async () => Promise.reject(badCredentials())) },
    ];

    const report = await maintain(deps, { dryRun: false });

    expect(report.invalidTokens).toEqual(["AGENT_SANDBOX_GH_TOKEN"]);
    expect(report.errors).toEqual([]);
    expect(report.tokenIssue).toBe("created");
    expect(github.createIssue).toHaveBeenCalledWith(
      "Rotar tokens del agente",
      expect.stringContaining("| `AGENT_SANDBOX_GH_TOKEN` | — | inválido |"),
    );
  });

  it("con todos los tokens bien, cierra el issue abierto", async () => {
    const { deps } = setup({ sandboxes: [] });
    const github = withGithub(deps);
    deps.tokens = [token("AGENT_GH_TOKEN", 60), token("AGENT_SANDBOX_GH_TOKEN", 90)];
    vi.mocked(github.findOpenIssue).mockImplementation(async (title) =>
      title === "Rotar tokens del agente" ? { number: 41, body: "x" } : undefined,
    );

    const report = await maintain(deps, { dryRun: false });

    expect(report.tokenIssueClosed).toBe(41);
    expect(github.closeIssue).toHaveBeenCalledWith(41, expect.stringContaining("Los tokens del agente funcionan"));
  });

  it("no cierra el issue si un token no se pudo leer, ni en dry-run", async () => {
    const { deps } = setup({ sandboxes: [] });
    const github = withGithub(deps);
    vi.mocked(github.findOpenIssue).mockImplementation(async (title) =>
      title === "Rotar tokens del agente" ? { number: 41, body: "x" } : undefined,
    );
    deps.tokens = [{ name: "AGENT_GH_TOKEN", expiresAt: vi.fn(async () => Promise.reject(new Error("HTTP 502"))) }];

    await maintain(deps, { dryRun: false });
    deps.tokens = [token("AGENT_GH_TOKEN", 60)];
    await maintain(deps, { dryRun: true });

    expect(github.closeIssue).not.toHaveBeenCalled();
  });

  it("el resumen cuenta los tokens inválidos", async () => {
    const { deps } = setup({ sandboxes: [] });
    withGithub(deps);
    deps.tokens = [{ name: "AGENT_GH_TOKEN", expiresAt: vi.fn(async () => Promise.reject(badCredentials())) }];
    const logs: string[] = [];
    deps.log = (message) => logs.push(message);

    await maintain(deps, { dryRun: false });

    expect(logs.join("\n")).toContain("tokens inválidos: 1");
  });
});


describe("maintain: sesión de Docker caducada en sbx (Fase 9)", () => {
  const raw = '"sbx ls" terminó con código 1: error: not signed in to Docker';
  const expired = (deps: MaintainDeps) => vi.mocked(deps.sbx.list).mockRejectedValue(new Error(raw));

  it("no se cae: omite el sandbox, sigue con limpieza, tareas y tokens, y abre el issue", async () => {
    const { deps, removedPaths } = setup({ logs: [{ name: "issue-3-2026-09-01.json", ageDays: 40 }] });
    expired(deps);
    const github = withGithub(deps, { working: [5] });
    deps.tokens = [{ name: "AGENT_GH_TOKEN", expiresAt: vi.fn(async () => NOW + 3 * DAY + 1000) }];

    const report = await maintain(deps, { dryRun: false });

    expect(report.dockerLogin).toEqual({ error: raw, issue: "created" });
    expect(deps.sbx.stop).not.toHaveBeenCalled();
    expect(deps.sbx.remove).not.toHaveBeenCalled();
    expect(report.sandboxes).toEqual([]);
    expect(removedPaths).toEqual(["/logs/issue-3-2026-09-01.json"]);
    expect(report.recovered).toEqual([5]);
    expect(report.tokenIssue).toBe("created");
    expect(github.findOpenIssue).toHaveBeenCalledWith("Iniciar sesión en Docker (`sbx login`)");
    expect(github.createIssue).toHaveBeenCalledWith(
      "Iniciar sesión en Docker (`sbx login`)",
      expect.stringContaining("sbx login"),
    );
    expect(report.errors).toEqual([]);
  });

  it("con el issue abierto, solo actualiza el cuerpo si cambió el error", async () => {
    const { deps } = setup();
    expired(deps);
    const github = withGithub(deps);
    vi.mocked(github.findOpenIssue).mockResolvedValue({ number: 50, body: "viejo" });

    await expect(maintain(deps, { dryRun: false })).resolves.toMatchObject({ dockerLogin: { issue: "updated" } });
    const body = vi.mocked(github.updateIssueBody).mock.calls[0]![1];
    expect(body).toContain(raw);

    vi.mocked(github.findOpenIssue).mockResolvedValue({ number: 50, body });
    vi.mocked(github.updateIssueBody).mockClear();
    await expect(maintain(deps, { dryRun: false })).resolves.toMatchObject({ dockerLogin: { issue: "unchanged" } });
    expect(github.updateIssueBody).not.toHaveBeenCalled();
    expect(github.createIssue).not.toHaveBeenCalled();
  });

  it("la línea de resumen distingue los reintentos del estado de la sesión", async () => {
    const { deps } = setup();
    expired(deps);
    const logs: string[] = [];
    deps.log = (message) => void logs.push(message);

    await maintain(deps, { dryRun: true });

    const summary = logs.at(-1) ?? "";
    expect(summary).toContain("tras `sbx login`: 0 (agotadas 0)");
    expect(summary).toContain("sesión de Docker: caducada");
    expect(summary.match(/sesión de Docker/g)).toHaveLength(1);
  });

  it("en dry-run o sin GitHub lo reporta sin tocar el issue", async () => {
    for (const dryRun of [true, false]) {
      const { deps } = setup();
      expired(deps);
      const github = dryRun ? withGithub(deps) : undefined;

      const report = await maintain(deps, { dryRun });

      expect(report.dockerLogin).toEqual({ error: raw });
      if (github) expect(github.findOpenIssue).not.toHaveBeenCalled();
    }
  });

  it("un error al abrir el issue se reporta sin perder el aviso", async () => {
    const { deps } = setup();
    expired(deps);
    const github = withGithub(deps);
    vi.mocked(github.createIssue).mockRejectedValue(new Error("HTTP 502"));

    const report = await maintain(deps, { dryRun: false });

    expect(report.dockerLogin).toEqual({ error: raw });
    expect(report.errors).toEqual(["issue de sesión de Docker: HTTP 502"]);
  });

  it("otros errores de sbx siguen deteniendo el mantenimiento", async () => {
    const { deps } = setup();
    vi.mocked(deps.sbx.list).mockRejectedValue(new Error('"sbx ls" terminó con código 1: daemon not running'));

    await expect(maintain(deps, { dryRun: false })).rejects.toThrow("daemon not running");
  });

  const dockerLoginFailed = (at: number) => ({
    user: { login: "edcilo" },
    body: `<!-- agent-runner -->\n${metaComment({ kind: "docker_login" })}\n❌`,
    created_at: new Date(at).toISOString(),
  });

  it("mientras siga caducada no reintenta las tareas docker_login", async () => {
    const { deps } = setup();
    expired(deps);
    const github = withGithub(deps, { failed: [33] });
    vi.mocked(github.orchestratorComments).mockResolvedValue([dockerLoginFailed(NOW - 2 * 60 * 60 * 1000)]);

    const report = await maintain(deps, { dryRun: false });

    expect(github.retryAutomatically).not.toHaveBeenCalled();
    expect(github.markRetriesExhausted).not.toHaveBeenCalled();
    expect(report.dockerLoginRetries).toEqual([]);
    expect(github.closeIssue).not.toHaveBeenCalled();
  });

  it("al responder sbx cierra el issue y reintenta las tareas docker_login", async () => {
    const { deps } = setup({ sandboxes: [] });
    const github = withGithub(deps, { failed: [33] });
    vi.mocked(github.orchestratorComments).mockResolvedValue([dockerLoginFailed(NOW - 2 * 60 * 60 * 1000)]);
    vi.mocked(github.findOpenIssue).mockImplementation(async (title: string) =>
      title === "Iniciar sesión en Docker (`sbx login`)" ? { number: 50, body: "x" } : undefined,
    );

    const report = await maintain(deps, { dryRun: false });

    expect(report.dockerLogin).toBeUndefined();
    expect(report.dockerLoginRetries).toEqual([33]);
    expect(github.retryAutomatically).toHaveBeenCalledWith(33, "docker_login", 1, 3);
    expect(report.dockerLoginIssueClosed).toBe(50);
    expect(github.closeIssue).toHaveBeenCalledWith(50, expect.stringContaining("`sbx` vuelve a responder"));
  });

  it("agotados los reintentos lo avisa y lo reporta aparte", async () => {
    const { deps } = setup({ sandboxes: [] });
    const github = withGithub(deps, { failed: [33] });
    vi.mocked(github.orchestratorComments).mockResolvedValue([
      { ...dockerLoginFailed(NOW - 5 * 60 * 60 * 1000), body: `<!-- agent-runner -->\n${metaComment({ kind: "docker_login_retry", attempt: 3 })}` },
      dockerLoginFailed(NOW - 60 * 60 * 1000),
    ]);
    deps.config = { ...deps.config, agent: { ...deps.config.agent, usageLimitMaxRetries: 1 } };

    const report = await maintain(deps, { dryRun: false });

    expect(report.dockerLoginExhausted).toEqual([33]);
    expect(github.markRetriesExhausted).toHaveBeenCalledWith(33, "docker_login", 1);
  });

  it("sin issue abierto no cierra nada; en dry-run no lo busca", async () => {
    for (const dryRun of [false, true]) {
      const { deps } = setup({ sandboxes: [] });
      const github = withGithub(deps);

      const report = await maintain(deps, { dryRun });

      expect(report.dockerLoginIssueClosed).toBeUndefined();
      expect(github.closeIssue).not.toHaveBeenCalled();
      if (dryRun) expect(github.findOpenIssue).not.toHaveBeenCalled();
    }
  });

  it("un error al cerrar el issue se reporta", async () => {
    const { deps } = setup({ sandboxes: [] });
    const github = withGithub(deps);
    vi.mocked(github.findOpenIssue).mockResolvedValue({ number: 50, body: "x" });
    vi.mocked(github.closeIssue).mockRejectedValue(new Error("HTTP 502"));

    const report = await maintain(deps, { dryRun: false });

    expect(report.errors).toEqual(["issue de sesión de Docker: HTTP 502"]);
  });
});
