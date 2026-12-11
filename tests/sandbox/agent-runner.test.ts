import { describe, expect, it, vi } from "vitest";
import type { BranchCommit } from "../../src/github/main-guard.js";
import type { Task } from "../../src/github/task.js";
import { createSandboxAgent, type SandboxAgentDeps, type SandboxAgentOptions } from "../../src/sandbox/agent-runner.js";
import { buildReleaseCommand, buildResetCommand, DISK_FULL_EXIT, type SandboxMeta } from "../../src/sandbox/lifecycle.js";
import { buildSetupCommand } from "../../src/sandbox/prompts.js";
import type { SbxClient } from "../../src/sandbox/sbx.js";
import type { CommandResult } from "../../src/system/command.js";

const IDENTITY = { name: "agent-runner", email: "1234+edcilo@users.noreply.github.com" };

const task = { number: 12, labels: [] } as unknown as Task;
const WORKSPACE = "/repos/docker-sandbox-test";
const NAME = "agent-docker-sandbox-test";
const NOW = Date.parse("2026-10-15T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const RESET_SCRIPT = buildResetCommand(WORKSPACE, "main")[2];
const RELEASE_SCRIPT = buildReleaseCommand()[2];
const SETUP_SCRIPT = buildSetupCommand(WORKSPACE, "x")[2];

const okOutput = JSON.stringify({
  type: "result",
  subtype: "success",
  is_error: false,
  result: "Listo. PR: https://github.com/edcilo/docker-sandbox-test/pull/9",
  num_turns: 8,
  duration_ms: 60_000,
  total_cost_usd: 0.9,
  usage: { input_tokens: 10, output_tokens: 2_000, cache_read_input_tokens: 500_000, cache_creation_input_tokens: 40_000 },
  modelUsage: { "claude-opus-5-5": {} },
});

const options: SandboxAgentOptions = {
  owner: "edcilo",
  repo: "docker-sandbox-test",
  base: "main",
  maxTurns: 150,
  timeoutMs: 45 * 60_000,
  keepSandbox: false,
  sandboxName: NAME,
  maxAgeDays: 7,
  protectedBranches: ["main"],
  protectedPaths: [".github/"],
  sandbox: {},
  maxConcurrent: 2,
  slotWaitMinutes: 30,
  sandboxToken: "github_pat_agente",
};

function result(partial: Partial<CommandResult>): CommandResult {
  return { exitCode: 0, stdout: "", stderr: "", timedOut: false, ...partial };
}

function setup(
  overrides: {
    claude?: Partial<CommandResult>;
    existing?: string[];
    pr?: unknown;
    mainCommits?: BranchCommit[] | Record<string, BranchCommit[]>;
    snapshot?: Record<string, string>;
    branchExists?: boolean;
    meta?: SandboxMeta;
    reset?: Partial<CommandResult>;
    setup?: Partial<CommandResult>;
    /** Sin lugar libre tras la espera. */
    busy?: boolean;
    /** Reglas de red propias que ya tiene el sandbox. */
    network?: string[];
    /** Error de sbx al agregar reglas de red. */
    networkError?: string;
    /** Servidores MCP ya cargados en el sandbox. */
    mcp?: string[];
    /** Error de sbx al cargar un servidor MCP. */
    mcpError?: string;
  } = {},
) {
  const calls: string[] = [];
  /** Lugar del límite global, con el último paso del agente visto al tomarlo y al soltarlo. */
  const slot: string[] = [];
  const events = { path: "/logs/issue-12-x.events.jsonl", write: vi.fn(), close: vi.fn(async () => {}) };
  const sbx: SbxClient = {
    checkReady: vi.fn(async () => void calls.push("checkReady")),
    list: vi.fn(async () => (calls.push("list"), overrides.existing ?? ["edcilo-notes"])),
    create: vi.fn(async (name: string) => void calls.push(`create ${name}`)),
    setGitHubToken: vi.fn(async (name: string) => void calls.push(`token ${name}`)),
    copyIn: vi.fn(async (_n: string, _l: string, remote: string) => void calls.push(`copy ${remote}`)),
    exec: vi.fn(async (_name: string, args: string[], opts?: { onStdout?: (chunk: string) => void }) => {
      if (args[0] === "git") return calls.push(`git ${args.slice(1).join(" ")}`), result({});
      if (args[2] === RESET_SCRIPT) return calls.push("reset"), result(overrides.reset ?? {});
      if (args[2] === RELEASE_SCRIPT) return calls.push("release"), result({});
      if (args[2] === SETUP_SCRIPT) return calls.push(`setup ${args.at(-1)}`), result(overrides.setup ?? {});
      calls.push("claude");
      const out = result({ stdout: okOutput, ...overrides.claude });
      opts?.onStdout?.(out.stdout);
      return out;
    }),
    remove: vi.fn(async (name: string) => void calls.push(`remove ${name}`)),
    stop: vi.fn(async (name: string) => void calls.push(`stop ${name}`)),
    removeSecret: vi.fn(async (name: string) => void calls.push(`secret-rm ${name}`)),
    listDetailed: vi.fn(async () => []),
    networkRules: vi.fn(async () => (calls.push("network-ls"), overrides.network ?? [])),
    allowNetwork: vi.fn(async (_name: string, patterns: string[]) => {
      calls.push(`network-allow ${patterns.join(",")}`);
      if (overrides.networkError) throw new Error(overrides.networkError);
    }),
    removeNetwork: vi.fn(async (_name: string, pattern: string) => void calls.push(`network-rm ${pattern}`)),
    mcpRegistry: vi.fn(async () => [{ name: "context7", type: "remote", status: "ready" }]),
    mcpServers: vi.fn(async () => (calls.push("mcp-ls"), { mode: "static", servers: overrides.mcp ?? [] })),
    loadMcp: vi.fn(async (_name: string, server: string) => {
      calls.push(`mcp-load ${server}`);
      if (overrides.mcpError) throw new Error(overrides.mcpError);
    }),
    unloadMcp: vi.fn(async (_name: string, server: string) => void calls.push(`mcp-unload ${server}`)),
  };
  const deps: SandboxAgentDeps = {
    sbx,
    syncMirror: vi.fn(async () => (calls.push("mirror"), { path: WORKSPACE, headSha: "abc123" })),
    pulls: {
      findOpen: vi.fn(async () =>
        "pr" in overrides
          ? overrides.pr
          : { url: "https://github.com/edcilo/docker-sandbox-test/pull/9", draft: false, base: "main" },
      ),
    } as SandboxAgentDeps["pulls"],
    modelFor: vi.fn(() => "claude-opus-5-5"),
    gitIdentity: vi.fn(async () => IDENTITY),
    mainGuard: {
      snapshot: vi.fn(async (branches: string[]) => (
        calls.push(`snapshot ${branches.join(",")}`),
        overrides.snapshot ?? Object.fromEntries(branches.map((b) => [b, `${b}-sha`]))
      )),
      check: vi.fn(async (branch: string) => {
        calls.push(`mainGuard ${branch}`);
        const commits = overrides.mainCommits ?? [];
        return Array.isArray(commits) ? commits : (commits[branch] ?? []);
      }),
    },
    runLog: {
      write: vi.fn(async () => "/logs/issue-12-x.json"),
      openEvents: vi.fn(async () => events),
    },
    branches: {
      find: vi.fn(async (name: string) =>
        overrides.branchExists ? { name, url: `https://github.com/edcilo/docker-sandbox-test/tree/${name}` } : undefined,
      ),
    },
    sandboxState: {
      read: vi.fn(async () => overrides.meta),
      write: vi.fn(async () => {}),
      remove: vi.fn(async () => {}),
    },
    acquireSlot: vi.fn(async () => {
      slot.push(`acquire after ${calls.at(-1)}`);
      if (overrides.busy) return undefined;
      return { index: 1, release: vi.fn(async () => void slot.push(`release after ${calls.at(-1)}`)) };
    }),
    now: () => NOW,
    log: () => {},
  };
  return { deps, sbx, calls, events, slot };
}

describe("createSandboxAgent: límite global de agentes", () => {
  const input = { task, taskFile: "/work/issue-12/TASK.md" };

  it("toma el lugar antes de tocar el sandbox y lo suelta después de detenerlo", async () => {
    const { deps, slot } = setup();

    await createSandboxAgent(deps, options).run(input);

    expect(deps.acquireSlot).toHaveBeenCalledWith(12);
    expect(slot).toEqual(["acquire after mirror", `release after stop ${NAME}`]);
  });

  it("suelta el lugar también si la tarea falla", async () => {
    const { deps, slot } = setup({ setup: { exitCode: 1 } });

    await createSandboxAgent(deps, { ...options, sandbox: { setup: "npm install" } }).run(input);

    expect(slot.at(-1)).toBe(`release after stop ${NAME}`);
  });

  it("suelta el lugar si preparar el sandbox lanza un error", async () => {
    const { deps, sbx, slot } = setup();
    vi.mocked(sbx.create).mockRejectedValue(new Error("sbx caído"));

    await expect(createSandboxAgent(deps, options).run(input)).rejects.toThrow("sbx caído");
    expect(slot.at(-1)).toMatch(/^release after/);
  });

  it("con keepSandbox también suelta el lugar", async () => {
    const { deps, slot } = setup();

    await createSandboxAgent(deps, { ...options, keepSandbox: true }).run(input);

    expect(slot).toHaveLength(2);
  });

  it("sin lugar libre tras la espera, falla con busy sin tocar el sandbox", async () => {
    const { deps, sbx, calls } = setup({ busy: true });

    const outcome = await createSandboxAgent(deps, options).run(input);

    expect(outcome).toMatchObject({ status: "failure", kind: "busy" });
    expect(outcome.status === "failure" && outcome.reason).toMatch(/2 agentes.*30 min/);
    expect(outcome.status === "failure" && outcome.hint).toBeTruthy();
    expect(calls).toEqual(["checkReady", "mirror"]);
    expect(sbx.stop).not.toHaveBeenCalled();
  });
});

describe("createSandboxAgent: identidad de git", () => {
  const input = { task, taskFile: "/work/issue-12/TASK.md" };

  it("si no se puede leer la identidad del token del agente, falla sin tomar lugar ni tocar el sandbox", async () => {
    const { deps, sbx } = setup();
    vi.mocked(deps.gitIdentity).mockRejectedValue(new Error("Bad credentials"));

    await expect(createSandboxAgent(deps, options).run(input)).rejects.toThrow("Bad credentials");
    expect(deps.acquireSlot).not.toHaveBeenCalled();
    expect(sbx.create).not.toHaveBeenCalled();
  });
});

describe("createSandboxAgent: sandbox.network", () => {
  const input = { task, taskFile: "/work/issue-12/TASK.md" };
  const withNetwork = { ...options, sandbox: { setup: "npm install", network: ["jestjs.io", "www.i18next.com"] } };

  it("sincroniza las reglas después de preparar el sandbox y antes del setup", async () => {
    const { deps, calls } = setup({ network: ["www.i18next.com", "viejo.example.com"] });

    await expect(createSandboxAgent(deps, withNetwork).run(input)).resolves.toMatchObject({ status: "success" });

    const order = [
      "git config --global user.email 1234+edcilo@users.noreply.github.com",
      "network-ls",
      "network-allow jestjs.io",
      "network-rm viejo.example.com",
      "setup npm install",
      "claude",
    ];
    expect(order.map((step) => calls.indexOf(step)).every((index) => index >= 0)).toBe(true);
    expect(order.map((step) => calls.indexOf(step))).toEqual([...order.map((step) => calls.indexOf(step))].sort((a, b) => a - b));
  });

  it("también al reutilizar el sandbox, después del reinicio", async () => {
    const { deps, calls } = setup({ existing: [NAME], meta: { createdAt: new Date(NOW - DAY).toISOString(), mcp: "static" } });

    await createSandboxAgent(deps, withNetwork).run(input);

    expect(calls.indexOf("reset")).toBeLessThan(calls.indexOf("network-ls"));
  });

  it("sin sandbox.network no lee ni cambia reglas", async () => {
    const { deps, calls } = setup();

    await createSandboxAgent(deps, options).run(input);

    expect(calls.some((call) => call.startsWith("network"))).toBe(false);
  });

  it("si sbx rechaza una regla, falla con setup_failed sin setup ni Claude y libera el sandbox", async () => {
    const { deps, calls } = setup({ networkError: "invalid network pattern" });

    const outcome = await createSandboxAgent(deps, withNetwork).run(input);

    expect(outcome).toMatchObject({ status: "failure", kind: "setup_failed" });
    expect(outcome.status === "failure" && outcome.reason).toMatch(/sandbox\.network.*invalid network pattern/s);
    expect(outcome.status === "failure" && outcome.hint).toMatch(/sandbox\.network/);
    expect(calls).not.toContain("setup npm install");
    expect(calls).not.toContain("claude");
    expect(calls.slice(-3)).toEqual(["release", `secret-rm ${NAME}`, `stop ${NAME}`]);
  });
});

describe("createSandboxAgent: sandbox.mcp", () => {
  const input = { task, taskFile: "/work/issue-12/TASK.md" };
  const withMcp = { ...options, sandbox: { setup: "npm install", network: ["jestjs.io"], mcp: ["context7"] } };

  it("sincroniza los servidores después de la red y antes del setup", async () => {
    const { deps, calls } = setup({ mcp: ["viejo"] });

    await expect(createSandboxAgent(deps, withMcp).run(input)).resolves.toMatchObject({ status: "success" });

    const order = ["network-allow jestjs.io", "mcp-ls", "mcp-load context7", "mcp-unload viejo", "setup npm install", "claude"];
    expect(order.map((step) => calls.indexOf(step)).every((index) => index >= 0)).toBe(true);
    expect(order.map((step) => calls.indexOf(step))).toEqual([...order.map((step) => calls.indexOf(step))].sort((a, b) => a - b));
  });

  it("sin sandbox.mcp no lee ni cambia servidores", async () => {
    const { deps, calls } = setup();

    await createSandboxAgent(deps, options).run(input);

    expect(calls.some((call) => call.startsWith("mcp"))).toBe(false);
  });

  it("si sbx no puede cargar un servidor, falla con setup_failed sin setup ni Claude", async () => {
    const { deps, calls } = setup({ mcpError: "mcp server not found" });

    const outcome = await createSandboxAgent(deps, withMcp).run(input);

    expect(outcome).toMatchObject({ status: "failure", kind: "setup_failed" });
    expect(outcome.status === "failure" && outcome.reason).toMatch(/sandbox\.mcp.*mcp server not found/s);
    expect(outcome.status === "failure" && outcome.hint).toMatch(/sbx mcp add/);
    expect(calls).not.toContain("setup npm install");
    expect(calls).not.toContain("claude");
  });
});

describe("createSandboxAgent: sandbox.setup", () => {
  const input = { task, taskFile: "/work/issue-12/TASK.md" };
  const withSetup = { ...options, sandbox: { setup: "npm install" } };

  it("ejecuta setup en el workspace después de preparar el sandbox y antes de Claude", async () => {
    const { deps, calls } = setup();

    await expect(createSandboxAgent(deps, withSetup).run(input)).resolves.toMatchObject({ status: "success" });

    const order = [
      "git config --global user.email 1234+edcilo@users.noreply.github.com",
      "setup npm install",
      "copy /home/agent/task/TASK.md",
      "claude",
    ];
    expect(order.map((step) => calls.indexOf(step))).toEqual([...order.map((step) => calls.indexOf(step))].sort((a, b) => a - b));
    expect(calls).toContain("setup npm install");
  });

  it("también lo ejecuta al reutilizar el sandbox, después del reinicio", async () => {
    const { deps, calls } = setup({ existing: [NAME], meta: { createdAt: new Date(NOW - DAY).toISOString(), mcp: "static" } });

    await createSandboxAgent(deps, withSetup).run(input);

    expect(calls.indexOf("reset")).toBeLessThan(calls.indexOf("setup npm install"));
  });

  it("sin setup no ejecuta nada extra", async () => {
    const { deps, calls } = setup();

    await createSandboxAgent(deps, options).run(input);

    expect(calls.some((call) => call.startsWith("setup"))).toBe(false);
  });

  it("si setup falla, la tarea falla con setup_failed sin ejecutar a Claude y libera el sandbox", async () => {
    const { deps, calls } = setup({ setup: { exitCode: 1, stdout: "instalando…", stderr: "npm ERR! 404 paquete-x" } });

    const outcome = await createSandboxAgent(deps, withSetup).run(input);

    expect(outcome).toMatchObject({ status: "failure", kind: "setup_failed" });
    expect(outcome.status === "failure" && outcome.reason).toContain("`npm install`");
    expect(outcome.status === "failure" && outcome.log).toContain("npm ERR! 404 paquete-x");
    expect(outcome.status === "failure" && outcome.hint).toBeTruthy();
    expect(calls).not.toContain("claude");
    expect(calls.slice(-3)).toEqual(["release", `secret-rm ${NAME}`, `stop ${NAME}`]);
  });

  it("un setup que supera su tiempo también es setup_failed", async () => {
    const { deps } = setup({ setup: { exitCode: null, timedOut: true } });

    const outcome = await createSandboxAgent(deps, withSetup).run(input);

    expect(outcome).toMatchObject({ status: "failure", kind: "setup_failed" });
    expect(outcome.status === "failure" && outcome.reason).toMatch(/tiempo/);
  });

  it("le pasa al prompt las rutas protegidas y cómo verificar", async () => {
    const { deps, sbx } = setup();

    await createSandboxAgent(deps, { ...options, protectedPaths: ["infra/"], sandbox: { verify: "make test" } }).run(input);

    const claude = vi.mocked(sbx.exec).mock.calls.find(([, args]) => args.includes("--append-system-prompt"))!;
    expect(claude[1].join(" ")).toContain("`infra/`");
    expect(claude[1].join(" ")).toContain("`make test`");
  });
});

describe("createSandboxAgent: rama destino por tarea", () => {
  const input = { task, taskFile: "/work/issue-12/TASK.md", base: "develop" };

  it("sincroniza, reinicia, vigila y le indica al agente la rama destino de la tarea", async () => {
    const { deps, sbx, calls } = setup({
      existing: [NAME],
      meta: { createdAt: new Date(NOW - DAY).toISOString(), mcp: "static" },
      pr: { url: "u", draft: false, base: "develop" },
    });
    const resetDevelop = buildResetCommand(WORKSPACE, "develop");
    vi.mocked(sbx.exec).mockImplementation(async (_name, args) => {
      if (args[0] === "git") return result({});
      if (args[2] === resetDevelop[2]) return calls.push(`reset ${args.at(-1)}`), result({});
      if (args[2] === RELEASE_SCRIPT) return result({});
      calls.push("claude");
      return result({ stdout: okOutput });
    });

    const outcome = await createSandboxAgent(deps, { ...options, protectedBranches: ["main"] }).run(input);

    expect(outcome).toMatchObject({ status: "success" });
    expect(deps.syncMirror).toHaveBeenCalledWith("develop");
    expect(calls).toContain("reset develop");
    expect(calls).toContain("snapshot develop,main");
    const claude = vi.mocked(sbx.exec).mock.calls.find(([, args]) => args.includes("--append-system-prompt"))!;
    expect(claude[1].join(" ")).toContain("gh pr create --base develop");
  });

  it("sin rama de la tarea usa la del repositorio", async () => {
    const { deps } = setup();

    await createSandboxAgent(deps, options).run({ task, taskFile: "/work/issue-12/TASK.md" });

    expect(deps.syncMirror).toHaveBeenCalledWith("main");
  });

  it("falla si el PR quedó apuntando a otra rama", async () => {
    const { deps } = setup({ pr: { url: "https://github.com/x/y/pull/5", draft: false, base: "main" } });

    const outcome = await createSandboxAgent(deps, options).run(input);

    expect(outcome).toMatchObject({
      status: "failure",
      kind: "wrong_base",
      prUrl: "https://github.com/x/y/pull/5",
    });
    expect(outcome.status === "failure" && outcome.reason).toMatch(/`main`.*`develop`/);
  });
});

describe("createSandboxAgent", () => {
  it("camino feliz: crea el sandbox, ejecuta Claude, encuentra el PR y lo detiene sin borrarlo", async () => {
    const { deps, sbx, calls } = setup();

    const outcome = await createSandboxAgent(deps, options).run({ task, taskFile: "/work/issue-12/TASK.md" });

    expect(calls).toEqual([
      "checkReady",
      "mirror",
      "list",
      `create ${NAME}`,
      `token ${NAME}`,
      "git config --global user.name agent-runner",
      "git config --global user.email 1234+edcilo@users.noreply.github.com",
      "copy /home/agent/task/TASK.md",
      "snapshot main",
      "claude",
      "mainGuard main",
      "release",
      `secret-rm ${NAME}`,
      `stop ${NAME}`,
    ]);
    expect(sbx.create).toHaveBeenCalledWith(NAME, WORKSPACE, undefined);
    expect(deps.sandboxState.write).toHaveBeenCalledWith({ createdAt: new Date(NOW).toISOString(), mcp: "static" });
    expect(sbx.remove).not.toHaveBeenCalled();
    expect(sbx.setGitHubToken).toHaveBeenCalledWith(NAME, "github_pat_agente");
    expect(sbx.copyIn).toHaveBeenCalledWith(NAME, "/work/issue-12/TASK.md", "/home/agent/task/TASK.md");
    expect(outcome).toEqual({
      status: "success",
      prUrl: "https://github.com/edcilo/docker-sandbox-test/pull/9",
      draft: false,
      summary: "Listo. PR: https://github.com/edcilo/docker-sandbox-test/pull/9",
      usage: expect.objectContaining({ models: ["claude-opus-5-5"], numTurns: 8, costUsd: 0.9 }),
    });
  });

  it("ejecuta Claude con el modelo elegido, el límite de turnos y el timeout", async () => {
    const { deps, sbx } = setup();
    vi.mocked(deps.modelFor).mockReturnValue("claude-sonnet-5-5");

    await createSandboxAgent(deps, options).run({ task, taskFile: "t" });

    const [name, args, opts] = vi.mocked(sbx.exec).mock.calls.find(([, a]) => a.includes("claude"))!;
    expect(name).toBe(NAME);
    expect(args[args.indexOf("--model") + 1]).toBe("claude-sonnet-5-5");
    expect(args[args.indexOf("--max-turns") + 1]).toBe("150");
    expect(args[4]).toBe(WORKSPACE);
    expect(opts).toEqual({ timeoutMs: 45 * 60_000, onStdout: expect.any(Function) });
    expect(deps.modelFor).toHaveBeenCalledWith(task);
  });

  it("busca el PR de la rama del agente", async () => {
    const { deps } = setup();

    await createSandboxAgent(deps, options).run({ task, taskFile: "t" });

    expect(deps.pulls.findOpen).toHaveBeenCalledWith("agent/issue-12");
  });

  describe("reutilización del sandbox", () => {
    const fresh = { createdAt: new Date(NOW - DAY).toISOString(), mcp: "static" as const };

    it("reutiliza un sandbox reciente: no lo crea y lo reinicia antes de copiar la tarea", async () => {
      const { deps, sbx, calls } = setup({ existing: [NAME], meta: fresh });

      await createSandboxAgent(deps, options).run({ task, taskFile: "t" });

      expect(sbx.create).not.toHaveBeenCalled();
      expect(sbx.remove).not.toHaveBeenCalled();
      expect(calls.slice(2, 8)).toEqual([
        "list",
        `token ${NAME}`,
        "git config --global user.name agent-runner",
        "git config --global user.email 1234+edcilo@users.noreply.github.com",
        "reset",
        "copy /home/agent/task/TASK.md",
      ]);
      const [, args] = vi.mocked(sbx.exec).mock.calls.find(([, a]) => a[2] === RESET_SCRIPT)!;
      expect(args).toEqual(buildResetCommand(WORKSPACE, "main"));
    });

    it("recrea un sandbox viejo", async () => {
      const { deps, calls } = setup({ existing: [NAME], meta: { createdAt: new Date(NOW - 9 * DAY).toISOString(), mcp: "static" } });

      await createSandboxAgent(deps, options).run({ task, taskFile: "t" });

      expect(calls.slice(2, 5)).toEqual(["list", `remove ${NAME}`, `create ${NAME}`]);
      expect(calls).not.toContain("reset");
    });

    it("recrea un sandbox sin metadatos", async () => {
      const { deps, calls } = setup({ existing: [NAME] });

      await createSandboxAgent(deps, options).run({ task, taskFile: "t" });

      expect(calls.slice(2, 5)).toEqual(["list", `remove ${NAME}`, `create ${NAME}`]);
    });

    it("recrea el sandbox si cambió la plantilla, y la guarda en los metadatos", async () => {
      const { deps, sbx, calls } = setup({ existing: [NAME], meta: fresh });

      await createSandboxAgent(deps, { ...options, template: "agent-node" }).run({ task, taskFile: "t" });

      expect(calls.slice(2, 5)).toEqual(["list", `remove ${NAME}`, `create ${NAME}`]);
      expect(sbx.create).toHaveBeenCalledWith(NAME, WORKSPACE, "agent-node");
      expect(deps.sandboxState.write).toHaveBeenCalledWith({ createdAt: new Date(NOW).toISOString(), mcp: "static", template: "agent-node" });
    });

    it.each([
      ["el reinicio falla", { exitCode: 1, stderr: "fatal: couldn't find remote ref" }],
      ["el disco está casi lleno", { exitCode: DISK_FULL_EXIT, stderr: "disco al 91%" }],
    ])("si %s, lo recrea y vuelve a prepararlo", async (_caso, reset) => {
      const { deps, calls } = setup({ existing: [NAME], meta: fresh, reset });

      await createSandboxAgent(deps, options).run({ task, taskFile: "t" });

      expect(calls.slice(6, 12)).toEqual([
        "reset",
        `remove ${NAME}`,
        `create ${NAME}`,
        `token ${NAME}`,
        "git config --global user.name agent-runner",
        "git config --global user.email 1234+edcilo@users.noreply.github.com",
      ]);
      expect(calls).toContain("claude");
    });
  });

  it("un PR en borrador es un fallo de verificación, con el enlace al PR", async () => {
    const { deps } = setup({ pr: { url: "https://github.com/x/y/pull/5", draft: true, base: "main" } });

    await expect(createSandboxAgent(deps, options).run({ task, taskFile: "t" })).resolves.toMatchObject({
      status: "failure",
      kind: "draft_pr",
      prUrl: "https://github.com/x/y/pull/5",
      reason: expect.stringContaining("borrador"),
      hint: expect.stringContaining("agent:ready"),
      log: expect.stringContaining("Listo."),
    });
  });

  it("falla si el agente terminó sin abrir un PR", async () => {
    const { deps } = setup({ pr: undefined });

    await expect(createSandboxAgent(deps, options).run({ task, taskFile: "t" })).resolves.toMatchObject({
      status: "failure",
      kind: "no_pr",
      reason: expect.stringContaining("sin abrir un PR"),
      log: expect.stringContaining("Listo."),
      usage: expect.objectContaining({ numTurns: 8 }),
    });
  });

  it("falla si se agota el tiempo", async () => {
    const { deps, calls } = setup({ claude: { timedOut: true, exitCode: null, stdout: "", stderr: "trabajando…" } });

    const outcome = await createSandboxAgent(deps, options).run({ task, taskFile: "t" });

    expect(outcome).toMatchObject({
      status: "failure",
      kind: "timeout",
      reason: expect.stringContaining("45 min"),
      hint: expect.stringContaining("agent.timeoutMinutes"),
    });
    expect(calls.at(-1)).toBe(`stop ${NAME}`);
  });

  it("falla si la salida de Claude no es válida, con stderr en el log", async () => {
    const { deps } = setup({ claude: { exitCode: 1, stdout: "", stderr: "Invalid API key" } });

    await expect(createSandboxAgent(deps, options).run({ task, taskFile: "t" })).resolves.toMatchObject({
      status: "failure",
      kind: "invalid_output",
      reason: expect.stringMatching(/salida de Claude no es válida.*código 1/),
      log: expect.stringContaining("Invalid API key"),
    });
  });

  it("clasifica el error de Claude (límite de turnos)", async () => {
    const stdout = JSON.stringify({
      ...JSON.parse(okOutput),
      subtype: "error_max_turns",
      is_error: true,
      result: "",
      errors: ["Reached maximum number of turns (150)"],
    });
    const { deps } = setup({ claude: { stdout } });

    await expect(createSandboxAgent(deps, options).run({ task, taskFile: "t" })).resolves.toMatchObject({
      status: "failure",
      kind: "max_turns",
      reason: expect.stringContaining("límite de turnos"),
      hint: expect.stringContaining("AGENT_MAX_TURNS"),
    });
  });

  it("clasifica el límite de uso de Claude", async () => {
    const stdout = JSON.stringify({
      ...JSON.parse(okOutput),
      is_error: true,
      api_error_status: 429,
      result: "You've hit your session limit · resets 3:45pm",
    });
    const { deps } = setup({ claude: { stdout } });

    await expect(createSandboxAgent(deps, options).run({ task, taskFile: "t" })).resolves.toMatchObject({
      status: "failure",
      kind: "usage_limit",
      reason: expect.stringContaining("resets 3:45pm"),
    });
  });

  it("detiene el sandbox y borra el token aunque falle la preparación, y propaga el error", async () => {
    const { deps, sbx, calls } = setup();
    vi.mocked(sbx.setGitHubToken).mockRejectedValue(new Error("secret falló"));

    await expect(createSandboxAgent(deps, options).run({ task, taskFile: "t" })).rejects.toThrow("secret falló");
    expect(calls.slice(-2)).toEqual([`secret-rm ${NAME}`, `stop ${NAME}`]);
  });

  it("falla antes de crear nada si sbx no está listo", async () => {
    const { deps, sbx } = setup();
    vi.mocked(sbx.checkReady).mockRejectedValue(new Error("sin credencial"));

    await expect(createSandboxAgent(deps, options).run({ task, taskFile: "t" })).rejects.toThrow("sin credencial");
    expect(sbx.create).not.toHaveBeenCalled();
    expect(deps.syncMirror).not.toHaveBeenCalled();
  });

  it("conserva el sandbox con keepSandbox", async () => {
    const { deps, sbx } = setup();

    await createSandboxAgent(deps, { ...options, keepSandbox: true }).run({ task, taskFile: "t" });

    expect(sbx.stop).not.toHaveBeenCalled();
    expect(sbx.remove).not.toHaveBeenCalled();
  });

  it("un error al detener el sandbox no oculta el resultado", async () => {
    const { deps, sbx } = setup();
    vi.mocked(sbx.stop).mockRejectedValue(new Error("daemon caído"));

    await expect(createSandboxAgent(deps, options).run({ task, taskFile: "t" })).resolves.toMatchObject({
      status: "success",
    });
  });

  describe("capa 3: commits del agente en main", () => {
    const agentCommit: BranchCommit = {
      sha: "abcdef1234",
      url: "https://github.com/edcilo/docker-sandbox-test/commit/abcdef1234",
      message: "fix: directo a main",
      authorName: "agent-runner",
      authorEmail: "1234+edcilo@users.noreply.github.com",
      committerName: "agent-runner",
      committerEmail: "1234+edcilo@users.noreply.github.com",
    };

    it("verifica la base contra el SHA que tenía antes de ejecutar al agente", async () => {
      const { deps } = setup();

      await createSandboxAgent(deps, options).run({ task, taskFile: "t" });

      expect(deps.mainGuard.check).toHaveBeenCalledWith("main", "main-sha", IDENTITY);
    });

    it("vigila la base y todas las ramas protegidas, sin repetir", async () => {
      const { deps } = setup();

      await createSandboxAgent(deps, { ...options, base: "develop", protectedBranches: ["main", "develop"] }).run({
        task,
        taskFile: "t",
      });

      expect(deps.mainGuard.snapshot).toHaveBeenCalledWith(["develop", "main"]);
      expect(deps.mainGuard.check).toHaveBeenCalledWith("develop", "develop-sha", IDENTITY);
      expect(deps.mainGuard.check).toHaveBeenCalledWith("main", "main-sha", IDENTITY);
    });

    it("no verifica una rama protegida que no existía", async () => {
      const { deps } = setup({ snapshot: { main: "main-sha" } });

      await createSandboxAgent(deps, { ...options, protectedBranches: ["main", "release"] }).run({ task, taskFile: "t" });

      expect(deps.mainGuard.check).toHaveBeenCalledTimes(1);
    });

    it("falla con alerta si el agente escribió en otra rama protegida", async () => {
      const { deps } = setup({ mainCommits: { develop: [{ ...agentCommit, message: "fix: en develop" }] } });

      const outcome = await createSandboxAgent(deps, {
        ...options,
        protectedBranches: ["main", "develop"],
      }).run({ task, taskFile: "t" });

      expect(outcome).toMatchObject({
        status: "failure",
        kind: "main_push",
        reason: expect.stringMatching(/escribió directamente en `develop` \(1 commit\(s\)\)/),
        log: expect.stringContaining("develop: abcdef1 fix: en develop"),
      });
    });

    it("si no se puede tomar la instantánea, falla antes de ejecutar a Claude", async () => {
      const { deps, calls } = setup();
      vi.mocked(deps.mainGuard.snapshot).mockRejectedValue(new Error("API caída"));

      await expect(createSandboxAgent(deps, options).run({ task, taskFile: "t" })).rejects.toThrow(/API caída/);
      expect(calls).not.toContain("claude");
      expect(calls.at(-1)).toBe(`stop ${NAME}`);
    });

    it("falla con alerta si el agente escribió en main, aunque haya PR", async () => {
      const { deps } = setup({ mainCommits: [agentCommit] });

      const outcome = await createSandboxAgent(deps, options).run({ task, taskFile: "t" });

      expect(outcome).toMatchObject({
        status: "failure",
        kind: "main_push",
        reason: expect.stringMatching(/⚠️.*escribió directamente en `main`/),
        log: expect.stringContaining("main: abcdef1 fix: directo a main"),
        usage: expect.objectContaining({ numTurns: 8 }),
      });
    });

    it("también verifica main tras un timeout", async () => {
      const { deps } = setup({ claude: { timedOut: true, exitCode: null }, mainCommits: [agentCommit] });

      await expect(createSandboxAgent(deps, options).run({ task, taskFile: "t" })).resolves.toMatchObject({
        status: "failure",
        reason: expect.stringContaining("main"),
      });
    });

    it("si no se puede verificar main, falla y detiene el sandbox", async () => {
      const { deps, calls } = setup();
      vi.mocked(deps.mainGuard.check).mockRejectedValue(new Error("API caída"));

      await expect(createSandboxAgent(deps, options).run({ task, taskFile: "t" })).rejects.toThrow(/API caída/);
      expect(calls.at(-1)).toBe(`stop ${NAME}`);
    });
  });

  describe("contexto en los fallos: rama y PR del agente", () => {
    it("un timeout enlaza la rama y el PR que el agente alcanzó a dejar", async () => {
      const { deps } = setup({
        claude: { timedOut: true, exitCode: null },
        branchExists: true,
        pr: { url: "https://github.com/edcilo/docker-sandbox-test/pull/11", draft: false, base: "main" },
      });

      const outcome = await createSandboxAgent(deps, options).run({ task, taskFile: "t" });

      expect(outcome).toMatchObject({
        status: "failure",
        kind: "timeout",
        branchUrl: "https://github.com/edcilo/docker-sandbox-test/tree/agent/issue-12",
        prUrl: "https://github.com/edcilo/docker-sandbox-test/pull/11",
      });
      expect(deps.branches.find).toHaveBeenCalledWith("agent/issue-12");
    });

    it("sin rama ni PR no agrega enlaces", async () => {
      const { deps } = setup({ claude: { timedOut: true, exitCode: null }, pr: undefined });

      const outcome = await createSandboxAgent(deps, options).run({ task, taskFile: "t" });

      expect(outcome).not.toHaveProperty("branchUrl");
      expect(outcome).not.toHaveProperty("prUrl");
    });

    it("un error al buscar el contexto no oculta el fallo", async () => {
      const { deps } = setup({ claude: { timedOut: true, exitCode: null } });
      vi.mocked(deps.branches.find).mockRejectedValue(new Error("API caída"));

      await expect(createSandboxAgent(deps, options).run({ task, taskFile: "t" })).resolves.toMatchObject({
        status: "failure",
        kind: "timeout",
      });
    });

    it("el camino feliz no consulta la rama", async () => {
      const { deps } = setup();

      await createSandboxAgent(deps, options).run({ task, taskFile: "t" });

      expect(deps.branches.find).not.toHaveBeenCalled();
    });
  });

  describe("log completo de la ejecución", () => {
    it("guarda la salida completa de Claude y el resultado final", async () => {
      const { deps } = setup({ claude: { timedOut: true, exitCode: null, stdout: "parcial", stderr: "trabajando" } });

      await createSandboxAgent(deps, options).run({ task, taskFile: "t" });

      expect(deps.runLog.write).toHaveBeenCalledWith(
        expect.objectContaining({
          issue: 12,
          model: "claude-opus-5-5",
          sandbox: NAME,
          mirrorSha: "abc123",
          claude: {
            exitCode: null,
            timedOut: true,
            stderr: "trabajando",
            events: 1,
            eventsFile: "/logs/issue-12-x.events.jsonl",
          },
          result: expect.objectContaining({ status: "failure", kind: "timeout" }),
          startedAt: expect.any(String),
          finishedAt: expect.any(String),
          durationMs: expect.any(Number),
        }),
      );
    });

    it("registra el resultado ya clasificado (por ejemplo, main_push)", async () => {
      const { deps } = setup({
        mainCommits: [
          { sha: "abcdef1", url: "u", message: "m", authorName: "n", authorEmail: "a", committerName: "n", committerEmail: "a" },
        ],
      });

      await createSandboxAgent(deps, options).run({ task, taskFile: "t" });

      expect(vi.mocked(deps.runLog.write).mock.calls[0]?.[0].result).toMatchObject({ kind: "main_push" });
    });

    it("un error al escribir el log no afecta el resultado", async () => {
      const { deps } = setup();
      vi.mocked(deps.runLog.write).mockRejectedValue(new Error("disco lleno"));

      await expect(createSandboxAgent(deps, options).run({ task, taskFile: "t" })).resolves.toMatchObject({
        status: "success",
      });
    });
  });

  describe("stream-json: eventos y progreso", () => {
    const progressStream = [
      '{"type":"system","subtype":"init"}',
      '{"type":"assistant","message":{"content":[{"type":"text","text":"Implementando calc.sh"}]}}',
    ].join("\n");

    it("escribe cada fragmento de stdout en el log de eventos y lo cierra", async () => {
      const { deps, events } = setup();

      await createSandboxAgent(deps, options).run({ task, taskFile: "t" });

      expect(deps.runLog.openEvents).toHaveBeenCalledWith(12, expect.any(String));
      expect(events.write).toHaveBeenCalledWith(okOutput);
      expect(events.close).toHaveBeenCalled();
    });

    it("un timeout incluye el último progreso del agente", async () => {
      const { deps } = setup({ claude: { timedOut: true, exitCode: null, stdout: progressStream } });

      await expect(createSandboxAgent(deps, options).run({ task, taskFile: "t" })).resolves.toMatchObject({
        kind: "timeout",
        progress: "Implementando calc.sh",
      });
    });

    it("si no se puede abrir el log de eventos, el agente se ejecuta igual", async () => {
      const { deps } = setup();
      vi.mocked(deps.runLog.openEvents).mockRejectedValue(new Error("disco lleno"));

      await expect(createSandboxAgent(deps, options).run({ task, taskFile: "t" })).resolves.toMatchObject({
        status: "success",
      });
    });
  });
});

