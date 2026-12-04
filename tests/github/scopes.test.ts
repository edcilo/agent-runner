import { describe, expect, it } from "vitest";
import {
  INIT_SCOPES,
  READ_SCOPES,
  missingScopes,
  parseScopes,
  refreshCommand,
  requireScopes,
} from "../../src/github/scopes.js";

describe("parseScopes", () => {
  it("lee la cabecera X-OAuth-Scopes", () => {
    expect(parseScopes("repo, workflow,  read:org")).toEqual(["repo", "workflow", "read:org"]);
    expect(parseScopes("")).toEqual([]);
  });

  it("sin cabecera (token fine-grained o de app) no hay scopes que revisar", () => {
    expect(parseScopes(undefined)).toBeUndefined();
  });
});

describe("missingScopes", () => {
  it("lista los que faltan, en el orden pedido", () => {
    expect(missingScopes(["repo"], INIT_SCOPES)).toEqual(["workflow", "project"]);
    expect(missingScopes(["repo", "workflow", "project"], INIT_SCOPES)).toEqual([]);
  });

  it("project incluye read:project", () => {
    expect(missingScopes(["repo", "project"], READ_SCOPES)).toEqual([]);
    expect(missingScopes(["repo", "read:project"], READ_SCOPES)).toEqual([]);
    expect(missingScopes(["repo", "read:project"], INIT_SCOPES)).toEqual(["workflow", "project"]);
  });
});

describe("refreshCommand", () => {
  it("pide project en lugar de read:project y no repite", () => {
    expect(refreshCommand(["read:project", "project", "workflow"])).toBe("gh auth refresh -h github.com -s project,workflow");
  });
});

describe("requireScopes", () => {
  it("no hace nada si están todos o si no se pueden leer", () => {
    expect(() => requireScopes(["repo", "workflow", "project"], INIT_SCOPES, "init")).not.toThrow();
    expect(() => requireScopes(undefined, INIT_SCOPES, "init")).not.toThrow();
  });

  it("explica qué falta, para qué y cómo agregarlo", () => {
    expect(() => requireScopes(["repo", "read:org"], READ_SCOPES, "init --dry-run")).toThrow(
      /read:project.*init --dry-run[\s\S]*gh auth refresh -h github.com -s project[\s\S]*GH_TOKEN/,
    );
  });
});
