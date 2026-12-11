import { describe, expect, it } from "vitest";
import { runDoctor, type DoctorDeps } from "../../src/doctor/doctor.js";
import type { InitGithubResult } from "../../src/init/github.js";
import { DEFAULT_WORKFLOWS_REPO, WORKFLOWS_REF } from "../../src/version.js";

const REPO = "edcilo/web";
const github: InitGithubResult = {
  outcome: "done",
  repo: REPO,
  ownerType: "User",
  dryRun: true,
  empty: false,
  defaultBranch: "main",
  project: { number: 3, url: "u", title: "Agent – web" },
  steps: [{ kind: "labels", action: "none", detail: "7 etiquetas al día" }],
};

function fakeDeps(overrides: Partial<DoctorDeps> = {}) {
  const calls: string[] = [];
  let polls = 0;
  const deps: DoctorDeps = {
    repo: REPO,
    version: "0.2.0",
    github: async () => github,
    files: async () => ({
      input: {
        repo: REPO,
        defaultBranch: "main",
        config: { found: true, base: "main", baseExists: true },
        planned: [{ path: ".github/workflows/agent-diagnose.yml", content: "", action: "keep" }],
        initPr: undefined,
      },
      template: undefined,
    }),
    secretNames: async () => ["AGENT_GH_TOKEN", "AGENT_SANDBOX_GH_TOKEN"],
    tokenScopes: async () => ["repo", "workflow", "project"],
    tokenIssue: async () => undefined,
    workflowsAccess: async () => ({ visibility: "public" }),
    actionsPolicy: async () => ({ enabled: true, allowedActions: "all" }),
    packageWorkflows: async () => ({ "run.yml": 'AGENT_RUNNER_REQUIRES: "0.2.0"' }),
    runnerLocal: async () => ({
      repo: REPO,
      dir: "/r",
      runnerFile: '{"gitHubUrl":"https://github.com/edcilo/web"}',
      legacy: false,
      servicePath: "/p.plist",
      plist: "<key>SessionCreate</key><false/>",
      loaded: true,
      missingBins: [],
    }),
    macConfig: async () => ({ path: "/h/config.env", values: { AGENT_MAX_CONCURRENT: "1" }, runnerDir: "/r", runnerEnv: undefined }),
    runners: async () => [{ name: "mac-agent", status: "online", busy: false, labels: ["agent"] }],
    templates: async () => [],
    sandboxNetwork: async () => ({ exists: true, applied: [] }),
    mcpRegistry: async () => [],
    repoSkills: async () => undefined,
    sbxSkills: async () => [],
    sandboxMcp: async () => ({ exists: true, mode: "static", servers: [] }),
    sbxDiagnose: async () => "  ✓ Daemon — healthy\n  ✓ Authentication — authenticated",
    dispatchDiagnose: async () => {
      calls.push("dispatch");
      return { id: 7, url: "https://github.com/edcilo/web/actions/runs/7" };
    },
    runStatus: async () => {
      polls++;
      return polls < 3
        ? { status: "in_progress", conclusion: null, failedSteps: [] }
        : { status: "completed", conclusion: "success", failedSteps: [] };
    },
    sleep: async () => undefined,
    now: () => polls * 1000,
    ...overrides,
  };
  return { deps, calls };
}

const options = { sandboxTest: true, timeoutMs: 60_000, pollMs: 1000 };

describe("runDoctor: red del sandbox", () => {
  const withNetwork = (network: string[] | undefined) =>
    fakeDeps({
      files: async () => ({
        input: {
          repo: REPO,
          defaultBranch: "main",
          config: { found: true, base: "main", baseExists: true },
          planned: [{ path: ".github/workflows/agent-diagnose.yml", content: "", action: "keep" }],
          initPr: undefined,
        },
        template: undefined,
        network,
      }),
      sandboxNetwork: async () => ({ exists: true, applied: ["jestjs.io"] }),
    });

  it("compara sandbox.network con las reglas del sandbox", async () => {
    const checks = await runDoctor(withNetwork(["jestjs.io"]).deps, { ...options, sandboxTest: false });

    expect(checks.find((check) => check.name === "Red del sandbox")).toMatchObject({ status: "ok" });
  });

  it("sin la clave, también avisa de las reglas agregadas a mano", async () => {
    const checks = await runDoctor(withNetwork(undefined).deps, { ...options, sandboxTest: false });

    expect(checks.find((check) => check.name === "Red del sandbox")).toMatchObject({ status: "warn" });
  });

  it("sin reglas que mostrar no agrega el chequeo", async () => {
    let read = false;
    const { deps } = fakeDeps({ sandboxNetwork: async () => ((read = true), { exists: true, applied: [] }) });

    const checks = await runDoctor(deps, { ...options, sandboxTest: false });

    expect(read).toBe(true);
    expect(checks.some((check) => check.name === "Red del sandbox")).toBe(false);
  });

  it("si no puede leer las reglas, lo informa sin detener a doctor", async () => {
    const { deps } = fakeDeps({ sandboxNetwork: async () => Promise.reject(new Error("sbx no responde")) });

    const checks = await runDoctor(deps, { ...options, sandboxTest: false });

    expect(checks).toContainEqual(expect.objectContaining({ section: "Sandbox", status: "fail", detail: "sbx no responde" }));
  });
});

