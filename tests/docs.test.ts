import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

// Documentación pública (D9): enlaces que no se rompen, en inglés, y un CHANGELOG con cada versión.
const root = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");

const DOCS = [
  "README.md",
  "README.es.md",
  "CONTRIBUTING.md",
  "SECURITY.md",
  "CHANGELOG.md",
  "docs/configuration.md",
  "docs/security.md",
  "docs/troubleshooting.md",
];
const ENGLISH = DOCS.filter((path) => path !== "README.es.md");

/** Ancla que GitHub genera para un título de Markdown. */
const slug = (heading: string) =>
  heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");

/** Texto fuera de los bloques de código. */
const prose = (text: string) => text.replace(/```[\s\S]*?```/g, "");

const anchorsOf = (path: string) =>
  new Set(
    prose(read(path))
      .split("\n")
      .filter((line) => /^#{1,6} /.test(line))
      .map((line) => slug(line.replace(/^#+ /, ""))),
  );

describe.each(DOCS)("%s", (path) => {
  it("sus enlaces apuntan a archivos y títulos que existen", () => {
    const base = new URL(path, root);
    const links = [...prose(read(path)).matchAll(/\]\((?!https?:|mailto:)([^)\s]+)\)/g)].map((match) => match[1]!);
    for (const link of links) {
      const [file = "", anchor] = link.split("#");
      const target = file === "" ? base : new URL(file, base);
      expect(existsSync(target), link).toBe(true);
      if (anchor) {
        const targetPath = target.href.slice(root.href.length);
        expect(anchorsOf(targetPath), link).toContain(anchor);
      }
    }
  });
});

describe.each(ENGLISH)("%s en inglés", (path) => {
  it("no tiene texto en español", () => {
    const spanish = /\b(tarea|cuando|rama|etiqueta|repositorio|también|ejecución|configuración|está|porque)\b/i;
    const lines = prose(read(path))
      .split("\n")
      .filter((line) => !line.includes("[Español]") && spanish.test(line));
    expect(lines).toEqual([]);
  });
});

// El checkout del CI es superficial y no trae los tags: ahí no hay contra qué comparar. Corre en local
// y en el job `verify` del release (fetch-depth: 0).
const hasTags = execFileSync("git", ["tag", "-l", "v*.*.*"], { cwd: root, encoding: "utf8" }).trim() !== "";

describe.runIf(hasTags)("CHANGELOG.md", () => {
  const text = read("CHANGELOG.md");
  const tags = execFileSync("git", ["tag", "-l", "v*.*.*"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter(Boolean);

  it("tiene una entrada y un enlace por cada versión publicada como tag", () => {
    expect(tags.length).toBeGreaterThan(0);
    for (const tag of tags) {
      const version = tag.slice(1);
      expect(text, version).toMatch(new RegExp(`^## \\[${version.replace(/\./g, "\\.")}\\] - \\d{4}-\\d{2}-\\d{2}$`, "m"));
      expect(text, version).toContain(`[${version}]: https://github.com/edcilo/agent-runner/`);
    }
  });

  it("la fecha de cada entrada es la de su tag", () => {
    for (const tag of tags) {
      const date = execFileSync("git", ["log", "-1", "--format=%ad", "--date=short", tag], { cwd: root, encoding: "utf8" }).trim();
      expect(text).toContain(`## [${tag.slice(1)}] - ${date}`);
    }
  });
});

describe("SECURITY.md", () => {
  it("pide reportar en privado, no en un issue", () => {
    const text = read("SECURITY.md");
    expect(text).toContain("https://github.com/edcilo/agent-runner/security/advisories/new");
    expect(text).toMatch(/don't open a public issue/i);
  });
});

describe("repo público (D9)", () => {
  it("no lleva la documentación interna", () => {
    expect(existsSync(new URL("docs/agent-workflow", root))).toBe(false);
  });
});
