import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { parseRepoConfig } from "../../src/config/repo-config.js";
import {
  FLOW_FILES,
  PRETTIER_IGNORE,
  detectStack,
  formatInitFiles,
  initFiles,
  planFiles,
  renderRepoConfig,
  resolveAnswers,
  sandboxNote,
  languageConflict,
  workflowsRepoConflict,
  type InitAnswers,
  type InitFilesGateway,
  type PlanInput,
} from "../../src/init/files.js";
import { DEFAULT_WORKFLOWS_REPO, WORKFLOWS_REF } from "../../src/version.js";

const tree = (files: Record<string, string>) => ({
  names: Object.keys(files),
  read: async (name: string) => files[name],
});

describe("detectStack", () => {
  it("Node con npm: imagen node y npm install (reutiliza lo instalado) sin reescribir el lockfile", async () => {
    const stack = await detectStack(tree({ "package.json": '{"scripts":{"test":"vitest"}}', "package-lock.json": "{}" }));

    expect(stack.image).toBe("node:24-alpine");
    // --no-save: con un lockfile desfasado, npm install lo reescribe y el agente podría incluirlo en sus commits.
    expect(stack.setup).toBe(
      'docker run --rm -v "$PWD":/work -w /work node:24-alpine npm install --no-audit --no-fund --no-save',
    );
    expect(stack.setup).not.toMatch(/npm ci/);
  });

  it("toma la versión de Node de .nvmrc o de engines", async () => {
    expect((await detectStack(tree({ "package.json": "{}", ".nvmrc": "v22.3.0\n" }))).image).toBe("node:22-alpine");
    expect((await detectStack(tree({ "package.json": '{"engines":{"node":">=20"}}' }))).image).toBe("node:20-alpine");
  });

  it("pnpm con lockfile congelado y el store dentro de node_modules (no en el repo)", async () => {
    const stack = await detectStack(tree({ "package.json": "{}", "pnpm-lock.yaml": "" }));

    // Sin --store-dir, pnpm crea .pnpm-store/ en la raíz del volumen montado: dentro del repo y sin ignorar.
    expect(stack.setup).toBe(
      'docker run --rm -v "$PWD":/work -w /work node:24-alpine sh -c "corepack enable && ' +
        'pnpm install --frozen-lockfile --store-dir node_modules/.pnpm-store"',
    );
  });

  it("compose: sin sugerencia automática de verify, pero lo avisa", async () => {
    const stack = await detectStack(tree({ "compose.yml": "services: {}" }));

    expect(stack.verify).toBeUndefined();
    expect(stack.notes.join("\n")).toMatch(/compose\.yml.*sandbox\.verify/);
  });

  describe("Prettier", () => {
    const pkg = '{"devDependencies":{"prettier":"^3"}}';
    const prettierNote = async (files: Record<string, string>) =>
      (await detectStack(tree({ "package.json": "{}", ...files }))).notes.find((note) => /Prettier/.test(note));

    it("con Prettier y sin .prettierignore avisa qué líneas agregar", async () => {
      const note = await prettierNote({ ".prettierrc": "{}" });

      expect(note).toMatch(/\.prettierignore/);
      expect(note).toContain(PRETTIER_IGNORE.map((path) => `  ${path}`).join("\n"));
    });

    it("detecta Prettier por config, por package.json o por la dependencia", async () => {
      expect(await prettierNote({ "prettier.config.js": "" })).toBeDefined();
      expect((await detectStack(tree({ "package.json": pkg }))).notes.join("\n")).toMatch(/Prettier/);
      expect((await detectStack(tree({ "package.json": '{"prettier":"@acme/prettier"}' }))).notes.join("\n")).toMatch(
        /Prettier/,
      );
    });

    it("solo pide las líneas que faltan en .prettierignore", async () => {
      const note = await prettierNote({ ".prettierrc": "{}", ".prettierignore": "dist/\nMANUAL.md\n.github/agent-runner.yml\n" });

      expect(note).toContain(".github/workflows/agent-*.yml");
      expect(note).not.toMatch(/^\s*MANUAL\.md$/m);
    });

    it("sin aviso si .prettierignore ya las tiene o si el repo no usa Prettier", async () => {
      expect(await prettierNote({ ".prettierrc": "{}", ".prettierignore": PRETTIER_IGNORE.join("\n") })).toBeUndefined();
      expect(await prettierNote({})).toBeUndefined();
    });
  });

  it("Go y Rust: solo la imagen", async () => {
    expect(await detectStack(tree({ "go.mod": "module x" }))).toEqual({ image: "golang:1-alpine", notes: [] });
    expect(await detectStack(tree({ "Cargo.toml": "" }))).toEqual({ image: "rust:1", notes: [] });
  });

  it("repo vacío: nada", async () => {
    expect(await detectStack(tree({}))).toEqual({ notes: [] });
  });
});

