import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const root = new URL("../", import.meta.url);
const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8")) as Record<string, unknown> & {
  scripts: Record<string, string>;
  bin: Record<string, string>;
  files: string[];
};

describe("package.json público (D2, D5)", () => {
  it("se publica como @edcilo/agent-runner y el comando sigue siendo agent-runner", () => {
    expect(pkg.name).toBe("@edcilo/agent-runner");
    expect(pkg.private).toBeUndefined();
    expect(pkg.bin).toEqual({ "agent-runner": "dist/cli.js" });
    expect(pkg.publishConfig).toEqual({ access: "public" });
  });

  it("tiene licencia MIT, repositorio, homepage, bugs y keywords", () => {
    expect(pkg.license).toBe("MIT");
    expect(pkg.repository).toEqual({ type: "git", url: "git+https://github.com/edcilo/agent-runner.git" });
    expect(pkg.homepage).toBe("https://github.com/edcilo/agent-runner#readme");
    expect(pkg.bugs).toEqual({ url: "https://github.com/edcilo/agent-runner/issues" });
    expect(pkg.keywords).toEqual(expect.arrayContaining(["claude-code", "github-actions", "ai-agent"]));
    expect(pkg.description).not.toMatch(/[áéíóúñ]|Orquestador/);
  });

  it("compila al empaquetar, no al instalar", () => {
    expect(pkg.scripts.prepare).toBeUndefined();
    expect(pkg.scripts.prepack).toBe("npm run build");
  });

  it("incluye un LICENSE MIT", () => {
    const license = new URL("LICENSE", root);
    expect(existsSync(license)).toBe(true);
    expect(readFileSync(license, "utf8")).toMatch(/^MIT License\n\nCopyright \(c\) \d{4} edcilo\n/);
  });

  it("solo empaqueta dist y templates (más README, LICENSE y package.json, que npm agrega siempre)", () => {
    expect(pkg.files).toEqual(["dist", "templates"]);
  });
});
