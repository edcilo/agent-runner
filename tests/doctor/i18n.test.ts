import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  accessCheck,
  actionsPolicyCheck,
  claudeCheck,
  cliVersionCheck,
  dockerCheck,
  fileChecks,
  formatDoctor,
  ghAccountCheck,
  githubChecks,
  macConfigChecks,
  nodeCheck,
  reposCheck,
  runnerLocalChecks,
  runnerRemoteCheck,
  sbxCheck,
  secretChecks,
  systemCheck,
  templateCheck,
  tokenIssueCheck,
  tokenScopesCheck,
  tokenTestCheck,
  type Check,
} from "../../src/doctor/checks.js";
import { runMacDoctor } from "../../src/doctor/mac.js";
import { checkAgentToken, formatTokenCheck } from "../../src/doctor/token-check.js";
import { setLang } from "../../src/i18n/index.js";

/** Palabras que delatan un texto en español. */
const SPANISH = /[áéíóúñ¿¡]|\b(falta|faltan|no se|del|para|está|repos de|sin|todavía|revisa|hace falta)\b/i;

const text = (checks: readonly (Check | undefined)[]) =>
  checks
    .filter((check): check is Check => check !== undefined)
    .map((check) => `${check.section} | ${check.name} | ${check.detail} | ${check.fix ?? ""}`)
    .join("\n");

