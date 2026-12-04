import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { VERSION, compareVersions } from "../src/version.js";

// Los workflows reutilizables (`@v0`) y el CLI de la Mac se actualizan por separado: cada llamada
// a agent-runner pasa la versión mínima que necesita, y esa versión debe existir.
const dir = new URL("../.github/workflows/", import.meta.url);
/** Workflows del propio paquete (CI y release): no los llaman los repos. */
const PACKAGE_WORKFLOWS = ["ci.yml", "release.yml"];
const files = readdirSync(dir).filter((name) => name.endsWith(".yml") && !PACKAGE_WORKFLOWS.includes(name));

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

// CI del paquete (D8): en runners hospedados, nunca self-hosted, porque el repo es público.
describe("CI del paquete (.github/workflows/ci.yml)", () => {
  interface CiWorkflow {
    on: { push?: { branches?: string[] }; pull_request?: unknown };
    permissions: Record<string, string>;
    concurrency?: { group: string; "cancel-in-progress": unknown };
    jobs: Record<string, { "runs-on": string; "timeout-minutes"?: number; steps: { uses?: string; run?: string; with?: Record<string, unknown> }[] }>;
  }
  const ci = parse(readFileSync(new URL("ci.yml", dir), "utf8")) as CiWorkflow;
  const steps = Object.values(ci.jobs).flatMap((job) => job.steps);
  const runs = steps.flatMap((step) => (step.run ? [step.run] : []));

  it("corre en cada PR y en cada push a main, solo con permiso de lectura", () => {
    expect(ci.on.push?.branches).toEqual(["main"]);
    expect(ci.on).toHaveProperty("pull_request");
    expect(ci.permissions).toEqual({ contents: "read" });
  });

  it("usa runners hospedados de GitHub, con límite de tiempo", () => {
    for (const job of Object.values(ci.jobs)) {
      expect(job["runs-on"]).toBe("ubuntu-latest");
      expect(job["timeout-minutes"]).toBeGreaterThan(0);
    }
  });

  it("fija las actions por SHA completo", () => {
    const uses = steps.flatMap((step) => (step.uses ? [step.uses] : []));
    expect(uses.length).toBeGreaterThan(0);
    for (const action of uses) expect(action).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
  });

  it("instala con el lockfile, revisa tipos, prueba y empaqueta", () => {
    expect(runs).toEqual(["npm ci", "npm run typecheck", "npm test", "npm pack --dry-run"]);
  });

  it("usa la versión mínima de Node que pide el paquete", () => {
    const setup = steps.find((step) => step.uses?.startsWith("actions/setup-node@"));
    const engines = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { engines: { node: string } }).engines.node;
    expect(`>=${setup?.with?.["node-version"]}`).toBe(engines);
  });
});

// Release (D8): el tag vX.Y.Z publica en npm con trusted publishing (OIDC) y provenance, tras una
// aprobación manual (environment `npm`), y luego mueve el tag mayor.
describe("release del paquete (.github/workflows/release.yml)", () => {
  interface Step {
    uses?: string;
    run?: string;
    with?: Record<string, unknown>;
    env?: Record<string, string>;
  }
  interface Job {
    needs?: string | string[];
    "runs-on": string;
    "timeout-minutes"?: number;
    environment?: string;
    permissions?: Record<string, string>;
    steps: Step[];
  }
  const release = parse(readFileSync(new URL("release.yml", dir), "utf8")) as {
    on: { push?: { tags?: string[]; branches?: unknown } };
    permissions: unknown;
    concurrency?: { group: string; "cancel-in-progress": boolean };
    jobs: Record<string, Job>;
  };
  const { verify, publish, "major-tag": majorTag } = release.jobs;
  const runs = (job: Job | undefined) => (job?.steps ?? []).flatMap((step) => (step.run ? [step.run] : []));

  it("solo se dispara con un tag X.Y.Z y nunca cancela una publicación en curso", () => {
    expect(release.on).toEqual({ push: { tags: ["v[0-9]+.[0-9]+.[0-9]+"] } });
    expect(release.permissions).toEqual({});
    expect(release.concurrency).toEqual({ group: "release", "cancel-in-progress": false });
  });

  it("verifica, publica y mueve el tag mayor, en ese orden y en runners hospedados", () => {
    expect(Object.keys(release.jobs)).toEqual(["verify", "publish", "major-tag"]);
    expect(publish?.needs).toBe("verify");
    expect(majorTag?.needs).toBe("publish");
    for (const job of Object.values(release.jobs)) {
      expect(job["runs-on"]).toBe("ubuntu-latest");
      expect(job["timeout-minutes"]).toBeGreaterThan(0);
      for (const step of job.steps) if (step.uses) expect(step.uses).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
    }
  });

  it("verify: el tag coincide con package.json y está en main; typecheck y tests", () => {
    expect(verify?.permissions).toEqual({ contents: "read" });
    const script = runs(verify).join("\n");
    expect(script).toContain('[ "$TAG" = "v$version" ]');
    expect(script).toContain('git merge-base --is-ancestor "$GITHUB_SHA" origin/main');
    expect(runs(verify)).toEqual(expect.arrayContaining(["npm ci", "npm run typecheck", "npm test"]));
  });

  it("publish: environment con aprobación, solo id-token para OIDC, sin token de npm ni caché", () => {
    expect(publish?.environment).toBe("npm");
    expect(publish?.permissions).toEqual({ contents: "read", "id-token": "write" });
    expect(runs(publish)).toEqual(["npm ci", "npm publish --provenance"]);
    const text = readFileSync(new URL("release.yml", dir), "utf8");
    expect(text).not.toMatch(/NPM_TOKEN|NODE_AUTH_TOKEN|secrets\./);
    const setup = publish?.steps.find((step) => step.uses?.startsWith("actions/setup-node@"));
    expect(setup?.with?.["registry-url"]).toBe("https://registry.npmjs.org");
    expect(setup?.with).not.toHaveProperty("cache");
  });

  it("major-tag: mueve vN solo si es la versión más nueva de esa serie", () => {
    expect(majorTag?.permissions).toEqual({ contents: "write" });
    const script = runs(majorTag).join("\n");
    expect(script).toContain('major="${TAG%%.*}"');
    expect(script).toContain('git tag -l "$major.*" --sort=-v:refname');
    expect(script).toContain('git push -f origin "refs/tags/$major"');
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