const answers: InitAnswers = {
  allowlist: ["edcilo"],
  base: "develop",
  protectedBranches: ["main", "develop"],
  model: "claude-opus-5-5",
  setup: 'docker run --rm -v "$PWD":/work -w /work node:24-alpine npm install --no-audit --no-fund',
  image: "node:24-alpine",
};

describe("renderRepoConfig", () => {
  it("escribe el idioma elegido", () => {
    const text = renderRepoConfig({ ...answers, language: "en" }, 7);
    expect(text).toMatch(/^language: en /m);
    expect(parseRepoConfig(text).language).toBe("en");
  });

  it("genera un agent-runner.yml válido con los valores elegidos", () => {
    const text = renderRepoConfig(answers, 7);

    expect(parseRepoConfig(text)).toEqual({
      allowlist: ["edcilo"],
      project: 7,
      pullRequest: { base: "develop" },
      protectedBranches: ["main", "develop"],
      agent: { model: "claude-opus-5-5", timeoutMinutes: 45, protectedPaths: [".github/", ".claude/"] },
      sandbox: { setup: answers.setup, image: "node:24-alpine" },
      workflows: { repo: DEFAULT_WORKFLOWS_REPO },
      language: "es",
    });
  });

  it("con otro repo de workflows lo guarda en workflows.repo; con el de siempre no agrega la clave", () => {
    const custom = renderRepoConfig({ ...answers, workflowsRepo: "acme/agent-runner" }, 7);
    expect(parseRepoConfig(custom).workflows).toEqual({ repo: "acme/agent-runner" });

    const usual = renderRepoConfig({ ...answers, workflowsRepo: DEFAULT_WORKFLOWS_REPO }, 7);
    expect(usual).not.toContain("workflows:");
    expect(renderRepoConfig(answers, 7)).not.toContain("workflows:");
  });

  it("sin entorno deja sandbox vacío", () => {
    const text = renderRepoConfig({ ...answers, setup: undefined, image: undefined }, 7);

    expect(parseRepoConfig(text).sandbox).toEqual({});
  });
});

describe("workflowsRepoConflict", () => {
  it("con un config existente, --workflows distinto es un error que explica dónde cambiarlo", () => {
    expect(workflowsRepoConflict("edcilo/agent-runner", "acme/agent-runner")).toMatch(
      /workflows\.repo.*\.github\/agent-runner\.yml/,
    );
  });

  it("sin --workflows o con el mismo repo no hay conflicto", () => {
    expect(workflowsRepoConflict("acme/agent-runner", undefined)).toBeUndefined();
    expect(workflowsRepoConflict("acme/agent-runner", "Acme/agent-runner")).toBeUndefined();
  });
});

