import { describe, expect, it } from "vitest";
import { DEFAULT_WORKFLOWS_REPO } from "../../src/version.js";
import {
  accessCheck,
  claudeCheck,
  dockerCheck,
  ghAccountCheck,
  nodeCheck,
  reposCheck,
  systemCheck,
  tokenScopesCheck,
  tokenIssueCheck,
  actionsPolicyCheck,
  cliVersionCheck,
  doctorExitCode,
  fileChecks,
  formatDoctor,
  githubChecks,
  macConfigChecks,
  runnerNodeCheck,
  runnersNodeChecks,
  protectedPathsCheck,
  repoSkillsCheck,
  sbxSkillsCheck,
  mcpChecks,
  networkCheck,
  requiredCliVersion,
  runnerLocalChecks,
  runnerRemoteCheck,
  sbxCheck,
  secretChecks,
  templateCheck,
  tokenTestCheck,
  type Check,
} from "../../src/doctor/checks.js";
import type { InitGithubResult } from "../../src/init/github.js";

const REPO = "edcilo/web";
const statuses = (checks: Check[]) => checks.map((check) => [check.name, check.status]);

describe("githubChecks", () => {
  const done = (steps: Extract<InitGithubResult, { outcome: "done" }>["steps"]): InitGithubResult => ({
    outcome: "done",
    repo: REPO,
    ownerType: "User",
    dryRun: true,
    empty: false,
    defaultBranch: "main",
    project: { number: 3, url: "https://github.com/users/edcilo/projects/3", title: "Agent – web" },
    steps,
  });

  it("un repo público falla y no sigue", () => {
    const checks = githubChecks({ outcome: "refused", reason: "public-repo", repo: REPO });
    expect(statuses(checks)).toEqual([["Repo privado", "fail"]]);
    expect(checks[0]!.fix).toMatch(/privado/);
  });

  it("cada paso de init pendiente es un fallo que se arregla con init", () => {
    const checks = githubChecks(
      done([
        { kind: "labels", action: "none", detail: "7 etiquetas al día" },
        { kind: "project", action: "none", detail: '"Agent – web" ya existe (#3)' },
        { kind: "link", action: "update", detail: "vincular al repo" },
        { kind: "columns", action: "none", detail: "6 columnas al día" },
        { kind: "settings", action: "update", detail: "borrar la rama al mergear y Squash merge permitido" },
      ]),
    );
    expect(statuses(checks)).toEqual([
      ["Repo privado", "ok"],
      ["Etiquetas", "ok"],
      ["Project", "ok"],
      ["Vínculo", "fail"],
      ["Columnas", "ok"],
      ["Ajustes", "fail"],
    ]);
    expect(checks[3]!.fix).toBe(`agent-runner init ${REPO}`);
  });
});

describe("fileChecks", () => {
  it("sin agent-runner.yml en la rama por defecto falla", () => {
    const checks = fileChecks({ repo: REPO, defaultBranch: "main", config: { found: false }, planned: [], initPr: undefined });
    expect(statuses(checks)).toEqual([["Config", "fail"]]);
    expect(checks[0]!.fix).toBe(`agent-runner init ${REPO}`);
  });

  it("un config inválido falla con el error", () => {
    const checks = fileChecks({
      repo: REPO,
      defaultBranch: "main",
      config: { found: true, error: "pullRequest.base: requerido" },
      planned: [],
      initPr: undefined,
    });
    expect(checks[0]).toMatchObject({ name: "Config", status: "fail", detail: expect.stringMatching(/pullRequest.base/) });
  });

  it("archivos faltantes fallan, desactualizados avisan, y el PR de init abierto se menciona", () => {
    const checks = fileChecks({
      repo: REPO,
      defaultBranch: "main",
      config: { found: true, base: "develop", baseExists: true },
      planned: [
        { path: ".github/agent-runner.yml", content: "", action: "keep" },
        { path: ".github/workflows/agent-run.yml", content: "", action: "create" },
        { path: ".github/workflows/agent-diagnose.yml", content: "", action: "update" },
        { path: "MANUAL.md", content: "", action: "keep" },
      ],
      initPr: "https://github.com/edcilo/web/pull/4",
    });
    expect(statuses(checks)).toEqual([
      ["Config", "ok"],
      ["Rama destino", "ok"],
      ["Archivos del flujo", "fail"],
    ]);
    expect(checks[2]!.detail).toMatch(/faltan: .github\/workflows\/agent-run.yml/);
    expect(checks[2]!.detail).toMatch(/desactualizados: .github\/workflows\/agent-diagnose.yml/);
    expect(checks[2]!.fix).toMatch(/pull\/4/);
  });

  it("solo desactualizados es un aviso; todo al día es ok", () => {
    const base = { repo: REPO, defaultBranch: "main", config: { found: true as const, base: "main", baseExists: true }, initPr: undefined };
    const outdated = fileChecks({ ...base, planned: [{ path: "MANUAL.md", content: "", action: "update" }] });
    expect(outdated[2]).toMatchObject({ status: "warn", fix: `agent-runner init ${REPO}` });
    const fine = fileChecks({ ...base, planned: [{ path: "MANUAL.md", content: "", action: "keep" }] });
    expect(fine[2]!.status).toBe("ok");
  });

  it("la rama destino inexistente falla", () => {
    const checks = fileChecks({
      repo: REPO,
      defaultBranch: "main",
      config: { found: true, base: "develop", baseExists: false },
      planned: [],
      initPr: undefined,
    });
    expect(checks[1]).toMatchObject({ name: "Rama destino", status: "fail" });
  });
});

