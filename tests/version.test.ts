import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compareVersions, requiredVersionProblem, VERSION, WORKFLOWS_REF, workflowsRef } from "../src/version.js";

describe("VERSION", () => {
  it("es la de package.json", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    expect(VERSION).toBe(pkg.version);
  });
});

describe("workflowsRef", () => {
  it("es el tag mayor de la versión: los workflows se llaman con @v<mayor>", () => {
    expect(workflowsRef("0.4.1")).toBe("v0");
    expect(workflowsRef("1.0.0")).toBe("v1");
    expect(WORKFLOWS_REF).toBe(workflowsRef(VERSION));
  });
});

describe("compareVersions", () => {
  it.each([
    ["0.1.0", "0.1.0", 0],
    ["0.1.0", "0.2.0", -1],
    ["0.10.0", "0.9.9", 1],
    ["1.0.0", "0.99.99", 1],
    ["0.1.1", "0.1.0", 1],
  ])("%s vs %s → %i", (a, b, expected) => {
    expect(Math.sign(compareVersions(a, b))).toBe(expected);
  });
});

describe("requiredVersionProblem", () => {
  it("no hay problema si la versión instalada es igual o más nueva", () => {
    expect(requiredVersionProblem("0.2.0", "0.2.0")).toBeUndefined();
    expect(requiredVersionProblem("0.3.1", "0.2.0")).toBeUndefined();
  });

  it("si es más vieja, explica cómo actualizar con la versión requerida", () => {
    const message = requiredVersionProblem("0.1.0", "0.2.0");

    expect(message).toContain("0.2.0");
    expect(message).toContain("0.1.0");
    expect(message).toContain(
      `f=$(mktemp) && gh api repos/edcilo/agent-runner/contents/scripts/install.sh -H 'Accept: application/vnd.github.raw' > "$f" && sh "$f" 0.2.0`,
    );
  });

  it.each(["2", "v0.2.0", "0.2", "0.2.0-beta", ""])("rechaza una versión requerida inválida: %j", (required) => {
    expect(requiredVersionProblem("0.1.0", required)).toMatch(/versión inválida/);
  });
});
