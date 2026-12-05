import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { combineConfig, loadMacConfig } from "../../src/config/config.js";
import { parseRepoConfig } from "../../src/config/repo-config.js";
import { commentTemplates } from "../../src/github/comments.js";
import { dockerLoginIssue, dockerLoginResolvedComment } from "../../src/github/docker-login.js";
import { hasInvalidTokens, tokenRotationIssue, tokensResolvedComment } from "../../src/github/token-expiry.js";
import { setLang } from "../../src/i18n/index.js";
import { describeChanges } from "../../src/orchestrator/changes.js";
import { findOpenIssueByTitles } from "../../src/orchestrator/maintain.js";
import { classifyClaudeFailure, dockerLoginFailure, failureHints } from "../../src/sandbox/failures.js";
import { extractProgress, formatUsage, type AgentUsage, type ClaudeOutput } from "../../src/sandbox/claude-output.js";
import { recreateReason } from "../../src/sandbox/lifecycle.js";

const SPANISH = /[áéíóúñ¿¡]|\b(tarea|tarjeta|falló|motivo|vuelve|pasa a|rama|resumen|sin|reintento|revisión|está|del|para|consumo|turnos?)\b/i;
const english = (text: string) => expect(text).not.toMatch(SPANISH);

beforeEach(() => setLang("en"));
afterEach(() => setLang(undefined));

const run = { url: "https://github.com/a/b/actions/runs/1", runner: "mac-agent" };
const usage: AgentUsage = {
  models: ["claude-opus-5-5"],
  numTurns: 3,
  durationMs: 65_000,
  costUsd: 1.5,
  inputTokens: 1000,
  outputTokens: 200,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
};