describe("resolveAnswers", () => {
  const defaults: InitAnswers = { allowlist: ["edcilo"], base: "main", protectedBranches: ["main"], model: "claude-opus-5-5", image: "node:24-alpine" };

  it("sin preguntas usa los valores por defecto y los de las opciones", async () => {
    expect(await resolveAnswers(defaults, { base: "develop" })).toEqual({ ...defaults, base: "develop" });
  });

  it("pregunta lo que no vino en las opciones; vacío acepta el valor sugerido y '-' lo quita", async () => {
    const asked: string[] = [];
    const replies: Record<string, string> = { "Rama destino de los PR": "develop", "Ramas protegidas": "main, develop" };
    const ask = async (question: string) => {
      asked.push(question);
      return question.startsWith("sandbox.image") ? "-" : (replies[question] ?? "");
    };

    const result = await resolveAnswers(defaults, { model: "claude-sonnet-5-5" }, ask);

    expect(asked).not.toContain("Modelo por defecto");
    expect(result).toEqual({
      allowlist: ["edcilo"],
      base: "develop",
      protectedBranches: ["main", "develop"],
      model: "claude-sonnet-5-5",
    });
  });

  it("las preguntas del sandbox explican qué es cada valor, con un ejemplo y qué pasa si queda vacío (F1)", async () => {
    const asked: string[] = [];
    await resolveAnswers(defaults, {}, async (question) => {
      asked.push(question);
      return "";
    });
    const setup = asked.find((q) => q.startsWith("sandbox.setup"));
    const verify = asked.find((q) => q.startsWith("sandbox.verify"));
    const image = asked.find((q) => q.startsWith("sandbox.image"));
    expect(setup).toMatch(/dependencias/);
    expect(verify).toMatch(/comprueba/);
    expect(image).toContain("node:24-alpine");
    for (const question of [setup, verify, image]) expect(question).toMatch(/vacío/);
  });

  it("vacío en image = el agente elige una imagen oficial (F5); setup se deja vacío en un repo vacío (F6)", async () => {
    const asked: string[] = [];
    await resolveAnswers(defaults, {}, async (question) => {
      asked.push(question);
      return "";
    });
    expect(asked.find((q) => q.startsWith("sandbox.image"))).toMatch(/vacío = el agente elige una imagen oficial/);
    expect(asked.find((q) => q.startsWith("sandbox.setup"))).toMatch(/repo vacío/);
  });

  it("rechaza un modelo desconocido", async () => {
    await expect(resolveAnswers(defaults, { model: "gpt" })).rejects.toThrow(/modelo/i);
  });

  it("pregunta el idioma del repo con el sugerido y lo valida", async () => {
    const withLang: InitAnswers = { ...defaults, language: "en" };
    const asked: string[] = [];
    const answer = (reply: string) => async (question: string) => {
      asked.push(question);
      return question.startsWith("Idioma") ? reply : "";
    };

    expect((await resolveAnswers(withLang, {}, answer(""))).language).toBe("en");
    expect(asked).toContain("Idioma del repo (en/es)");
    expect((await resolveAnswers(withLang, {}, answer("ES"))).language).toBe("es");
    expect((await resolveAnswers(withLang, { language: "es" })).language).toBe("es");
    await expect(resolveAnswers(withLang, {}, answer("fr"))).rejects.toThrow(/Idioma desconocido "fr"/);
  });
});

const baseInput: PlanInput = {
  repo: "edcilo/web",
  project: { number: 7, url: "https://github.com/users/edcilo/projects/7", title: "Agent – web" },
  answers,
  existing: {},
  hasAgentsMd: false,
};

describe("sandboxNote (F4)", () => {
  const base: InitAnswers = { allowlist: ["edcilo"], base: "main", protectedBranches: ["main"], model: "claude-opus-5-5" };

  it("sin image ni verify avisa que el agente elegirá una imagen oficial y que conviene fijarla (F5)", () => {
    const note = sandboxNote(base)!;
    expect(note).toMatch(/imagen oficial/);
    expect(note).toMatch(/sandbox\.image.*node:24-alpine/s);
    expect(note).not.toMatch(/borrador/);
  });

  it("dice que en un repo vacío va solo image, y setup cuando exista el archivo de dependencias (F6)", () => {
    expect(sandboxNote(base)).toMatch(/repo vacío.*solo sandbox\.image.*sandbox\.setup/s);
  });

  it("con image o con verify no avisa", () => {
    expect(sandboxNote({ ...base, image: "node:24-alpine" })).toBeUndefined();
    expect(sandboxNote({ ...base, verify: "docker compose run --rm test" })).toBeUndefined();
  });
});

