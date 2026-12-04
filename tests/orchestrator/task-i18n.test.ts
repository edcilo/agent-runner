import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { parseIssueBody, type Task } from "../../src/github/task.js";
import { setLang } from "../../src/i18n/index.js";
import { planFiles } from "../../src/init/files.js";
import { detectTaskChanges, describeChanges } from "../../src/orchestrator/changes.js";
import { renderShow } from "../../src/orchestrator/show.js";
import { renderTaskFile } from "../../src/orchestrator/task-file.js";
import { buildSystemPrompt, buildTaskPrompt, type PromptContext } from "../../src/sandbox/prompts.js";

const SPANISH = /[áéíóúñ¿¡]|\b(tarea|rama|revisión|comentarios|línea|español|verifica|resuelto|pendiente|ninguna)\b/i;
const english = (text: string) => expect(text).not.toMatch(SPANISH);

beforeEach(() => setLang("en"));
afterEach(() => setLang(undefined));

const EN_BODY = [
  "### Goal", "", "Add /health", "",
  "### Context", "", "The load balancer needs it", "",
  "### Acceptance criteria", "", "- [ ] responds 200", "",
  "### How to verify", "", "npm test", "",
  "### Target branch", "", "`develop`",
].join("\n");

const task = (over: Partial<Task> = {}): Task => ({
  number: 7,
  title: "Health",
  url: "https://github.com/a/b/issues/7",
  state: "open",
  author: "edcilo",
  labels: [],
  body: EN_BODY,
  ...parseResult(EN_BODY),
  comments: [{ author: "edcilo", body: "also log it", createdAt: "2026-12-01T00:00:00Z" }],
  ...over,
});
function parseResult(body: string) {
  const { sections, missing } = parseIssueBody(body);
  return { sections, missingSections: missing };
}

const ctx: PromptContext = {
  owner: "a",
  repo: "b",
  issueNumber: 7,
  base: "main",
  protectedBranches: ["main"],
  protectedPaths: [".github/"],
  sandbox: { setup: "npm ci", verify: "docker compose run --rm test" },
  workspace: "/w",
  taskFile: "/w/TASK.md",
};

describe("the task in English", () => {
  it("parses English headings", () => {
    const { sections, missing } = parseIssueBody(EN_BODY);
    expect(sections).toMatchObject({ objective: "Add /health", verification: "npm test", targetBranch: "develop" });
    expect(missing).toEqual([]);
  });

  it("parses Spanish headings too, and reports what's missing in the repo language", () => {
    const { sections, missing } = parseIssueBody("### Objetivo\n\nAgregar /health\n\n### Contexto\n\nX");
    expect(sections).toMatchObject({ objective: "Agregar /health", context: "X" });
    expect(missing).toEqual(["Acceptance criteria", "How to verify"]);
  });

  it("TASK.md, with rerun and PR review", () => {
    const text = renderTaskFile(task(), ["edcilo"], {
      branchUrl: "b",
      prUrl: "p",
      review: {
        reviews: [{ author: "edcilo", body: "ok", createdAt: "x" }],
        threads: [
          { path: "a.ts", line: 3, resolved: true, outdated: true, comments: [{ author: "edcilo", body: "fix", createdAt: "x" }] },
          { path: "b.ts", line: 9, startLine: 4, resolved: false, outdated: false, comments: [{ author: "edcilo", body: "y", createdAt: "x" }] },
          { path: "c.ts", resolved: false, outdated: false, comments: [{ author: "edcilo", body: "z", createdAt: "x" }] },
        ],
        comments: [{ author: "edcilo", body: "c", createdAt: "x" }],
        addressed: [],
        truncated: true,
      },
    });
    english(text);
    expect(text).toContain("# Task #7: Health");
    expect(text).toContain("## Goal\n\nAdd /health");
    expect(text).toContain("## How to verify");
    expect(text).toContain("#### `a.ts`, line 3 · resolved · outdated");
    expect(text).toContain("#### `b.ts`, lines 4–9 · pending");
  });

  it("show", () => {
    const text = renderShow(task({ missingSections: [] }), ["edcilo"]);
    english(text.replace(/--- TASK.md ---[\s\S]*/, ""));
    expect(text).toContain("Missing sections: none");
  });

  it("the agent rules ask for the PR in English", () => {
    const rules = buildSystemPrompt(ctx);
    english(rules);
    expect(rules).toContain('run the steps in the task\'s "How to verify"');
    expect(rules).toContain("Title in English; body in English");
    english(buildTaskPrompt(ctx));
  });

  it("changes name the sections in English", () => {
    const after = task({ title: "Health v2", sections: { ...task().sections, context: "new" } });
    expect(describeChanges(detectTaskChanges(task(), after, ["edcilo"])!)).toBe("title · Context");
  });

  it("init writes the English Issue Form, whose labels are the headings the parser knows", () => {
    const files = planFiles({
      repo: "a/b",
      project: { number: 3, url: "u", title: "t" },
      answers: { allowlist: ["a"], base: "main", protectedBranches: ["main"], model: "claude-opus-5-5", language: "en" },
      existing: {},
      hasAgentsMd: false,
    });
    const form = files.find((file) => file.path === ".github/ISSUE_TEMPLATE/agent-task.yml")!.content;
    english(form);
    const labels = (parse(form) as { body: { attributes: { label?: string } }[] }).body
      .map((item) => item.attributes.label)
      .filter((label): label is string => label !== undefined);
    const body = labels.map((label) => `### ${label}\n\nx`).join("\n\n");
    expect(Object.keys(parseIssueBody(body).sections)).toHaveLength(labels.length);
  });

  it("the Spanish Issue Form is unchanged", () => {
    const files = planFiles({
      repo: "a/b",
      project: { number: 3, url: "u", title: "t" },
      answers: { allowlist: ["a"], base: "main", protectedBranches: ["main"], model: "claude-opus-5-5", language: "es" },
      existing: {},
      hasAgentsMd: false,
    });
    const form = files.find((file) => file.path === ".github/ISSUE_TEMPLATE/agent-task.yml")!.content;
    expect(form).toBe(
      readFileSync(new URL("../../templates/agent-task.yml", import.meta.url), "utf8")
        .replace("{{owner}}/{{project}}", "a/3")
        .replace("{{baseYaml}}", '"main"'),
    );
  });
});
