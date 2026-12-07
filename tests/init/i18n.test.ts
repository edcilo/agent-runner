import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { requireScopes } from "../../src/github/scopes.js";
import { setLang } from "../../src/i18n/index.js";
import { detectStack, formatInitFiles, languageConflict, resolveAnswers, sandboxNote, type InitAnswers } from "../../src/init/files.js";
import {
  statusColumns,
  formatInitGithub,
  initGithub,
  type InitGithubGateway,
  type ProjectState,
  type RepoState,
} from "../../src/init/github.js";
import { formatInitRunner, renderRunnerScript, secretSteps } from "../../src/init/runner.js";

const SPANISH = /[áéíóúñ¿¡]|\b(falta|faltan|no se|del|para|está|sin|todavía|revisa|hace falta|crear|vinculado|rama|ya existe|etiquetas)\b/i;
const english = (text: string) => expect(text).not.toMatch(SPANISH);

beforeEach(() => setLang("en"));
afterEach(() => setLang(undefined));

function gateway(repo: Partial<RepoState> = {}, project?: ProjectState): InitGithubGateway {
  const state: RepoState = {
    id: "R_1",
    ownerId: "O_1",
    ownerLogin: "acme",
    ownerType: "Organization",
    isPrivate: true,
    isEmpty: false,
    defaultBranch: "main",
    deleteBranchOnMerge: false,
    squashMergeAllowed: true,
    ...repo,
  };
  return {
    repo: async () => state,
    labels: async () => [],
    createLabel: async () => {},
    updateLabel: async () => {},
    configuredProject: async () => undefined,
    findProject: async () => project,
    createProject: async (_owner, title, repoId) => ({
      id: "P_1",
      number: 7,
      url: "https://github.com/orgs/acme/projects/7",
      title,
      statusField: { id: "F_1", options: [] },
      linkedRepoIds: [repoId],
      itemCount: 0,
    }),
    linkProject: async () => {},
    setStatusOptions: async () => {},
    updateRepoSettings: async () => {},
  };
}