describe("planFiles", () => {
  it("en un repo sin el flujo crea config, workflows, Issue Form y MANUAL", () => {
    const files = planFiles(baseInput);

    expect(files.map((f) => [f.path, f.action])).toEqual([
      [".github/agent-runner.yml", "create"],
      ...FLOW_FILES.map((path) => [path, "create"]),
    ]);
    const form = files.find((f) => f.path === ".github/ISSUE_TEMPLATE/agent-task.yml")!;
    expect(form.content).toContain('projects: ["edcilo/7"]');
    const manual = files.find((f) => f.path === "MANUAL.md")!;
    expect(manual.content).toContain("[Agent – web](https://github.com/users/edcilo/projects/7)");
    expect(manual.content).toContain("AGENT_REPO=edcilo/web");
    expect(manual.content).not.toContain("{{");
  });

  it("los workflows llaman a los reutilizables del repo de workflows en el tag mayor", () => {
    const callers = (input: PlanInput) =>
      planFiles(input).filter((f) => f.path.startsWith(".github/workflows/agent-"));

    for (const file of callers(baseInput)) {
      expect(file.content).toMatch(new RegExp(`uses: ${DEFAULT_WORKFLOWS_REPO}/\\.github/workflows/[\\w-]+\\.yml@${WORKFLOWS_REF}\\n`));
      expect(file.content).not.toMatch(/\{\{\w+\}\}/);
    }

    const fork = { ...baseInput, answers: { ...answers, workflowsRepo: "acme/agent-runner" } };
    for (const file of callers(fork)) {
      expect(file.content).toContain(`uses: acme/agent-runner/.github/workflows/`);
      expect(file.content).not.toContain(DEFAULT_WORKFLOWS_REPO);
    }
    const manual = planFiles(fork).find((f) => f.path === "MANUAL.md")!;
    expect(manual.content).toContain("https://github.com/acme/agent-runner");
    expect(manual.content).not.toContain("(privado)");
  });

  it("el placeholder de Rama destino es la base configurada", () => {
    const form = (base: string) =>
      planFiles({ ...baseInput, answers: { ...answers, base } }).find((f) => f.path === ".github/ISSUE_TEMPLATE/agent-task.yml")!
        .content;

    const placeholder = (base: string) =>
      (parse(form(base)) as { body: { id?: string; attributes: { placeholder?: string } }[] }).body.find(
        (field) => field.id === "rama-destino",
      )!.attributes.placeholder;

    expect(placeholder("main")).toBe("main");
    expect(placeholder("release/2.0")).toBe("release/2.0");
  });

  it("conserva un agent-runner.yml existente y no reescribe lo que ya está igual", () => {
    const first = planFiles(baseInput);
    const existing = Object.fromEntries(first.map((f) => [f.path, f.content]));
    existing[".github/agent-runner.yml"] = "allowlist: [otro]\nproject: 1\n";

    const files = planFiles({ ...baseInput, existing });

    expect(files.every((f) => f.action === "keep")).toBe(true);
  });

  it("actualiza un workflow distinto del de la plantilla", () => {
    const files = planFiles({ ...baseInput, existing: { ".github/workflows/agent-run.yml": "viejo" } });

    expect(files.find((f) => f.path === ".github/workflows/agent-run.yml")?.action).toBe("update");
  });

  it("no pisa un MANUAL.md propio del repo", () => {
    const files = planFiles({ ...baseInput, existing: { "MANUAL.md": "# Manual de la app" } });

    expect(files.find((f) => f.path === "MANUAL.md")).toMatchObject({ action: "keep", note: expect.stringMatching(/propio/) });
  });

  it("con AGENTS.md y sin CLAUDE.md agrega un CLAUDE.md que lo importa", () => {
    const files = planFiles({ ...baseInput, hasAgentsMd: true });

    expect(files.at(-1)).toMatchObject({ path: "CLAUDE.md", action: "create" });
    // Con el formato de Prettier: la importación en su propio párrafo.
    expect(files.at(-1)?.content).toMatch(/-->\n\n@AGENTS\.md\n$/);
  });

  it("no toca un CLAUDE.md existente", () => {
    const files = planFiles({ ...baseInput, hasAgentsMd: true, existing: { "CLAUDE.md": "# reglas" } });

    expect(files.find((f) => f.path === "CLAUDE.md")).toBeUndefined();
  });
});