describe("secretChecks", () => {
  it("cada secret faltante falla con su comando gh secret set", () => {
    const checks = secretChecks(REPO, ["AGENT_GH_TOKEN"]);
    expect(statuses(checks)).toEqual([
      ["AGENT_GH_TOKEN", "ok"],
      ["AGENT_SANDBOX_GH_TOKEN", "fail"],
    ]);
    expect(checks[1]!.fix).toBe(`gh secret set AGENT_SANDBOX_GH_TOKEN --repo ${REPO}`);
  });
});

describe("accessCheck", () => {
  const priv = (level?: string) => ({ visibility: "private", level });

  it("un repo de workflows público vale para repos de cualquier cuenta", () => {
    expect(accessCheck({ visibility: "public" }, "acme/web")).toMatchObject({
      status: "ok",
      detail: `${DEFAULT_WORKFLOWS_REPO}: público`,
    });
    expect(accessCheck({ visibility: "public" }, "edcilo/web").status).toBe("ok");
  });

  it("privado: acepta el acceso a nivel usuario u organización", () => {
    expect(accessCheck(priv("user"), "edcilo/web")).toMatchObject({
      status: "ok",
      detail: `${DEFAULT_WORKFLOWS_REPO}: privado, acceso a nivel user`,
    });
    expect(accessCheck(priv("organization"), "edcilo/web").status).toBe("ok");
  });

  it("privado: otro nivel falla con el comando para corregirlo", () => {
    const check = accessCheck(priv("none"), "edcilo/web");
    expect(check.status).toBe("fail");
    expect(check.fix).toMatch(/access_level=user/);
  });

  it("privado: si no se puede leer el nivel, solo avisa", () => {
    expect(accessCheck(priv(undefined), "edcilo/web").status).toBe("warn");
  });

  it("privado y de otra cuenta falla: GitHub solo lo deja usar desde repos del mismo dueño", () => {
    const check = accessCheck(priv("user"), "acme/web");
    expect(check.status).toBe("fail");
    expect(check.detail).toMatch(/acme.*edcilo/);
    expect(check.fix).toMatch(/--workflows/);
    expect(accessCheck(priv("user"), "EdCilo/web").status).toBe("ok");
  });

  it("si no se puede leer el repo de workflows, avisa", () => {
    expect(accessCheck({}, "acme/web")).toMatchObject({ status: "warn", detail: expect.stringContaining(DEFAULT_WORKFLOWS_REPO) });
  });

  it("usa el repo de workflows configurado", () => {
    expect(accessCheck(priv("user"), "acme/web", "acme/agent-runner")).toMatchObject({
      status: "ok",
      detail: "acme/agent-runner: privado, acceso a nivel user",
    });
    expect(accessCheck(priv("none"), "acme/web", "acme/agent-runner").fix).toContain("repos/acme/agent-runner/");
  });
});

describe("actionsPolicyCheck", () => {
  const WF = "edcilo/agent-runner";
  const check = (policy: Parameters<typeof actionsPolicyCheck>[0], repo = "acme/web") =>
    actionsPolicyCheck(policy, repo, WF, "v1");

  it("permitir todo pasa", () => {
    expect(check({ enabled: true, allowedActions: "all" })).toMatchObject({ status: "ok", detail: "permite todas las acciones" });
  });

  it("Actions desactivado falla", () => {
    expect(check({ enabled: false })).toMatchObject({ status: "fail", detail: expect.stringMatching(/desactivado/) });
  });

  it("solo locales: falla con workflows de otra cuenta y pasa con los de la misma", () => {
    const fail = check({ enabled: true, allowedActions: "local_only" });
    expect(fail.status).toBe("fail");
    expect(fail.detail).toContain(WF);
    expect(fail.fix).toContain(`${WF}/.github/workflows/*@*`);
    expect(check({ enabled: true, allowedActions: "local_only" }, "edcilo/web").status).toBe("ok");
  });

  it("seleccionadas: pasa si algún patrón cubre los workflows del paquete", () => {
    for (const pattern of [`${WF}/.github/workflows/*@*`, "edcilo/*", `${WF}/*`, "*"]) {
      expect(check({ enabled: true, allowedActions: "selected", patterns: [pattern] }).status, pattern).toBe("ok");
    }
  });

  it("seleccionadas: falla si ningún patrón los cubre", () => {
    const result = check({ enabled: true, allowedActions: "selected", patterns: ["actions/*", "edcilo/otro@*", `${WF}@v0`] });
    expect(result.status).toBe("fail");
    expect(result.fix).toContain(`${WF}/.github/workflows/*@*`);
  });

  it("seleccionadas con la misma cuenta pasa sin patrones", () => {
    expect(check({ enabled: true, allowedActions: "selected", patterns: [] }, "EdCilo/web").status).toBe("ok");
  });

  it("exigir SHA avisa: los callers usan el tag mayor", () => {
    expect(check({ enabled: true, allowedActions: "all", shaPinningRequired: true })).toMatchObject({
      status: "warn",
      detail: expect.stringContaining("@v1"),
    });
  });

  it("si no se pudo leer la política, avisa", () => {
    expect(check(undefined).status).toBe("warn");
  });
});

