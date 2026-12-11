import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = new URL("../", import.meta.url);
const read = (name: string) => readFileSync(new URL(name, root), "utf8");

/** Ancla que GitHub genera para un título de Markdown. */
const slug = (heading: string) =>
  heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");

/** Texto fuera de los bloques de código. */
const prose = (text: string) => text.replace(/```[\s\S]*?```/g, "");

const commands = [
  ...read("src/cli.ts").matchAll(/\.command\("([^"]+)"\)/g),
].map((match) => match[1]!);

describe.each(["README.md", "README.es.md"])("%s", (name) => {
  const text = read(name);
  const headings = new Set(
    prose(text)
      .split("\n")
      .filter((line) => /^#{1,6} /.test(line))
      .map((line) => slug(line.replace(/^#+ /, ""))),
  );

  it("los enlaces internos apuntan a títulos que existen", () => {
    const anchors = [...prose(text).matchAll(/\]\(#([^)]+)\)/g)].map((match) => match[1]!);
    expect(anchors.length).toBeGreaterThan(0);
    for (const anchor of anchors) expect(headings, anchor).toContain(anchor);
  });

  it("los archivos enlazados existen", () => {
    const links = [...prose(text).matchAll(/\]\((?!https?:|#|mailto:)([^)#\s]+)[^)]*\)/g)].map((match) => match[1]!);
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(existsSync(new URL(link, root)), link).toBe(true);
  });

  it("documenta todos los comandos del CLI", () => {
    for (const command of commands) expect(text, command).toMatch(new RegExp(`agent-runner ((sandbox|runner) )?${command}\\b`));
  });

  it("enlaza a la versión en el otro idioma", () => {
    expect(text).toContain(name === "README.md" ? "[Español](README.es.md)" : "[English](README.md)");
  });
});

describe("README.md en inglés para terceros", () => {
  const text = read("README.md");

  it("no tiene texto en español", () => {
    const spanish = /\b(tarea|cuando|rama|etiqueta|repositorio|también|ejecución|configuración|está|porque)\b/i;
    const lines = prose(text)
      .split("\n")
      .filter((line) => !line.includes("[Español]") && spanish.test(line));
    expect(lines).toEqual([]);
  });

  it("dice el alcance al principio (D1)", () => {
    const scope = text.indexOf("## Scope");
    expect(scope).toBeGreaterThan(0);
    expect(scope).toBeLessThan(text.indexOf("## Prepare the Mac"));
    for (const word of ["macOS", "Docker Sandboxes", "Private repositories", "Linux and Windows", "GitHub Enterprise Server"]) {
      expect(text.slice(scope, text.indexOf("## Prepare the Mac"))).toContain(word);
    }
  });

  it("usa los workflows @v1 y la instalación por npm, sin pasos de la cuenta del autor", () => {
    expect(text).toContain("run.yml@v1");
    expect(text).not.toMatch(/@v0\b/);
    expect(text).toContain("npm i -g @edcilo/agent-runner@X.Y.Z");
    expect(text).not.toMatch(/install\.sh|access_level=user|docs\/agent-workflow/);
  });
});

describe("README.es.md para terceros", () => {
  it("sin pasos de la cuenta del autor ni enlaces a la documentación interna", () => {
    const text = read("README.es.md");
    expect(text).toContain("run.yml@v1");
    expect(text).not.toMatch(/@v0\b|install\.sh|access_level=user|docs\/agent-workflow|cuenta `edcilo`|docker-sandbox-test/);
  });
});

/** Texto de una sección: desde su título hasta el siguiente título del mismo nivel o superior. */
const section = (text: string, heading: string) => {
  const start = text.indexOf(heading);
  expect(start, heading).toBeGreaterThanOrEqual(0);
  const level = /^#+/.exec(heading)![0].length;
  const rest = text.slice(start + heading.length);
  const end = rest.search(new RegExp(`\\n#{1,${level}} `));
  return end < 0 ? rest : rest.slice(0, end);
};

describe.each([
  {
    name: "README.md",
    token: "### 4. Orchestration token",
    init: "### 1. `init`",
    first: "### 7. First task",
    secrets: "### 4. Secrets",
    org: "(#organization-repos)",
    words: { official: "official image", base: "base branch", empty: "empty repo", owner: /Resource owner:\*\* your account, or the organization/ },
  },
  {
    name: "README.es.md",
    token: "### 4. Token de la orquestación",
    init: "### 1. `init`",
    first: "### 7. Primera tarea",
    secrets: "### 4. Secrets",
    org: "(#repos-de-una-organización)",
    words: { official: "imagen oficial", base: "rama base", empty: "repo vacío", owner: /Resource owner:\*\* tu cuenta, o la organización/ },
  },
])("$name: fricciones de la prueba desde cero (tarea 20)", ({ name, token, init, first, secrets, org, words }) => {
  const text = read(name);

  it("F2: el paso del token clásico avisa del fine-grained por repo y enlaza a Secrets", () => {
    const body = section(text, token);
    expect(body).toMatch(/fine-grained/);
    expect(body).toContain("(#4-secrets)");
  });

  it("F1: init explica setup, verify e image antes del comando, qué pasa si quedan vacíos, y enlaza a la guía", () => {
    const body = section(text, init);
    const command = body.indexOf("agent-runner init owner/repo");
    for (const key of ["sandbox.setup", "sandbox.verify", "sandbox.image"]) {
      expect(body.indexOf(key), key).toBeGreaterThanOrEqual(0);
      expect(body.indexOf(key), key).toBeLessThan(command);
    }
    expect(body).toContain("docs/configuration.md#the-sandbox-environment-setup-verify-and-image");
  });

  it("F1: trae un ejemplo completo de sandbox para un proyecto Node, válido para agent-runner.yml", () => {
    const body = section(text, init);
    const example = /```yaml\n([\s\S]*?)```/.exec(body)?.[1];
    expect(example).toBeDefined();
    const config = parse(example!) as { sandbox: Record<string, string> };
    expect(config.sandbox.image).toBe("node:24-alpine");
    expect(config.sandbox.setup).toContain("node:24-alpine npm install");
    expect(config.sandbox.verify).toContain("node:24-alpine");
  });

  it("F3: dice que el commit directo o el PR de init quedan en GitHub (git pull)", () => {
    expect(section(text, init)).toContain("git pull");
  });

  it("F5: sin sandbox.image el agente elige una imagen oficial (init y primera tarea)", () => {
    expect(section(text, init)).toContain(words.official);
    expect(section(text, first)).toContain(words.official);
  });

  it("F6: setup corre sobre la rama base antes del agente; en un repo vacío va solo image (también en el ejemplo)", () => {
    const body = section(text, init);
    expect(body).toContain(words.base);
    expect(body).toContain(words.empty);
    const example = /```yaml\n([\s\S]*?)```/.exec(body)![1]!;
    expect(example).toContain(words.empty);
    expect(section(text, first)).toContain(words.base);
  });

  it("F7: el token fine-grained menciona la organización en el mismo paso, y el clásico el SSO", () => {
    const body = section(text, secrets);
    expect(body).toMatch(words.owner);
    expect(body).toContain(org);
    expect(section(text, token)).toMatch(/SSO/);
    expect(section(text, token)).toContain(org);
  });

  it("F4: la primera tarea en un repo vacío necesita sandbox.image", () => {
    const body = section(text, first);
    expect(body).toContain("sandbox.image");
    expect(body).toContain("node:24-alpine");
  });
});
