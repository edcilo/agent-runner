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
    expect(files.sort()).toEqual(["close.yml", "diagnose.yml", "maintenance.yml", "merged.yml", "review.yml", "run.yml"]);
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

// Las plantillas que copia `init` llaman a los reutilizables: inputs y secrets deben coincidir.
describe("plantillas de callers (templates/workflows)", () => {
  const templates = new URL("../templates/workflows/", import.meta.url);
  const callers = readdirSync(templates).filter((name) => name.endsWith(".yml"));

  interface Caller {
    jobs: Record<string, { uses?: string; with?: Record<string, unknown>; secrets?: Record<string, unknown> }>;
  }
  interface Reusable {
    on: { workflow_call: { inputs?: Record<string, { required?: boolean }>; secrets?: Record<string, { required?: boolean }> } };
  }

  it("hay una por cada reutilizable", () => {
    expect(callers.map((name) => name.replace(/^agent-/, "")).sort()).toEqual(files.sort());
  });

  it.each(callers)("%s llama a su reutilizable del repo y tag configurados, con los inputs y secrets que declara", (name) => {
    // Las plantillas no son YAML válido hasta reemplazar sus variables (`{{…}}`).
    const text = readFileSync(new URL(name, templates), "utf8")
      .replaceAll("{{workflowsRepo}}", "WORKFLOWS_REPO")
      .replaceAll("{{workflowsRef}}", "WORKFLOWS_REF");
    const caller = parse(text) as Caller;
    for (const job of Object.values(caller.jobs)) {
      const match = /^WORKFLOWS_REPO\/\.github\/workflows\/([\w-]+\.yml)@WORKFLOWS_REF$/.exec(job.uses ?? "");
      expect(match, job.uses).not.toBeNull();
      const call = (load(match![1]!) as unknown as Reusable).on.workflow_call ?? {};
      for (const kind of ["inputs", "secrets"] as const) {
        const declared = call[kind] ?? {};
        const passed = Object.keys((kind === "inputs" ? job.with : job.secrets) ?? {});
        expect(passed.filter((key) => !(key in declared))).toEqual([]);
        const required = Object.entries(declared).filter(([, spec]) => spec.required).map(([key]) => key);
        expect(required.filter((key) => !passed.includes(key))).toEqual([]);
      }
    }
  });
});

// agent-review.yml corre en la Mac con un evento de PR: solo con la etiqueta y ramas del agente del mismo repo.
describe("plantilla agent-review.yml", () => {
  const text = readFileSync(new URL("../templates/workflows/agent-review.yml", import.meta.url), "utf8").replace(/\{\{\w+\}\}/g, "X");
  const caller = parse(text) as {
    on: Record<string, { types?: string[] }>;
    permissions: unknown;
    jobs: Record<string, { if?: string }>;
  };

  it("se dispara solo al etiquetar un PR (nunca pull_request_target) y sin GITHUB_TOKEN", () => {
    expect(caller.on).toEqual({ pull_request: { types: ["labeled"] } });
    expect(caller.permissions).toEqual({});
  });

  it("filtra la etiqueta agent:ready y las ramas agent/issue-* del mismo repo", () => {
    const condition = caller.jobs.review?.if ?? "";
    expect(condition).toContain("github.event.label.name == 'agent:ready'");
    expect(condition).toContain("startsWith(github.event.pull_request.head.ref, 'agent/issue-')");
    expect(condition).toContain("github.event.pull_request.head.repo.full_name == github.repository");
  });
});

// Cualquier persona puede usar el paquete: la cuenta del repo de workflows solo está en su valor por defecto.
describe("sin la cuenta del autor fija", () => {
  const sources = (dir: string): string[] =>
    readdirSync(new URL(dir, import.meta.url), { recursive: true, encoding: "utf8" })
      .filter((name) => /\.(ts|ya?ml|md|sh|template)$/.test(name))
      .map((name) => `${dir}${name}`);

  it.each([...sources("../src/"), ...sources("../templates/")])("%s no menciona edcilo", (path) => {
    if (path === "../src/version.ts") return;
    expect(readFileSync(new URL(path, import.meta.url), "utf8")).not.toMatch(/edcilo/i);
  });
});
