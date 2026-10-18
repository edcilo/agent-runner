import { describe, expect, it } from "vitest";
import { repoPaths, repoSandboxName } from "../../src/config/paths.js";
import { isValidSandboxName } from "../../src/sandbox/sbx.js";

describe("repoSandboxName", () => {
  it("es agent-<repo>", () => {
    expect(repoSandboxName("edcilo", "docker-sandbox-test")).toBe("agent-docker-sandbox-test");
  });

  it("pasa a minúsculas y cambia por guiones lo que sbx no acepta", () => {
    expect(repoSandboxName("edcilo", "My_Repo")).toBe("agent-my-repo");
    expect(repoSandboxName("edcilo", "site.io")).toBe("agent-site.io");
  });

  it("recorta los nombres largos a 63 caracteres con un hash de owner/repo", () => {
    const long = "r".repeat(100);
    const name = repoSandboxName("edcilo", long);

    expect(name).toHaveLength(63);
    expect(name).toMatch(/^agent-r+-[0-9a-f]{6}$/);
    expect(isValidSandboxName(name)).toBe(true);
    expect(repoSandboxName("edcilo", long)).toBe(name);
    expect(repoSandboxName("otra", long)).not.toBe(name);
  });

  it("acepta otro prefijo, con el mismo recorte", () => {
    expect(repoSandboxName("edcilo", "web", "doctor")).toBe("doctor-web");
    expect(repoSandboxName("edcilo", "r".repeat(100), "doctor")).toHaveLength(63);
  });

  it("no recorta un nombre que cabe justo", () => {
    const repo = "r".repeat(57);

    expect(repoSandboxName("edcilo", repo)).toBe(`agent-${repo}`);
  });

  it.each(["docker-sandbox-test", "My_Repo", "a", "x".repeat(100), "punto."])("%s produce un nombre válido para sbx", (repo) => {
    expect(isValidSandboxName(repoSandboxName("edcilo", repo))).toBe(true);
  });
});

describe("repoPaths", () => {
  it("agrupa todo lo de un repositorio en <home>/<owner>/<repo>", () => {
    expect(repoPaths("/home/me/.agent-runner", "edcilo", "docker-sandbox-test")).toEqual({
      root: "/home/me/.agent-runner/edcilo/docker-sandbox-test",
      mirror: "/home/me/.agent-runner/edcilo/docker-sandbox-test/repo",
      work: "/home/me/.agent-runner/edcilo/docker-sandbox-test/work",
      logs: "/home/me/.agent-runner/edcilo/docker-sandbox-test/logs",
      sandboxState: "/home/me/.agent-runner/edcilo/docker-sandbox-test/sandbox.json",
    });
  });
});