function fakeFilesGateway() {
  const calls: string[] = [];
  const gateway: InitFilesGateway = {
    async commitDirect(files, message) {
      calls.push(`commitDirect ${files.map((f) => f.path).join(",")} ${message}`);
      return "https://github.com/edcilo/web/commit/abc";
    },
    async openPullRequest({ base, branch, files }) {
      calls.push(`openPullRequest ${base} ${branch} ${files.map((f) => f.path).join(",")}`);
      return "https://github.com/edcilo/web/pull/1";
    },
  };
  return { gateway, calls };
}

describe("initFiles", () => {
  it("repo vacío: commit directo con todo", async () => {
    const { gateway, calls } = fakeFilesGateway();

    const result = await initFiles(gateway, baseInput, { empty: true, defaultBranch: undefined, dryRun: false });

    expect(result).toMatchObject({ mode: "direct", url: "https://github.com/edcilo/web/commit/abc" });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain(".github/agent-runner.yml,.github/workflows/agent-run.yml");
  });

  it("el commit directo dice que está en GitHub y que hay que traerlo con git pull (F3)", async () => {
    const { gateway } = fakeFilesGateway();
    const result = await initFiles(gateway, baseInput, { empty: true, defaultBranch: undefined, dryRun: false });
    expect(formatInitFiles(result)).toMatch(/GitHub.*git pull/);
  });

  it("repo con rama por defecto: PR solo con lo que cambia", async () => {
    const { gateway, calls } = fakeFilesGateway();
    const existing = Object.fromEntries(planFiles(baseInput).map((f) => [f.path, f.content]));
    existing[".github/workflows/agent-run.yml"] = "viejo";

    const result = await initFiles(gateway, { ...baseInput, existing }, { empty: false, defaultBranch: "main", dryRun: false });

    expect(result).toMatchObject({ mode: "pr", url: "https://github.com/edcilo/web/pull/1" });
    expect(calls).toEqual(["openPullRequest main agent-runner/init .github/workflows/agent-run.yml"]);
  });

  it("sin cambios no abre nada", async () => {
    const { gateway, calls } = fakeFilesGateway();
    const existing = Object.fromEntries(planFiles(baseInput).map((f) => [f.path, f.content]));

    const result = await initFiles(gateway, { ...baseInput, existing }, { empty: false, defaultBranch: "main", dryRun: false });

    expect(result.mode).toBe("none");
    expect(calls).toEqual([]);
  });

  it("con --dry-run solo describe", async () => {
    const { gateway, calls } = fakeFilesGateway();

    const result = await initFiles(gateway, baseInput, { empty: false, defaultBranch: "main", dryRun: true });

    expect(result).toMatchObject({ mode: "pr", url: undefined });
    expect(calls).toEqual([]);
    expect(formatInitFiles(result)).toMatch(/PR/);
    expect(formatInitFiles(result)).toContain("  | project: 7");
  });
});

describe("languageConflict", () => {
  it("explica que language se cambia en el config", () => {
    expect(languageConflict("es", undefined)).toBeUndefined();
    expect(languageConflict("es", "es")).toBeUndefined();
    expect(languageConflict("es", "en")).toMatch(/--language en no coincide con language \(es\)/);
  });
});