describe("cliVersionCheck", () => {
  const workflows = {
    "run.yml": 'env:\n      AGENT_RUNNER_REQUIRES: "0.1.1"\n',
    "diagnose.yml": 'env:\n      AGENT_RUNNER_REQUIRES: "0.2.0"\n',
  };

  it("toma la mayor versión requerida por los workflows", () => {
    expect(requiredCliVersion(workflows)).toBe("0.2.0");
    expect(requiredCliVersion({})).toBeUndefined();
  });

  it("un CLI más viejo falla con el comando de instalación", () => {
    const check = cliVersionCheck("0.1.2", workflows);
    expect(check.status).toBe("fail");
    expect(check.fix).toBe("npm i -g @edcilo/agent-runner@0.2.0");
  });

  it("un CLI igual o más nuevo está bien", () => {
    expect(cliVersionCheck("0.2.0", workflows).status).toBe("ok");
  });

  it("nombra el tag de los workflows", () => {
    expect(cliVersionCheck("1.0.0", workflows, "v1").detail).toBe("1.0.0 (los workflows @v1 piden 0.2.0)");
  });
});

describe("runnerNodeCheck", () => {
  const nvm = (v: string) => `/Users/x/.nvm/versions/node/v${v}/bin`;
  const current = { node: `${nvm("24.24.0")}/node`, nodeVersion: "24.24.0", version: "1.1.0" };
  const runtime = (node: string, nodeVersion: string, cliDir = node, cliVersion = "1.1.0") => ({
    node: `${node}/node`,
    nodeReal: `${node}/node`,
    nodeVersion,
    cli: { path: `${cliDir}/agent-runner`, version: cliVersion },
  });

  it("igual que la terminal: ok", () => {
    expect(runnerNodeCheck(runtime(nvm("24.24.0"), "24.24.0"), current)).toMatchObject({
      section: "Runner (Mac)",
      name: "Node del runner",
      status: "ok",
      detail: "Node 24.24.0 y agent-runner 1.1.0, igual que esta terminal",
    });
  });

  it("con un node menor que 24 falla, aunque agent-runner salga de otra versión", () => {
    const check = runnerNodeCheck(runtime(nvm("18.18.2"), "18.18.2", nvm("24.21.0")), current);

    expect(check.status).toBe("fail");
    expect(check.detail).toContain("Node 18.18.2");
    expect(check.detail).toContain(`${nvm("18.18.2")}/node`);
    expect(check.fix).toContain("agent-runner runner repath");
    expect(check.fix).toContain("@1.1.0");
  });

  it("agent-runner de otra versión de Node: avisa", () => {
    const check = runnerNodeCheck(runtime(nvm("24.24.0"), "24.24.0", nvm("24.21.0")), current);

    expect(check.status).toBe("warn");
    expect(check.detail).toContain(`${nvm("24.21.0")}/agent-runner`);
    expect(check.detail).toContain(`${nvm("24.24.0")}/node`);
  });

  it("otra versión de agent-runner: avisa con las dos versiones", () => {
    const check = runnerNodeCheck(runtime(nvm("24.24.0"), "24.24.0", nvm("24.24.0"), "1.0.2"), current);

    expect(check.status).toBe("warn");
    expect(check.detail).toMatch(/agent-runner 1\.0\.2.*1\.1\.0/);
  });

  it("otro node que el de la terminal: avisa con los dos", () => {
    const check = runnerNodeCheck(runtime(nvm("24.21.0"), "24.21.0"), current);

    expect(check.status).toBe("warn");
    expect(check.detail).toMatch(/Node 24\.21\.0.*Node 24\.24\.0/);
    expect(check.fix).toContain("agent-runner runner repath");
  });

  it("compara la ruta real del node (enlaces de Homebrew)", () => {
    const brew = {
      node: "/opt/homebrew/bin/node",
      nodeReal: "/opt/homebrew/Cellar/node/26.1.0/bin/node",
      nodeVersion: "26.1.0",
      cli: { path: "/opt/homebrew/bin/agent-runner", version: "1.1.0" },
    };
    const check = runnerNodeCheck(brew, { node: "/opt/homebrew/Cellar/node/26.1.0/bin/node", nodeVersion: "26.1.0", version: "1.1.0" });

    expect(check.status).toBe("ok");
  });
});

