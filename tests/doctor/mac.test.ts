import { describe, expect, it } from "vitest";
import { runMacDoctor, type MacDoctorDeps } from "../../src/doctor/mac.js";

function fakeDeps(over: Partial<MacDoctorDeps> = {}): MacDoctorDeps {
  return {
    platform: "darwin",
    nodeVersion: "24.21.0",
    version: "0.4.1",
    githubAccount: async () => ({ login: "octocat", scopes: ["repo", "workflow", "project"] }),
    docker: async () => ({ exitCode: 0, stdout: "29.1.2", stderr: "" }),
    sbxDiagnose: async () => "  ✓ Daemon — reachable",
    sbxSecrets: async () => "(global) service anthropic (oauth configured)",
    macConfig: async () => ({ path: "/Users/x/.agent-runner/config.env", values: undefined, runnerDir: "", runnerEnv: undefined }),
    repos: async () => ["octocat/web"],
    sbxSkills: async () => [],
    current: { node: "/n/node", nodeVersion: "24.21.0", version: "0.4.1" },
    runnersNode: async () => [
      { repo: "octocat/web", runtime: { node: "/n/node", nodeReal: "/n/node", nodeVersion: "24.21.0", cli: { path: "/n/agent-runner", version: "0.4.1" } } },
    ],
    ...over,
  };
}

describe("runMacDoctor", () => {
  it("revisa la Mac por secciones, sin repo", async () => {
    const checks = await runMacDoctor(fakeDeps());
    expect(checks.map((check) => `${check.section}/${check.name}/${check.status}`)).toEqual([
      "Mac/Sistema/ok",
      "Mac/Node.js/ok",
      "Mac/agent-runner/ok",
      "GitHub/Sesión de gh/ok",
      "GitHub/Token de gh/ok",
      "Sandbox/Docker/ok",
      "Sandbox/sbx/ok",
      "Sandbox/Credencial de Claude/ok",
      "Sandbox/Skills de sbx/ok",
      "Configuración/Configuración global/ok",
      "Repos/Repos activos/ok",
      "Repos/Node de los runners/ok",
    ]);
  });

  it("sin sesión de gh no revisa los scopes", async () => {
    const checks = await runMacDoctor(fakeDeps({ githubAccount: async () => undefined }));
    expect(checks.find((check) => check.name === "Sesión de gh")?.status).toBe("fail");
    expect(checks.some((check) => check.name === "Token de gh")).toBe(false);
  });

  it("un error al leer una sección es un fallo de esa sección y sigue", async () => {
    const checks = await runMacDoctor(fakeDeps({ sbxSecrets: () => Promise.reject(new Error("sbx: command not found")) }));
    expect(checks.find((check) => check.section === "Sandbox" && check.name === "Lectura")).toMatchObject({
      status: "fail",
      detail: expect.stringContaining("command not found"),
    });
    expect(checks.at(-1)?.name).toBe("Node de los runners");
  });
});