describe("runDoctor: rutas protegidas", () => {
  it("avisa si agent.protectedPaths no incluye .claude/", async () => {
    const { deps } = fakeDeps({
      files: async () => ({
        input: {
          repo: REPO,
          defaultBranch: "main",
          config: { found: true, base: "main", baseExists: true },
          planned: [{ path: ".github/workflows/agent-diagnose.yml", content: "", action: "keep" }],
          initPr: undefined,
        },
        template: undefined,
        protectedPaths: [".github/"],
      }),
    });

    const checks = await runDoctor(deps, { ...options, sandboxTest: false });

    expect(checks.find((check) => check.name === "Rutas protegidas")).toMatchObject({ status: "warn" });
  });

  it("sin config válido no lo revisa", async () => {
    const checks = await runDoctor(fakeDeps().deps, { ...options, sandboxTest: false });

    expect(checks.some((check) => check.name === "Rutas protegidas")).toBe(false);
  });
});

describe("runDoctor: skills", () => {
  it("revisa las skills del repo y la carpeta de skills de sbx", async () => {
    const { deps } = fakeDeps({
      repoSkills: async () => [{ dir: "vacia", skillMd: undefined }],
      sbxSkills: async () => ["global"],
    });

    const checks = await runDoctor(deps, { ...options, sandboxTest: false });

    expect(checks.find((check) => check.name === "Skills del repo")).toMatchObject({ status: "warn" });
    expect(checks.find((check) => check.name === "Skills de sbx")).toMatchObject({ status: "warn" });
  });

  it("sin skills en el repo no agrega ese chequeo", async () => {
    const checks = await runDoctor(fakeDeps().deps, { ...options, sandboxTest: false });

    expect(checks.some((check) => check.name === "Skills del repo")).toBe(false);
    expect(checks.find((check) => check.name === "Skills de sbx")).toMatchObject({ status: "ok" });
  });
});

describe("runDoctor: MCP", () => {
  it("revisa cada servidor de sandbox.mcp contra el registro de la Mac", async () => {
    const { deps } = fakeDeps({
      files: async () => ({
        input: {
          repo: REPO,
          defaultBranch: "main",
          config: { found: true, base: "main", baseExists: true },
          planned: [{ path: ".github/workflows/agent-diagnose.yml", content: "", action: "keep" }],
          initPr: undefined,
        },
        template: undefined,
        mcp: ["notion", "linear"],
      }),
      mcpRegistry: async () => [{ name: "notion", type: "remote", status: "ready" }],
    });

    const checks = await runDoctor(deps, { ...options, sandboxTest: false });

    expect(checks.find((check) => check.name === "MCP notion")).toMatchObject({ status: "ok" });
    expect(checks.find((check) => check.name === "MCP linear")).toMatchObject({ status: "fail" });
  });

  it("avisa de un sandbox con MCP dinámico aunque el repo no declare servidores", async () => {
    const { deps } = fakeDeps({ sandboxMcp: async () => ({ exists: true, mode: "dynamic", servers: [] }) });

    const checks = await runDoctor(deps, { ...options, sandboxTest: false });

    expect(checks.find((check) => check.name === "MCP del sandbox")).toMatchObject({ status: "warn" });
  });
});