describe("runnersNodeChecks (doctor de la Mac)", () => {
  const current = { node: "/n/24.24.0/node", nodeVersion: "24.24.0", version: "1.1.0" };
  const ok = { node: "/n/24.24.0/node", nodeReal: "/n/24.24.0/node", nodeVersion: "24.24.0", cli: { path: "/n/24.24.0/agent-runner", version: "1.1.0" } };

  it("todos bien: un solo ok", () => {
    expect(runnersNodeChecks([{ repo: "a/b", runtime: ok }, { repo: "c/d", runtime: ok }], current)).toEqual([
      expect.objectContaining({ section: "Repos", name: "Node de los runners", status: "ok" }),
    ]);
  });

  it("un chequeo por runner con problemas, con el repo en el nombre", () => {
    const old = { ...ok, node: "/n/18/node", nodeReal: "/n/18/node", nodeVersion: "18.18.2" };
    const checks = runnersNodeChecks(
      [{ repo: "a/b", runtime: ok }, { repo: "c/d", runtime: old }, { repo: "e/f", runtime: undefined }],
      current,
    );

    expect(checks.map((check) => `${check.name}/${check.status}`)).toEqual(["Node: c/d/fail", "Node: e/f/fail"]);
    expect(checks[1]!.detail).toMatch(/no encuentra node/);
  });

  it("sin runners no muestra nada", () => {
    expect(runnersNodeChecks([], current)).toEqual([]);
  });
});

describe("runnerLocalChecks", () => {
  const dir = "/Users/x/.agent-runner/edcilo/web/runner";
  const plist = (session: "true" | "false") =>
    `<plist><dict><key>Label</key><string>x</string><key>SessionCreate</key>\n    <${session}/></dict></plist>`;
  const good = {
    repo: REPO,
    dir,
    runnerFile: '﻿{"gitHubUrl":"https://github.com/edcilo/web"}',
    legacy: false,
    servicePath: "/Users/x/Library/LaunchAgents/actions.runner.edcilo-web.mac-agent.plist",
    plist: plist("false"),
    loaded: true,
    missingBins: [],
  };

  it("todo bien", () => {
    expect(statuses(runnerLocalChecks(good))).toEqual([
      ["Instalación", "ok"],
      ["Servicio", "ok"],
      ["SessionCreate", "ok"],
      ["PATH del runner", "ok"],
    ]);
  });

  it("con el runtime, agrega Node del runner; si node falta del PATH, solo falla el PATH", () => {
    const current = { node: "/n/node", nodeVersion: "24.24.0", version: "1.1.0" };
    const runtime = { node: "/n/node", nodeReal: "/n/node", nodeVersion: "24.24.0", cli: { path: "/n/agent-runner", version: "1.1.0" } };

    expect(statuses(runnerLocalChecks({ ...good, runtime, current })).at(-1)).toEqual(["Node del runner", "ok"]);
    const names = statuses(runnerLocalChecks({ ...good, missingBins: ["node"], runtime: undefined, current })).map(([name]) => name);
    expect(names).not.toContain("Node del runner");
  });

  it("sin runner: falla e indica init; con el runner viejo, indica la migración", () => {
    const missing = runnerLocalChecks({ ...good, runnerFile: undefined });
    expect(statuses(missing)).toEqual([["Instalación", "fail"]]);
    expect(missing[0]!.fix).toMatch(/agent-runner init edcilo\/web/);
    const legacy = runnerLocalChecks({ ...good, runnerFile: undefined, legacy: true });
    expect(legacy[0]!.detail).toMatch(/actions-runner/);
    expect(legacy[0]!.fix).toMatch(/migrate-runner\.sh/);
  });

  it("un runner registrado en otro repo falla", () => {
    const checks = runnerLocalChecks({ ...good, runnerFile: '{"gitHubUrl":"https://github.com/edcilo/otro"}' });
    expect(checks[0]).toMatchObject({ status: "fail", detail: expect.stringMatching(/edcilo\/otro/) });
  });

  it("sin servicio instalado falla y no sigue con SessionCreate", () => {
    expect(statuses(runnerLocalChecks({ ...good, servicePath: undefined, plist: undefined }))).toEqual([
      ["Instalación", "ok"],
      ["Servicio", "fail"],
    ]);
  });

  it("servicio detenido, SessionCreate en true y binarios fuera del PATH fallan", () => {
    const checks = runnerLocalChecks({ ...good, loaded: false, plist: plist("true"), missingBins: ["sbx", "docker"] });
    expect(statuses(checks)).toEqual([
      ["Instalación", "ok"],
      ["Servicio", "fail"],
      ["SessionCreate", "fail"],
      ["PATH del runner", "fail"],
    ]);
    expect(checks[1]!.fix).toBe(`cd ${dir} && ./svc.sh start`);
    expect(checks[2]!.fix).toMatch(/plutil -replace SessionCreate -bool false/);
    expect(checks[3]!.detail).toMatch(/sbx, docker/);
  });
});

