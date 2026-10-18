import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { VERSION, compareVersions } from "../src/version.js";

// Los workflows reutilizables (`@v0`) y el CLI de la Mac se actualizan por separado: cada llamada
// a agent-runner pasa la versión mínima que necesita, y esa versión debe existir.
const dir = new URL("../.github/workflows/", import.meta.url);
const files = readdirSync(dir).filter((name) => name.endsWith(".yml"));

interface Workflow {
  on: Record<string, unknown>;
  permissions: unknown;
  jobs: Record<string, { env?: Record<string, string>; steps: { run?: string }[] }>;
}

const load = (name: string) => parse(readFileSync(new URL(name, dir), "utf8")) as Workflow;

/** Comandos de los `run:` que invocan agent-runner (sin contar `agent-runner --version`). */
function invocations(job: Workflow["jobs"][string]): string[] {
  return job.steps
    .flatMap((step) => (step.run ?? "").split("\n"))
    .filter((line) => /^\s*(exec\s+)?agent-runner\s/.test(line) && !/agent-runner --version\s*$/.test(line));
}

describe("workflows reutilizables", () => {
  it("existen los de cada repo", () => {
    expect(files.sort()).toEqual(["close.yml", "diagnose.yml", "maintenance.yml", "merged.yml", "run.yml"]);
  });

  it.each(files)("%s solo se llama desde otro workflow y no usa el GITHUB_TOKEN", (name) => {
    const workflow = load(name);
    expect(Object.keys(workflow.on)).toEqual(["workflow_call"]);
    expect(workflow.permissions).toEqual({});
  });

  it.each(files)("%s pasa --requires con una versión publicada en cada llamada", (name) => {
    for (const job of Object.values(load(name).jobs)) {
      const calls = invocations(job);
      if (calls.length === 0) continue;
      const required = job.env?.AGENT_RUNNER_REQUIRES ?? "";
      expect(required).toMatch(/^\d+\.\d+\.\d+$/);
      expect(compareVersions(required, VERSION)).toBeLessThanOrEqual(0);
      for (const line of calls) expect(line).toContain('agent-runner --requires "$AGENT_RUNNER_REQUIRES" ');
    }
  });
});