describe("init in English", () => {
  it("GitHub steps, dry run and organization notes", async () => {
    const dry = formatInitGithub(await initGithub(gateway(), "acme/web", { dryRun: true }));
    english(dry);
    expect(dry).toContain("init acme/web (dry run: nothing was changed)");
    expect(dry).toContain("Labels: create agent:ready");
    expect(dry).toContain('Project: create "Agent – web" linked to the repo');
    expect(dry).toContain("Repo owned by the organization acme:");
    expect(dry).toContain("Default branch: main. The workflow files will go in a PR.");

    const done = formatInitGithub(
      await initGithub(
        gateway(
          { ownerType: "User", isEmpty: true, deleteBranchOnMerge: true },
          {
            id: "P_1",
            number: 3,
            url: "u",
            title: "Agent – web",
            statusField: { id: "F", options: statusColumns("es").map((c, i) => ({ id: `s${i}`, ...c })) },
            linkedRepoIds: [],
            itemCount: 0,
          },
        ),
        "acme/web",
        { dryRun: false },
      ),
    );
    english(done.replace(/Agent – web/, ""));
    expect(done).toContain("The repo is empty");
    expect(done).toContain("Link: link to the repo");
    expect(done).toContain("Columns: 6 columns up to date");
  });

  it("refuses public repos", async () => {
    const text = formatInitGithub(await initGithub(gateway({ isPrivate: false }), "acme/web", { dryRun: true }));
    english(text);
    expect(text).toContain("acme/web is public");
  });

  it("explains a missing Status field and a failed Project creation", async () => {
    const noStatus = gateway({}, {
      id: "P", number: 3, url: "u", title: "Agent – web", statusField: undefined, linkedRepoIds: ["R_1"], itemCount: 0,
    } as unknown as ProjectState);
    await expect(initGithub(noStatus, "acme/web", { dryRun: false })).rejects.toThrow(/has no single-select "Status" field/);

    const failing = { ...gateway(), createProject: async () => Promise.reject(new Error("forbidden")) };
    const error = await initGithub(failing, "acme/web", { dryRun: false }).catch((e: Error) => e.message);
    english(String(error));
    expect(error).toContain("Couldn't create the Project in acme: forbidden");
  });

  it("files: modes, actions and notes", async () => {
    const text = formatInitFiles({
      mode: "pr",
      dryRun: true,
      url: undefined,
      files: [
        { path: "MANUAL.md", content: "", action: "keep", note: "x" },
        { path: ".github/workflows/agent-run.yml", content: "", action: "update" },
      ],
    });
    english(text);
    expect(text).toContain("Files: PR from agent-runner/init (dry run)");
    expect(text).toContain("agent-run.yml: update");
    expect(formatInitFiles({ mode: "none", dryRun: false, url: undefined, files: [] })).toBe("Files: nothing to write");

    const root = (names: string[], files: Record<string, string> = {}) => ({ names, read: async (n: string) => files[n] });
    const stack = await detectStack(root(["compose.yml", "Dockerfile", ".prettierrc", "package.json"], { "package.json": "{}" }));
    for (const note of stack.notes) english(note);
    expect(stack.notes.join("\n")).toContain("Found Prettier");

    english(languageConflict("es", "en")!);
  });

  it("answers: questions and errors", async () => {
    const defaults: InitAnswers = { allowlist: ["a"], base: "main", protectedBranches: ["main"], model: "claude-opus-5-5", language: "en" };
    const asked: string[] = [];
    await resolveAnswers(defaults, {}, async (question) => {
      asked.push(question);
      return "";
    });
    expect(asked.map((question) => question.split(":")[0])).toEqual([
      "Allowed users",
      "PR target branch",
      "Protected branches",
      "Default model",
      "sandbox.setup",
      "sandbox.verify",
      "sandbox.image",
      "Repo language (en/es)",
    ]);
    for (const question of asked) english(question);
    await expect(resolveAnswers(defaults, { model: "gpt" })).rejects.toThrow('Unknown model "gpt"');
    await expect(resolveAnswers(defaults, { language: "fr" as never })).rejects.toThrow('Unknown language "fr"');
  });

  it("scopes, secrets and runner", () => {
    expect(() => requireScopes(["repo"], ["repo", "workflow"], "init")).toThrow(
      "The gh token lacks workflow, which init needs.",
    );
    const secrets = secretSteps("acme/web", []);
    english(secrets);
    expect(secrets).toContain("Missing secrets");

    const runner = formatInitRunner({ repo: "acme/web", plan: { kind: "migrate", legacyDir: "/x" }, script: "/s.sh", dryRun: false, secrets: "" });
    english(runner);
    expect(runner).toContain("Runner: move the runner from /x to ~/.agent-runner/acme/web/runner. Review the script");
    expect(formatInitRunner({ repo: "acme/web", plan: { kind: "installed" }, script: undefined, dryRun: false, secrets: "" })).toBe(
      "Runner: already installed in ~/.agent-runner/acme/web/runner.",
    );

    const script = renderRunnerScript({
      repo: "acme/web",
      release: { version: "2.338.0", sha256: { "osx-arm64": "a", "osx-x64": "b" } },
      plan: { kind: "migrate", legacyDir: "/Users/x/actions-runner" },
      plistTemplate: "<plist/>",
    });
    english(script);
    expect(script).toContain("# Generated by `agent-runner init acme/web`. Moves the repo's self-hosted runner");
    expect(script).toContain("Done: runner for $REPO in $RUNNER_DIR.");
  });
});

describe("onboarding en inglés (F1–F4)", () => {
  it("sandboxNote y el enlace de los secrets en inglés", () => {
    const note = sandboxNote({ allowlist: ["a"], base: "main", protectedBranches: ["main"], model: "claude-opus-5-5" })!;
    english(note);
    expect(note).toContain("sandbox.image");
    expect(note).toMatch(/official image/);
    expect(note).toMatch(/empty repo.*only sandbox\.image.*sandbox\.setup/s);
    expect(secretSteps("acme/web", [])).toContain("https://github.com/edcilo/agent-runner#4-secrets");
  });
});