describe("macConfigChecks", () => {
  const base = { path: "/Users/ana/.agent-runner/config.env", runnerDir: "/r", runnerEnv: "LANG=en_US.UTF-8\n" };

  it("sin config.env: valores por defecto", () => {
    expect(macConfigChecks({ ...base, values: undefined })).toEqual([
      expect.objectContaining({ name: "Configuración global", status: "ok", detail: expect.stringMatching(/valores por defecto/) }),
    ]);
  });

  it("con config.env muestra sus valores", () => {
    const [check] = macConfigChecks({ ...base, values: { AGENT_MAX_CONCURRENT: "1" } });

    expect(check).toMatchObject({ status: "ok" });
    expect(check?.detail).toContain("/Users/ana/.agent-runner/config.env: AGENT_MAX_CONCURRENT=1");
  });

  it("avisa si el .env del runner define un ajuste global (gana sobre config.env)", () => {
    const checks = macConfigChecks({
      ...base,
      values: { AGENT_MAX_CONCURRENT: "1" },
      runnerEnv: "LANG=en_US.UTF-8\nAGENT_MAX_CONCURRENT=2\n",
    });

    expect(checks[1]).toMatchObject({ name: "Runner .env", status: "warn" });
    expect(checks[1]?.detail).toContain("AGENT_MAX_CONCURRENT");
    expect(checks[1]?.fix).toMatch(/\/r\/\.env.*config\.env.*svc\.sh/s);
  });
});

describe("runnerRemoteCheck", () => {
  it("mac-agent online con la etiqueta agent", () => {
    const check = runnerRemoteCheck([{ name: "mac-agent", status: "online", busy: true, labels: ["self-hosted", "agent"] }]);
    expect(check).toMatchObject({ status: "ok", detail: expect.stringMatching(/ocupado/) });
  });

  it("no registrado, offline o sin etiqueta fallan", () => {
    expect(runnerRemoteCheck([]).status).toBe("fail");
    expect(runnerRemoteCheck([{ name: "mac-agent", status: "offline", busy: false, labels: ["agent"] }]).status).toBe("fail");
    expect(runnerRemoteCheck([{ name: "mac-agent", status: "online", busy: false, labels: ["self-hosted"] }]).status).toBe(
      "fail",
    );
  });
});

describe("sbxCheck", () => {
  const diagnose = (auth: string) =>
    [
      "  ✓ CLI binary — found",
      "  ! Binary version — update available: v0.48.0 (running v0.47.0)",
      "  ✓ Daemon — healthy",
      `  ${auth}`,
    ].join("\n");

  it("sin ✗ en sbx diagnose está bien (los avisos no fallan)", () => {
    expect(sbxCheck(diagnose("✓ Authentication — authenticated"))).toMatchObject({ name: "sbx", status: "ok" });
  });

  it("sin sesión de Docker falla y pide sbx login", () => {
    const check = sbxCheck(diagnose("✗ Authentication — not signed in"));
    expect(check).toMatchObject({ status: "fail", detail: expect.stringMatching(/Authentication — not signed in/) });
    expect(check.fix).toMatch(/sbx login/);
  });

  it("otro ✗ falla con sbx diagnose como arreglo", () => {
    const check = sbxCheck("  ✗ Daemon — not running");
    expect(check).toMatchObject({ status: "fail", fix: expect.stringMatching(/sbx diagnose/) });
  });

  it("una salida sin resultados reconocibles avisa", () => {
    expect(sbxCheck("command not found").status).toBe("warn");
  });
});

describe("networkCheck", () => {
  it("sin la clave ni reglas propias no hay nada que mostrar", () => {
    expect(networkCheck(undefined, { exists: true, applied: [] })).toBeUndefined();
    expect(networkCheck(undefined, { exists: false, applied: [] })).toBeUndefined();
  });

  it("sin la clave, avisa de las reglas agregadas a mano: se pierden al recrear el sandbox", () => {
    const check = networkCheck(undefined, { exists: true, applied: ["www.i18next.com", "jestjs.io"] })!;

    expect(check).toMatchObject({ section: "Sandbox", name: "Red del sandbox", status: "warn" });
    expect(check.detail).toContain("www.i18next.com, jestjs.io");
    expect(check.detail).toMatch(/se pierden/);
    expect(check.fix).toMatch(/sandbox\.network/);
  });

  it("con las reglas aplicadas, las lista", () => {
    const check = networkCheck(["jestjs.io", "www.i18next.com"], { exists: true, applied: ["www.i18next.com", "jestjs.io"] })!;

    expect(check).toMatchObject({ status: "ok" });
    expect(check.detail).toMatch(/aplicadas: jestjs\.io, www\.i18next\.com/);
  });

  it("sin sandbox todavía, dice que se aplican al crearlo", () => {
    const check = networkCheck(["jestjs.io"], { exists: false, applied: [] })!;

    expect(check).toMatchObject({ status: "ok" });
    expect(check.detail).toMatch(/jestjs\.io.*se aplican/);
  });

  it("si difieren, dice qué falta y qué sobra, y que se sincroniza sola en la próxima tarea", () => {
    const check = networkCheck(["jestjs.io", "reactnative.dev"], { exists: true, applied: ["jestjs.io", "viejo.example.com"] })!;

    expect(check).toMatchObject({ status: "ok" });
    expect(check.detail).toMatch(/faltan: reactnative\.dev/);
    expect(check.detail).toMatch(/sobran: viejo\.example\.com/);
    expect(check.detail).toMatch(/próxima tarea/);
  });

  it("una lista vacía sin reglas aplicadas no tiene reglas propias", () => {
    expect(networkCheck([], { exists: true, applied: [] })).toMatchObject({ status: "ok", detail: expect.stringMatching(/sin reglas propias/) });
  });
});

