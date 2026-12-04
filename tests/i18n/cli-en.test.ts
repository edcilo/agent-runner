import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Command } from "commander";
import { createProgram } from "../../src/cli.js";
import { loadMacConfig, parseMacConfigFile } from "../../src/config/config.js";
import { parseRepoConfig } from "../../src/config/repo-config.js";
import { setLang } from "../../src/i18n/index.js";
import { formatSandboxList } from "../../src/orchestrator/sandbox-admin.js";
import { formatStatus, type StatusReport } from "../../src/orchestrator/status.js";
import { createCommandRunner, runChecked } from "../../src/system/command.js";
import { followRunProgress } from "../../src/sandbox/follow-progress.js";
import { formatRunProgress, type RunProgress } from "../../src/sandbox/run-progress.js";
import { requiredVersionProblem } from "../../src/version.js";

const SPANISH = /[áéíóúñ¿¡]|\b(falta|no hay|del|para|está|sin|todavía|ocupado|libre|lugar|vence|días|línea|rama|debe|repositorio)\b/i;
const english = (text: string) => expect(text).not.toMatch(SPANISH);

beforeEach(() => setLang("en"));
afterEach(() => setLang(undefined));

const progress = (over: Partial<RunProgress["progress"]> = {}) => ({ turns: 1, tokens: 1200, lines: [], ...over });

describe("CLI in English", () => {
  it("help of every command", () => {
    const program = createProgram();
    const all = (command: Command): Command[] => [command, ...command.commands.flatMap(all)];
    for (const command of all(program)) english(command.helpInformation());
    expect(program.helpInformation()).toContain("Orchestrator that runs GitHub Issues tasks");
  });

  it("argument errors", async () => {
    const errors: string[] = [];
    const program = createProgram({ printError: (line) => errors.push(line), setExitCode: () => {} });
    for (const command of [program, ...program.commands]) {
      command.exitOverride().configureOutput({ writeErr: (s) => errors.push(s), writeOut: () => {} });
    }
    await program.parseAsync(["node", "agent-runner", "doctor", "nope"]).catch(() => {});
    expect(errors.join("\n")).toContain("must be in owner/name format.");
  });

  it("status", () => {
    const report: StatusReport = {
      issues: { ready: [1], working: [], review: [], failed: [] },
      sandboxes: [],
      slots: [
        { index: 1, busy: true, owner: { repo: "a/b", issue: 4, pid: 1, startedAt: "2026-10-10T16:00:00Z" } },
        { index: 2, busy: false },
        { index: 3, busy: true },
      ],
      recentRuns: [],
      maxUsage: { fiveHour: 0.42, sevenDay: 0.07, resetsAt: "2026-10-10T20:00:00Z", issue: 3, at: "x" },
      tokens: [
        { name: "AGENT_GH_TOKEN", expiresAt: "2027-01-06T00:00:00Z", daysLeft: 88 },
        { name: "AGENT_SANDBOX_GH_TOKEN", expiresAt: null, daysLeft: null },
        { name: "OLD", expiresAt: "2026-01-01T00:00:00Z", daysLeft: -3 },
      ],
      errors: ["slots: boom"],
    };
    const text = formatStatus(report);
    english(text);
    expect(text).toContain("Agent slots (2 of 3 busy)");
    expect(text).toContain("Max: 5 h 42% · 7 days 7% · resets 2026-10-10 20:00Z (run #3)");
    expect(text).toContain("AGENT_GH_TOKEN: expires 2027-01-06 (88 days)");
    expect(text).toContain("OLD: expires 2026-01-01 (expired)");
  });

  it("progress", async () => {
    const now = Date.parse("2026-10-10T18:00:00Z");
    const cases: RunProgress[] = [
      { issue: 7, state: "starting", slotSince: "2026-10-10T17:59:00Z", progress: progress() },
      { issue: 7, state: "running", startedAt: "2026-10-10T17:50:00Z", eventsFile: "/l", progress: progress({ model: "m" }) },
      { issue: 7, state: "interrupted", eventsFile: "/l", progress: progress({ lastEventAt: "2026-10-10T17:55:00Z" }) },
      {
        issue: 7,
        state: "finished",
        eventsFile: "/l",
        progress: progress({ result: { ok: false, subtype: "error_max_turns", numTurns: 1, durationMs: 60_000, costUsd: 1, tokens: 5 } }),
      },
    ];
    for (const run of cases) english(formatRunProgress(run, { repo: "a/b", now }));
    expect(formatRunProgress(cases[1]!, { repo: "a/b", now })).toContain("#7 · a/b · running");
    expect(formatRunProgress(cases[1]!, { repo: "a/b", now })).toContain("(no agent activity yet)");

    const printed: string[] = [];
    await followRunProgress(
      { read: async () => undefined, sleep: async () => {}, print: (l) => printed.push(l), now: () => now },
      cases[0]!,
      { repo: "a/b" },
    );
    english(printed.join("\n"));
    expect(printed).toContain("Following… (Ctrl+C to exit; the task keeps running)");
  });

  it("configuration and version errors", () => {
    expect(() => parseRepoConfig("allowlist: []\nlanguage: fr", " (branch main)")).toThrow(
      "Invalid configuration in .github/agent-runner.yml (branch main)",
    );
    try {
      parseRepoConfig("allowlist: []\nlanguage: fr", "");
    } catch (error) {
      english((error as Error).message);
      expect((error as Error).message).toContain("language: must be en or es");
    }
    expect(() => loadMacConfig({})).toThrow(/GH_TOKEN: is required/);
    expect(() => parseMacConfigFile("NOPE=1")).toThrow("line 1: NOPE is not supported");
    expect(requiredVersionProblem("0.1.0", "9.0.0")).toContain("This workflow requires agent-runner 9.0.0 or later");
  });

  it("sandbox list and command errors", async () => {
    expect(formatSandboxList([])).toBe("The agent has no sandboxes.");
    const table = formatSandboxList([{ sandbox: "agent-x", status: "running", repo: "a/b", createdAt: "2026-10-01T00:00:00Z", ageDays: 3 }]);
    english(table);
    expect(table).toContain("3 days");
    await expect(runChecked(createCommandRunner(), "definitely-not-a-command-xyz", [])).rejects.toThrow("command not found");
  });
});