describe("runDoctor", () => {
  it("muestra la configuración global de la Mac junto al runner", async () => {
    const { deps } = fakeDeps();

    const checks = await runDoctor(deps, { ...options, sandboxTest: false });

    expect(checks).toContainEqual(
      expect.objectContaining({ section: "Runner (Mac)", name: "Configuración global", detail: "/h/config.env: AGENT_MAX_CONCURRENT=1" }),
    );
  });

  it("con todo bien, lanza la prueba del token y espera a que termine", async () => {
    const { deps, calls } = fakeDeps();
    const checks = await runDoctor(deps, options);
    expect(checks.filter((check) => check.status !== "ok")).toEqual([]);
    expect(calls).toEqual(["dispatch"]);
    expect(checks.at(-1)).toMatchObject({ name: "Token del agente", status: "ok" });
  });

  it("un repo público corta el resto", async () => {
    const { deps, calls } = fakeDeps({ github: async () => ({ outcome: "refused", reason: "public-repo", repo: REPO }) });
    const checks = await runDoctor(deps, options);
    expect(checks.map((check) => check.name)).toEqual(["Token de gh", "Repo privado"]);
    expect(calls).toEqual([]);
  });

  it("un error al leer una sección es un fallo de esa sección y sigue con las demás", async () => {
    const { deps } = fakeDeps({ runners: () => Promise.reject(new Error("HTTP 500")) });
    const checks = await runDoctor(deps, options);
    expect(checks.find((check) => check.section === "Runner (GitHub)")).toMatchObject({
      status: "fail",
      detail: expect.stringMatching(/HTTP 500/),
    });
    expect(checks.at(-1)).toMatchObject({ name: "Token del agente", status: "skip" });
  });

  it("con --skip-sandbox no lanza la prueba", async () => {
    const { deps, calls } = fakeDeps();
    const checks = await runDoctor(deps, { ...options, sandboxTest: false });
    expect(calls).toEqual([]);
    expect(checks.at(-1)).toMatchObject({ status: "skip", detail: expect.stringMatching(/--skip-sandbox/) });
  });

  it("no lanza la prueba si agent-diagnose.yml está desactualizado", async () => {
    const { deps, calls } = fakeDeps({
      files: async () => ({
        input: {
          repo: REPO,
          defaultBranch: "main",
          config: { found: true, base: "main", baseExists: true },
          planned: [{ path: ".github/workflows/agent-diagnose.yml", content: "", action: "update" }],
          initPr: undefined,
        },
        template: undefined,
      }),
    });
    const checks = await runDoctor(deps, options);
    expect(calls).toEqual([]);
    expect(checks.at(-1)).toMatchObject({ status: "skip", detail: expect.stringMatching(/agent-diagnose.yml/) });
  });

  it("sin sesión de Docker en sbx falla y no lanza la prueba del token", async () => {
    const { deps, calls } = fakeDeps({ sbxDiagnose: async () => "  ✗ Authentication — not signed in" });
    const checks = await runDoctor(deps, options);
    expect(checks.find((check) => check.name === "sbx")).toMatchObject({ status: "fail", fix: expect.stringMatching(/sbx login/) });
    expect(calls).toEqual([]);
  });

  it("un issue de tokens con un token inválido es un fallo de Secrets y no lanza la prueba", async () => {
    const { deps, calls } = fakeDeps({
      tokenIssue: async () => ({ number: 41, url: "u", body: "| `AGENT_SANDBOX_GH_TOKEN` | — | inválido |" }),
    });
    const checks = await runDoctor(deps, options);
    expect(checks.find((check) => check.name === "Issue de tokens")).toMatchObject({ section: "Secrets", status: "fail" });
    expect(calls).toEqual([]);
  });

  it("empieza por los scopes del token de gh", async () => {
    const { deps } = fakeDeps({ tokenScopes: async () => ["repo"] });
    const checks = await runDoctor(deps, { ...options, sandboxTest: false });
    expect(checks[0]).toMatchObject({ section: "GitHub", name: "Token de gh", status: "fail" });
  });

  it("revisa la política de Actions del repo con el repo de workflows y el tag mayor", async () => {
    const { deps } = fakeDeps({
      files: async () => ({
        input: {
          repo: REPO,
          defaultBranch: "main",
          config: { found: true, base: "main", baseExists: true },
          planned: [],
          initPr: undefined,
        },
        template: undefined,
        workflowsRepo: "acme/agent-runner",
      }),
      actionsPolicy: async () => ({ enabled: true, allowedActions: "local_only" }),
    });
    const checks = await runDoctor(deps, { ...options, sandboxTest: false });
    expect(checks.find((check) => check.name === "Política de Actions")).toMatchObject({
      section: "Paquete",
      status: "fail",
      fix: expect.stringContaining(`acme/agent-runner/.github/workflows/*@*`),
    });
  });

  it("lee el acceso y la versión requerida del repo de workflows del config, en el tag mayor", async () => {
    const read: string[] = [];
    const { deps } = fakeDeps({
      files: async () => ({
        input: {
          repo: REPO,
          defaultBranch: "main",
          config: { found: true, base: "main", baseExists: true },
          planned: [],
          initPr: undefined,
        },
        template: undefined,
        workflowsRepo: "acme/agent-runner",
      }),
      workflowsAccess: async (workflowsRepo) => (read.push(`access ${workflowsRepo}`), { visibility: "public" }),
      packageWorkflows: async (workflowsRepo, ref) => (read.push(`workflows ${workflowsRepo}@${ref}`), {}),
    });

    await runDoctor(deps, { ...options, sandboxTest: false });

    expect(read).toEqual(["access acme/agent-runner", `workflows acme/agent-runner@${WORKFLOWS_REF}`]);
  });

  it("sin config usa el repo de workflows por defecto", async () => {
    const read: string[] = [];
    const { deps } = fakeDeps({ workflowsAccess: async (workflowsRepo) => (read.push(workflowsRepo), { visibility: "public" }) });
    await runDoctor(deps, { ...options, sandboxTest: false });
    expect(read).toEqual([DEFAULT_WORKFLOWS_REPO]);
  });

  it("comprueba la plantilla propia si el config la declara", async () => {
    const { deps } = fakeDeps({
      files: async () => ({
        input: {
          repo: REPO,
          defaultBranch: "main",
          config: { found: true, base: "main", baseExists: true },
          planned: [],
          initPr: undefined,
        },
        template: "agent-node:1",
      }),
    });
    const checks = await runDoctor(deps, { ...options, sandboxTest: false });
    expect(checks.find((check) => check.name === "Plantilla agent-node:1")).toMatchObject({ status: "fail" });
  });

  it("si el run no termina a tiempo, avisa con su URL", async () => {
    const { deps } = fakeDeps({ runStatus: async () => ({ status: "queued", conclusion: null, failedSteps: [] }) });
    let time = 0;
    deps.now = () => (time += 10_000);
    const checks = await runDoctor(deps, options);
    expect(checks.at(-1)).toMatchObject({ status: "warn", fix: expect.stringContaining("/runs/7") });
  });

  it("espera si GitHub todavía no encuentra el run recién lanzado (404)", async () => {
    let polls = 0;
    const { deps } = fakeDeps({
      runStatus: async () => {
        polls++;
        if (polls < 3) throw Object.assign(new Error("Not Found"), { status: 404 });
        return { status: "completed", conclusion: "success", failedSteps: [] };
      },
    });
    const checks = await runDoctor(deps, options);
    expect(polls).toBe(3);
    expect(checks.at(-1)).toMatchObject({ status: "ok" });
  });

  it("si el run sigue sin aparecer al vencer el tiempo, avisa con su URL", async () => {
    const { deps } = fakeDeps({
      runStatus: async () => {
        throw Object.assign(new Error("Not Found"), { status: 404 });
      },
    });
    let time = 0;
    deps.now = () => (time += 10_000);
    const checks = await runDoctor(deps, options);
    expect(checks.at(-1)).toMatchObject({ status: "warn", fix: expect.stringContaining("/runs/7") });
  });

  it("otros errores al leer el run se siguen propagando", async () => {
    const { deps } = fakeDeps({
      runStatus: async () => {
        throw Object.assign(new Error("Server Error"), { status: 500 });
      },
    });
    await expect(runDoctor(deps, options)).rejects.toThrow("Server Error");
  });

  it("un run fallido lista los pasos que fallaron", async () => {
    const { deps } = fakeDeps({
      runStatus: async () => ({ status: "completed", conclusion: "failure", failedSteps: ["Token del agente en un sandbox"] }),
    });
    const checks = await runDoctor(deps, options);
    expect(checks.at(-1)).toMatchObject({ status: "fail", detail: expect.stringMatching(/Token del agente en un sandbox/) });
  });
});