describe("mcpChecks", () => {
  const registry = [
    { name: "context7", type: "remote", status: "needs-auth" },
    { name: "notion", type: "remote", status: "ready" },
    { name: "local-x", type: "local", status: "ready" },
  ];
  const staticSandbox = { exists: true, mode: "static", servers: ["notion"] };

  it("sin sandbox.mcp y con el sandbox estático no hay nada que mostrar", () => {
    expect(mcpChecks(undefined, registry, staticSandbox)).toEqual([]);
    expect(mcpChecks(undefined, registry, { exists: false, mode: "", servers: [] })).toEqual([]);
  });

  it("avisa si el sandbox sigue con MCP dinámico, aunque el repo no declare servidores", () => {
    const [check] = mcpChecks(undefined, registry, { exists: true, mode: "dynamic", servers: [] });

    expect(check).toMatchObject({ section: "Sandbox", name: "MCP del sandbox", status: "warn" });
    expect(check!.detail).toMatch(/dinámico/);
    expect(check!.fix).toMatch(/agent-runner sandbox reset/);
  });

  it("un servidor listo está bien; uno sin autorizar avisa con sbx mcp auth", () => {
    const checks = mcpChecks(["notion", "context7"], registry, staticSandbox);

    expect(checks.find((c) => c.name === "MCP notion")).toMatchObject({ status: "ok" });
    expect(checks.find((c) => c.name === "MCP context7")).toMatchObject({
      status: "warn",
      fix: expect.stringMatching(/sbx mcp auth context7/),
    });
  });

  it("un servidor que no está registrado falla con sbx mcp add", () => {
    const [check] = mcpChecks(["linear"], registry, staticSandbox);

    expect(check).toMatchObject({ name: "MCP linear", status: "fail", fix: expect.stringMatching(/sbx mcp add linear/) });
  });

  it("un servidor local falla: correría en la Mac con todos tus permisos", () => {
    const [check] = mcpChecks(["local-x"], registry, staticSandbox);

    expect(check).toMatchObject({ name: "MCP local-x", status: "fail" });
    expect(check!.detail).toMatch(/Mac/);
  });

  it("con servidores declarados y el sandbox estático, dice cuáles están cargados", () => {
    const checks = mcpChecks(["notion", "context7"], registry, staticSandbox);

    expect(checks.find((c) => c.name === "MCP del sandbox")).toMatchObject({
      status: "ok",
      detail: expect.stringMatching(/cargados: notion.*próxima tarea: context7/),
    });
  });
});