describe("doctor en inglés", () => {
  beforeEach(() => setLang("en"));
  afterEach(() => setLang(undefined));

  it("los checks no dejan texto en español", () => {
    const checks: (Check | undefined)[] = [
      ...githubChecks({ outcome: "refused", reason: "public-repo", repo: "acme/web" }),
      ...githubChecks({
        outcome: "done",
        repo: "acme/web",
        ownerType: "User",
        dryRun: true,
        empty: false,
        defaultBranch: "main",
        project: undefined,
        steps: [{ kind: "labels", action: "create", detail: "x" }],
      }),
      tokenScopesCheck(undefined),
      tokenScopesCheck(["repo"]),
      tokenScopesCheck(["repo", "read:project"]),
      systemCheck("linux"),
      nodeCheck("22.0.0"),
      ghAccountCheck(undefined),
      dockerCheck(undefined),
      dockerCheck({ exitCode: null, stdout: "", stderr: "", timedOut: true }),
      dockerCheck({ exitCode: 1, stdout: "", stderr: "" }),
      claudeCheck(""),
      reposCheck([]),
      reposCheck(["acme/web"]),
      ...fileChecks({ repo: "acme/web", defaultBranch: undefined, config: { found: false }, planned: [], initPr: undefined }),
      ...fileChecks({
        repo: "acme/web",
        defaultBranch: "main",
        config: { found: true, base: "dev", baseExists: false },
        planned: [
          { path: "a.yml", content: "", action: "create" },
          { path: "b.yml", content: "", action: "update" },
        ],
        initPr: "https://github.com/acme/web/pull/1",
      }),
      ...secretChecks("acme/web", []),
      tokenIssueCheck(undefined),
      tokenIssueCheck({ number: 4, url: "u", body: "| `X` | — | inválido |" }),
      tokenIssueCheck({ number: 4, url: "u", body: "" }),
      accessCheck({}, "acme/web"),
      accessCheck({ visibility: "private", level: "user" }, "acme/web"),
      accessCheck({ visibility: "private" }, "edcilo/web"),
      accessCheck({ visibility: "private", level: "none" }, "edcilo/web"),
      actionsPolicyCheck(undefined, "acme/web"),
      actionsPolicyCheck({ enabled: false }, "acme/web"),
      actionsPolicyCheck({ enabled: true, allowedActions: "local_only" }, "acme/web"),
      actionsPolicyCheck({ enabled: true, allowedActions: "selected", patterns: [] }, "acme/web"),
      actionsPolicyCheck({ enabled: true, allowedActions: "all", shaPinningRequired: true }, "acme/web"),
      cliVersionCheck("0.1.0", {}),
      cliVersionCheck("0.1.0", { "a.yml": 'AGENT_RUNNER_REQUIRES: "0.2.0"' }),
      ...runnerLocalChecks({ repo: "acme/web", dir: "/d", runnerFile: undefined, legacy: true, servicePath: undefined, plist: undefined, loaded: false, missingBins: [] }),
      ...runnerLocalChecks({ repo: "acme/web", dir: "/d", runnerFile: "{}", legacy: false, servicePath: undefined, plist: undefined, loaded: false, missingBins: [] }),
      ...runnerLocalChecks({
        repo: "acme/web",
        dir: "/d",
        runnerFile: '{"gitHubUrl":"https://github.com/acme/web"}',
        legacy: false,
        servicePath: "/p.plist",
        plist: "<plist/>",
        loaded: false,
        missingBins: ["sbx"],
      }),
      ...macConfigChecks({ path: "/c.env", values: undefined, runnerDir: "/d", runnerEnv: "AGENT_MAX_CONCURRENT=2" }),
      runnerRemoteCheck([]),
      runnerRemoteCheck([{ name: "mac-agent", status: "online", busy: false, labels: [] }]),
      runnerRemoteCheck([{ name: "mac-agent", status: "offline", busy: false, labels: ["agent"] }]),
      sbxCheck(""),
      sbxCheck("  ✗ Authentication — not signed in"),
      templateCheck("mine", []),
      templateCheck("mine", [
        { repository: "mine", tag: "latest", created_at: "2026-01-01T00:00:00Z" },
        { repository: "docker.io/docker/sandbox-templates", tag: "claude-code-docker", created_at: "2026-02-01T00:00:00Z" },
      ]),
      tokenTestCheck({ kind: "skipped", reason: "--skip-sandbox" }),
      tokenTestCheck({ kind: "timeout", url: "u" }),
      tokenTestCheck({ kind: "run", conclusion: "failure", url: "u", failedSteps: ["x"] }),
    ];
    const output = text(checks);
    expect(output).not.toMatch(SPANISH);
    expect(output).toContain("Files | Config | no .github/agent-runner.yml (empty repo)");
    expect(output).toContain("Package | Actions policy | Actions is disabled in acme/web");
  });

  it("el resumen y el encabezado", () => {
    const fail: Check = { section: "Mac", name: "System", status: "fail", detail: "x" };
    const warn: Check = { section: "Mac", name: "Node.js", status: "warn", detail: "y" };
    expect(formatDoctor("acme/web", [warn]).split("\n").at(-1)).toBe("All set (1 warning).");
    expect(formatDoctor("acme/web", [fail, warn, warn]).split("\n").at(-1)).toBe("1 problem and 2 warnings.");
  });

  it("el doctor de la Mac usa las secciones en inglés", async () => {
    const checks = await runMacDoctor({
      platform: "darwin",
      nodeVersion: "24.0.0",
      version: "1.0.0",
      githubAccount: async () => undefined,
      docker: async () => undefined,
      sbxDiagnose: () => Promise.reject(new Error("boom")),
      sbxSecrets: async () => "",
      macConfig: async () => ({ path: "/c.env", values: {}, runnerDir: "", runnerEnv: undefined }),
      repos: async () => [],
      sbxSkills: async () => ["global-skill"],
      current: { node: "/n/24/node", nodeVersion: "24.24.0", version: "1.1.0" },
      runnersNode: async () => [{ repo: "acme/web", runtime: undefined }],
    });
    expect([...new Set(checks.map((check) => check.section))]).toEqual(["Mac", "GitHub", "Sandbox", "Configuration", "Repos"]);
    expect(text(checks)).not.toMatch(SPANISH);
    expect(checks.find((check) => check.detail === "boom")?.name).toBe("Read");
  });

  it("la prueba del token del agente", async () => {
    const result = await checkAgentToken(
      {
        syncMirror: async () => ({ path: "/m" }) as never,
        sbx: {
          create: async () => {},
          setGitHubToken: async () => {},
          exec: async () => ({ exitCode: 1, stdout: "", stderr: "denied", timedOut: false }),
          remove: async () => {},
        } as never,
        expiresAt: async () => 0,
        identity: () => Promise.reject(new Error("401")),
        now: () => 86_400_000 * 2,
      },
      { sandboxName: "s", token: "t", branch: "b", template: undefined },
    );
    const output = formatTokenCheck(result);
    expect(output).toContain("✗ Expiration: expired on 1970-01-01");
    expect(output).toContain("✗ Write (git push --dry-run): exited with 1: denied");
    expect(output).not.toMatch(SPANISH);
  });
});
