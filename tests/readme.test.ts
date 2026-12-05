import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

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
    for (const command of commands) expect(text, command).toMatch(new RegExp(`agent-runner (sandbox )?${command}\\b`));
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