describe("protectedPathsCheck", () => {
  it("con .github/ y .claude/ protegidas está bien", () => {
    expect(protectedPathsCheck([".github/", ".claude/"])).toMatchObject({
      section: "Archivos",
      name: "Rutas protegidas",
      status: "ok",
      detail: ".github/, .claude/",
    });
  });

  it("acepta .claude sin barra o con ./", () => {
    expect(protectedPathsCheck([".github/", ".claude"]).status).toBe("ok");
    expect(protectedPathsCheck([".github/", "./.claude/"]).status).toBe("ok");
  });

  it("sin .claude/ avisa: el agente podría cambiar sus propias skills y configuración", () => {
    const check = protectedPathsCheck([".github/", "infra/"]);

    expect(check.status).toBe("warn");
    expect(check.detail).toMatch(/\.claude\//);
    expect(check.fix).toContain('protectedPaths: [".github/", "infra/", ".claude/"]');
  });
});

describe("repoSkillsCheck", () => {
  const skill = (name: string, description = "Use when…") => `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`;

  it("sin .claude/skills no hay nada que mostrar", () => {
    expect(repoSkillsCheck(undefined)).toBeUndefined();
    expect(repoSkillsCheck([])).toBeUndefined();
  });

  it("lista las skills bien formadas", () => {
    const check = repoSkillsCheck([
      { dir: "release-codename", skillMd: skill("release-codename") },
      { dir: "api-style", skillMd: skill("api-style") },
    ])!;

    expect(check).toMatchObject({ section: "Archivos", name: "Skills del repo", status: "ok" });
    expect(check.detail).toContain("release-codename, api-style");
  });

  it("avisa de una carpeta sin SKILL.md y de un frontmatter sin name o description", () => {
    const check = repoSkillsCheck([
      { dir: "ok", skillMd: skill("ok") },
      { dir: "vacia", skillMd: undefined },
      { dir: "sin-desc", skillMd: "---\nname: sin-desc\n---\n" },
      { dir: "sin-frontmatter", skillMd: "# Hola\n" },
      { dir: "yaml-roto", skillMd: "---\nname: [x\n---\n" },
    ])!;

    expect(check.status).toBe("warn");
    expect(check.detail).toMatch(/vacia: sin SKILL\.md/);
    expect(check.detail).toMatch(/sin-desc: .*description/);
    expect(check.detail).toMatch(/sin-frontmatter: .*name.*description/);
    expect(check.detail).toMatch(/yaml-roto: /);
    expect(check.detail).not.toMatch(/(^|; )ok:/);
    expect(check.fix).toMatch(/SKILL\.md/);
  });
});

describe("sbxSkillsCheck", () => {
  it("la carpeta de skills de sbx vacía o inexistente está bien", () => {
    expect(sbxSkillsCheck([])).toMatchObject({ section: "Sandbox", name: "Skills de sbx", status: "ok" });
    expect(sbxSkillsCheck(undefined)).toMatchObject({ status: "ok" });
  });

  it("con contenido avisa: se montaría en todos los sandboxes", () => {
    const check = sbxSkillsCheck(["mi-skill", ".DS_Store"]);

    expect(check).toMatchObject({ status: "warn" });
    expect(check.detail).toContain("mi-skill");
    expect(check.detail).not.toContain(".DS_Store");
    expect(check.detail).toMatch(/todos los sandboxes/);
    expect(check.fix).toMatch(/\.claude\/skills/);
  });

  it("ignora los archivos ocultos del sistema", () => {
    expect(sbxSkillsCheck([".DS_Store"]).status).toBe("ok");
  });
});

describe("templateCheck", () => {
  const base = { repository: "docker.io/docker/sandbox-templates", tag: "claude-code-docker", created_at: "2026-09-23T18:15:37Z" };

  it("sin plantilla propia no hay nada que comprobar", () => {
    expect(templateCheck(undefined, [base])).toBeUndefined();
  });

  it("plantilla no cargada en sbx falla", () => {
    expect(templateCheck("agent-node:1", [base])!.status).toBe("fail");
  });

  it("si la base es más nueva que la plantilla, avisa que hay que reconstruirla", () => {
    const old = { repository: "agent-node", tag: "1", created_at: "2026-09-01T00:00:00Z" };
    expect(templateCheck("agent-node:1", [base, old])!.status).toBe("warn");
    const fresh = { ...old, created_at: "2026-10-01T00:00:00Z" };
    expect(templateCheck("agent-node:1", [base, fresh])!.status).toBe("ok");
  });

  it("encuentra la plantilla también con el prefijo docker.io/library", () => {
    const image = { repository: "docker.io/library/agent-node", tag: "1", created_at: "2026-10-01T00:00:00Z" };
    expect(templateCheck("agent-node:1", [base, image])!.status).toBe("ok");
  });
});

describe("tokenTestCheck", () => {
  it("omitida", () => {
    expect(tokenTestCheck({ kind: "skipped", reason: "--skip-sandbox" })).toMatchObject({ status: "skip" });
  });

  it("run exitoso o fallido, con los pasos que fallaron", () => {
    const url = "https://github.com/edcilo/web/actions/runs/1";
    expect(tokenTestCheck({ kind: "run", conclusion: "success", url, failedSteps: [] }).status).toBe("ok");
    const failed = tokenTestCheck({ kind: "run", conclusion: "failure", url, failedSteps: ["Token del agente"] });
    expect(failed).toMatchObject({ status: "fail", detail: expect.stringMatching(/Token del agente/) });
    expect(failed.fix).toContain(url);
  });

  it("si el run no terminó a tiempo, avisa", () => {
    expect(tokenTestCheck({ kind: "timeout", url: "u" }).status).toBe("warn");
  });
});

describe("formatDoctor y doctorExitCode", () => {
  const checks: Check[] = [
    { section: "GitHub", name: "Repo privado", status: "ok", detail: "privado" },
    { section: "Runner", name: "Servicio", status: "fail", detail: "detenido", fix: "./svc.sh start" },
    { section: "Runner", name: "PATH", status: "warn", detail: "x" },
  ];

  it("agrupa por sección y muestra cómo arreglar", () => {
    const text = formatDoctor(REPO, checks);
    expect(text).toContain("GitHub\n  ✓ Repo privado: privado");
    expect(text).toContain("  ✗ Servicio: detenido\n      → ./svc.sh start");
    expect(text).toMatch(/1 problema/);
  });

  it("sale con 1 si algo falla; los avisos no cuentan", () => {
    expect(doctorExitCode(checks)).toBe(1);
    expect(doctorExitCode(checks.filter((check) => check.status !== "fail"))).toBe(0);
  });
});

describe("tokenScopesCheck", () => {
  it("con los scopes de init pasa", () => {
    expect(tokenScopesCheck(["repo", "workflow", "project", "read:org"])).toMatchObject({
      section: "GitHub",
      name: "Token de gh",
      status: "ok",
      detail: "scopes: repo, workflow, project, read:org",
    });
  });

  it("sin los de lectura falla", () => {
    expect(tokenScopesCheck(["repo", "workflow"])).toMatchObject({
      status: "fail",
      detail: expect.stringContaining("read:project"),
      fix: "gh auth refresh -h github.com -s project",
    });
  });

  it("sin los que solo usa init avisa", () => {
    expect(tokenScopesCheck(["repo", "read:project"])).toMatchObject({
      status: "warn",
      detail: expect.stringMatching(/init.*workflow, project/),
      fix: "gh auth refresh -h github.com -s workflow,project",
    });
  });

  it("un token sin scopes clásicos avisa que no se pueden revisar", () => {
    expect(tokenScopesCheck(undefined)).toMatchObject({ status: "warn", detail: expect.stringMatching(/fine-grained/) });
  });

  it("acepta otra sección", () => {
    expect(tokenScopesCheck(["repo"], "Mac").section).toBe("Mac");
  });
});

describe("checks de la Mac", () => {
  it("systemCheck: solo macOS", () => {
    expect(systemCheck("darwin").status).toBe("ok");
    expect(systemCheck("linux")).toMatchObject({ status: "fail", detail: expect.stringContaining("linux") });
  });

  it("nodeCheck: 24 o superior", () => {
    expect(nodeCheck("24.21.0")).toMatchObject({ status: "ok", detail: "24.21.0" });
    expect(nodeCheck("25.0.1").status).toBe("ok");
    expect(nodeCheck("22.11.0")).toMatchObject({ status: "fail", fix: expect.stringContaining("nvm install 24") });
  });

  it("ghAccountCheck: cuenta o cómo iniciar sesión", () => {
    expect(ghAccountCheck("octocat")).toMatchObject({ status: "ok", detail: "sesión de octocat" });
    expect(ghAccountCheck(undefined)).toMatchObject({ status: "fail", fix: "gh auth login" });
  });

  it("dockerCheck: Docker Desktop abierto", () => {
    expect(dockerCheck({ exitCode: 0, stdout: "29.1.2\n", stderr: "" })).toMatchObject({ status: "ok", detail: "Docker 29.1.2" });
    expect(dockerCheck({ exitCode: 1, stdout: "", stderr: "Cannot connect to the Docker daemon" })).toMatchObject({
      status: "fail",
      fix: expect.stringContaining("Docker Desktop"),
    });
    expect(dockerCheck({ exitCode: null, stdout: "", stderr: "", timedOut: true })).toMatchObject({
      status: "fail",
      detail: expect.stringMatching(/no respondió a tiempo/),
    });
    expect(dockerCheck(undefined)).toMatchObject({ status: "fail", detail: expect.stringMatching(/no está instalado/) });
  });

  it("claudeCheck: secret global anthropic en sbx", () => {
    expect(claudeCheck("(global) service anthropic (oauth configured)\n").status).toBe("ok");
    expect(claudeCheck("no secrets\n")).toMatchObject({ status: "fail", fix: expect.stringContaining("sbx run claude") });
  });

  it("reposCheck: repos activos o cómo activar uno", () => {
    expect(reposCheck(["edcilo/web", "acme/api"])).toMatchObject({
      status: "ok",
      detail: "edcilo/web, acme/api (revisa cada uno con agent-runner doctor owner/name)",
    });
    expect(reposCheck([])).toMatchObject({ status: "ok", detail: expect.stringMatching(/ninguno.*init/) });
  });
});

describe("tokenIssueCheck", () => {
  it("sin issue abierto pasa", () => {
    expect(tokenIssueCheck(undefined)).toMatchObject({ section: "Secrets", name: "Issue de tokens", status: "ok" });
  });

  it("con un token inválido falla y enlaza el issue", () => {
    expect(
      tokenIssueCheck({ number: 41, url: "https://github.com/o/r/issues/41", body: "| `AGENT_GH_TOKEN` | — | inválido |" }),
    ).toMatchObject({ status: "fail", detail: expect.stringContaining("#41"), fix: expect.stringContaining("issues/41") });
  });

  it("con tokens por vencer avisa", () => {
    expect(tokenIssueCheck({ number: 41, url: "u", body: "| `AGENT_GH_TOKEN` | 2027-01-06 | 3 |" }).status).toBe("warn");
  });
});