describe("repo-facing texts in English", () => {
  it("the repo language reaches the config", () => {
    const mac = loadMacConfig({ GH_TOKEN: "t", AGENT_REPO: "a/b" });
    expect(combineConfig(mac, parseRepoConfig("allowlist: [a]\nproject: 1\nlanguage: en", "")).language).toBe("en");
    expect(combineConfig(mac, parseRepoConfig("allowlist: [a]\nproject: 1", "")).language).toBe("es");
  });

  it("every orchestrator comment", () => {
    const t = commentTemplates;
    const bodies = [
      t.taken(run),
      t.taken({}),
      t.succeeded(run, { prUrl: "u", draft: true, summary: "done", usage }),
      t.succeeded(run, {}),
      t.failed(run, { reason: "r", hint: "h", prUrl: "p", branchUrl: "b", progress: "x", log: "y".repeat(5000), usage }),
      t.usageLimitRetry(run, 1, 3),
      t.usageLimitExhausted(run, 3),
      t.busyRetry(run, 1, 3),
      t.busyExhausted(run, 3),
      t.dockerLoginRetry(run, 1, 3),
      t.dockerLoginExhausted(run, 3),
      t.requeued(run, "title"),
      t.expiredRequeued(run, 24),
      t.changesPending(run, "title"),
      t.invalidTask(run, ["Goal"]),
      t.waitingForSlot(run, 2, 30),
      t.reviewAccepted(run, 4, "ready"),
      t.reviewAccepted(run, 4, "changed"),
      t.reviewRequested(run, "u", "ready"),
      t.reviewRequested(run, "u", "changed"),
      t.reviewAddressed(run, { issueNumber: 4, draft: true, summary: "s", reviewedAt: "2026" }),
      t.reviewFailed(run, 4, "r"),
      t.reviewUpToDate(run, 4, "2026"),
      t.reviewIssueClosed(run, 4),
      t.merged(run, { base: "main", prUrl: "u" }),
      t.invalidBranch(run, "x", "not-found"),
      t.invalidBranch(run, "x", "invalid-name"),
      t.publicRepo(run),
    ];
    for (const body of bodies) english(body);
    expect(t.failed(run, { reason: "r" })).toContain("❌ **The run failed.** The card moves to *Blocked*.");
    expect(t.taken({})).toContain("agent-runner · local run");
    expect(t.taken(run)).toContain("on `mac-agent`");
  });

  it("failures: reasons and hints", () => {
    for (const hint of Object.values(failureHints())) english(hint);
    const output = (over: Partial<ClaudeOutput>): ClaudeOutput => ({
      ok: false,
      subtype: "error_during_execution",
      result: "",
      errors: [],
      usage,
      ...over,
    });
    const failures = [
      classifyClaudeFailure(output({ result: "You've hit your session limit · resets 5pm" })),
      classifyClaudeFailure(output({ apiErrorStatus: 429 })),
      classifyClaudeFailure(output({ subtype: "error_max_turns" })),
      classifyClaudeFailure(output({ terminalReason: "prompt_too_long" })),
      classifyClaudeFailure(output({ terminalReason: "api_error", apiErrorStatus: 500 })),
      classifyClaudeFailure(output({})),
      dockerLoginFailure("not signed in to docker"),
    ];
    for (const failure of failures) {
      english(failure.reason);
      english(failure.hint);
    }
    expect(failures[2]!.reason).toBe("The agent reached the turn limit (3 turns).");
  });

  it("maintenance issues", () => {
    const tokens = tokenRotationIssue([{ name: "AGENT_GH_TOKEN", expiresAt: Date.parse("2026-01-01"), daysLeft: -1 }], { owner: "a", repo: "b" }, ["AGENT_SANDBOX_GH_TOKEN"]);
    english(tokens.title + tokens.body);
    expect(tokens.title).toBe("Rotate the agent tokens");
    expect(hasInvalidTokens(tokens.body)).toBe(true);
    english(tokensResolvedComment());

    const docker = dockerLoginIssue("not signed in");
    english(docker.title + docker.body);
    english(dockerLoginResolvedComment());
  });

  it("maintenance finds its issues by title in either language", async () => {
    const find = vi.fn(async (title: string) => (title === "Rotar tokens del agente" ? { number: 19, body: "" } : undefined));
    await expect(findOpenIssueByTitles({ findOpenIssue: find }, ["Rotate the agent tokens", "Rotar tokens del agente"])).resolves.toEqual({ number: 19, body: "" });
    // El issue en español de antes sigue contando como inválido.
    expect(hasInvalidTokens("| `AGENT_GH_TOKEN` | — | inválido |")).toBe(true);
  });

  it("usage, progress, changes and sandbox reasons", () => {
    english(formatUsage(usage));
    expect(formatUsage(usage)).toContain("≈ $1.50 USD at list price");
    const stdout = [
      { type: "assistant", message: { content: [{ type: "text", text: "Working on it" }] } },
      { type: "assistant", message: { content: [{ type: "tool_use", name: "Edit", input: { file_path: "/w/a.ts" } }] } },
    ].map((e) => JSON.stringify(e)).join("\n");
    expect(extractProgress(stdout, "/w")).toBe("Working on it\n\nLast action: Edit `a.ts`");
    expect(describeChanges({ title: true, sections: [], comments: 2 })).toBe("title · 2 new or edited comments");
    const now = Date.parse("2026-10-10T00:00:00Z");
    expect(recreateReason(undefined, { now, maxAgeDays: 7 })).toBe("has no metadata");
    expect(recreateReason({ createdAt: "2026-10-01T00:00:00Z" }, { now, maxAgeDays: 7 })).toBe("is 9 days old (max 7)");
    english(recreateReason({ createdAt: "2026-10-09T00:00:00Z", template: "x" }, { now, maxAgeDays: 7 })!);
  });
});

describe("readRepoLanguage", () => {
  const files = (text: string | undefined) => ({ defaultBranch: async () => "main", read: async () => text });

  it("reads the language of the repo config", async () => {
    const { readRepoLanguage } = await import("../../src/config/repo-config.js");
    await expect(readRepoLanguage(files("allowlist: [a]\nproject: 1\nlanguage: en"))).resolves.toBe("en");
    await expect(readRepoLanguage(files("allowlist: [a]\nproject: 1"))).resolves.toBe("es");
  });

  it("without a valid config the command keeps the environment language", async () => {
    const { readRepoLanguage } = await import("../../src/config/repo-config.js");
    await expect(readRepoLanguage(files(undefined))).resolves.toBeUndefined();
    await expect(readRepoLanguage(files(": nope"))).resolves.toBeUndefined();
  });
});

describe("pista de draft_pr (F4)", () => {
  it("sugiere sandbox.image o sandbox.verify cuando al agente le faltó el lenguaje", () => {
    setLang("es");
    expect(failureHints().draft_pr).toMatch(/sandbox\.image.*sandbox\.verify/s);
    setLang("en");
    expect(failureHints().draft_pr).toMatch(/sandbox\.image.*sandbox\.verify/s);
  });
});
