import { describe, expect, it } from "vitest";
import {
  agentLabelSpecs,
  initGithub,
  statusColumns,
  type InitGithubGateway,
  type LabelSpec,
} from "../../src/init/github.js";
import { initFiles, planFiles, renderRepoConfig, type InitAnswers, type PlanInput } from "../../src/init/files.js";

/** Palabras que delatan un texto en español. */
const SPANISH = /\b(tarea|cuando|rama|etiqueta|repositorio|solo|ejecución|agente|está|también|para)\b/i;

const answers = (language: "es" | "en"): InitAnswers => ({
  allowlist: ["a"],
  base: "main",
  protectedBranches: ["main"],
  model: "claude-opus-5-5",
  language,
  verify: "npm test",
});

const input = (language: "es" | "en", existing: Record<string, string> = {}): PlanInput => ({
  repo: "a/b",
  project: { number: 3, url: "https://github.com/users/a/projects/3", title: "Agent – b" },
  answers: answers(language),
  existing,
  hasAgentsMd: true,
});

describe("init escribe en el idioma del repo", () => {
  it("repo en inglés: config, workflows, Issue Form, MANUAL y CLAUDE.md sin español", () => {
    const files = planFiles(input("en"));
    expect(files.map((f) => f.path)).toContain("MANUAL.md");
    expect(files.map((f) => f.path)).toContain("CLAUDE.md");
    for (const file of files) {
      const lines = file.content.split("\n").filter((line) => SPANISH.test(line));
      expect(lines, file.path).toEqual([]);
    }
    const manual = files.find((f) => f.path === "MANUAL.md")!.content;
    expect(manual).toContain("# Manual: how to create a task for the agent");
    expect(manual).toContain("[`a/b`](https://github.com/a/b)");
    expect(manual).not.toContain("{{");
  });

  it("los enlaces internos del MANUAL en inglés apuntan a títulos que existen", () => {
    const manual = planFiles(input("en")).find((f) => f.path === "MANUAL.md")!.content;
    const anchors = new Set(
      manual
        .split("\n")
        .filter((line) => /^#{2,3} /.test(line))
        .map((line) =>
          line
            .replace(/^#+ /, "")
            .toLowerCase()
            .replace(/[^\w\s-]/g, "")
            .replace(/\s/g, "-"),
        ),
    );
    const links = [...manual.matchAll(/\]\(#([^)]+)\)/g)].map((match) => match[1]);
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(anchors, link).toContain(link);
  });

  it("config en inglés: mismos valores, comentarios en inglés", () => {
    const en = renderRepoConfig(answers("en"), 3);
    const es = renderRepoConfig(answers("es"), 3);
    expect(en).toContain("# agent-runner configuration for this repository");
    expect(en).toContain("language: en # language of what the repo sees");
    expect(es).toContain("# Configuración de agent-runner para este repositorio");
    const values = (text: string) => text.split("\n").map((line) => line.replace(/\s*#.*$/, "")).filter(Boolean);
    expect(values(en)).toEqual(values(es).map((line) => line.replace("language: es", "language: en")));
  });

  it("un MANUAL generado en el otro idioma se reemplaza; uno propio del repo, no", () => {
    const spanishManual = planFiles(input("es")).find((f) => f.path === "MANUAL.md")!.content;
    const english = planFiles(input("en", { "MANUAL.md": spanishManual })).find((f) => f.path === "MANUAL.md")!;
    expect(english.action).toBe("update");

    const englishManual = planFiles(input("en")).find((f) => f.path === "MANUAL.md")!.content;
    const spanish = planFiles(input("es", { "MANUAL.md": englishManual })).find((f) => f.path === "MANUAL.md")!;
    expect(spanish.action).toBe("update");

    const own = planFiles(input("en", { "MANUAL.md": "# Our manual\n" })).find((f) => f.path === "MANUAL.md");
    expect(own?.action ?? "keep").toBe("keep");
  });

  it("el PR de init se describe en el idioma del repo", async () => {
    const bodies: string[] = [];
    const gateway = {
      commitDirect: async () => "c",
      async openPullRequest({ body }: { body: string }) {
        bodies.push(body);
        return "p";
      },
    };
    await initFiles(gateway, input("en"), { empty: false, defaultBranch: "main", dryRun: false });
    await initFiles(gateway, input("es"), { empty: false, defaultBranch: "main", dryRun: false });
    expect(bodies[0]).toContain("Sets up the `agent-runner` workflow");
    expect(bodies[0]).toContain("(new)");
    expect(bodies[0]).not.toMatch(SPANISH);
    expect(bodies[1]).toContain("Configura el flujo de `agent-runner`");
  });
});

describe("etiquetas y columnas en el idioma del repo", () => {
  it("mismos nombres y colores; descripciones en inglés", () => {
    const strip = (specs: { name: string; color: string }[]) => specs.map(({ name, color }) => ({ name, color }));
    expect(strip(agentLabelSpecs("en"))).toEqual(strip(agentLabelSpecs("es")));
    expect(strip(statusColumns("en"))).toEqual(strip(statusColumns("es")));
    for (const { description } of [...agentLabelSpecs("en"), ...statusColumns("en")]) {
      expect(description).not.toMatch(SPANISH);
    }
    expect(agentLabelSpecs("en").find((l) => l.name === "model:sonnet")!.description).toBe(
      "The agent uses Claude Sonnet 5.5 (claude-sonnet-5-5)",
    );
  });

  it("un repo que pasa a inglés actualiza las descripciones de sus etiquetas", async () => {
    const calls: string[] = [];
    let labels: LabelSpec[] = agentLabelSpecs("es");
    const gateway: InitGithubGateway = {
      repo: async () => ({
        id: "R",
        ownerId: "U",
        ownerLogin: "a",
        ownerType: "User",
        isPrivate: true,
        isEmpty: false,
        defaultBranch: "main",
        deleteBranchOnMerge: true,
        squashMergeAllowed: true,
      }),
      labels: async () => labels,
      async createLabel(label) {
        calls.push(`create ${label.name}`);
      },
      async updateLabel(label) {
        calls.push(`update ${label.name}`);
        labels = labels.map((l) => (l.name === label.name ? label : l));
      },
      configuredProject: async () => undefined,
      findProject: async () => ({
        id: "P",
        number: 3,
        url: "u",
        title: "Agent – b",
        statusField: { id: "F", options: statusColumns("en").map((c, i) => ({ id: `s${i}`, ...c })) },
        linkedRepoIds: ["R"],
        itemCount: 1,
      }),
      createProject: async () => {
        throw new Error("no");
      },
      linkProject: async () => {},
      setStatusOptions: async () => {
        calls.push("columns");
      },
      updateRepoSettings: async () => {},
    };

    await initGithub(gateway, "a/b", { dryRun: false, language: "en" });
    expect(calls.filter((c) => c.startsWith("update"))).toHaveLength(agentLabelSpecs("en").length);
    expect(calls.filter((c) => c.startsWith("create"))).toEqual([]);

    calls.length = 0;
    await initGithub(gateway, "a/b", { dryRun: false, language: "en" });
    expect(calls).toEqual([]);
  });
});
