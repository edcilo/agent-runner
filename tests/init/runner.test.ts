import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  formatInitRunner,
  initRunner,
  parseRunnerRelease,
  planRunner,
  renderRunnerScript,
  secretSteps,
  type InitRunnerDeps,
  type RunnerRelease,
} from "../../src/init/runner.js";

const BODY = [
  "- actions-runner-osx-x64-2.338.0.tar.gz <!-- BEGIN SHA osx-x64 -->aaa111<!-- END SHA osx-x64 -->",
  "- actions-runner-osx-arm64-2.338.0.tar.gz <!-- BEGIN SHA osx-arm64 -->bbb222<!-- END SHA osx-arm64 -->",
].join("\n");
const release: RunnerRelease = { version: "2.338.0", sha256: { "osx-x64": "aaa111", "osx-arm64": "bbb222" } };

describe("parseRunnerRelease", () => {
  it("toma la versión del tag y el sha256 de cada arquitectura de macOS", () => {
    expect(parseRunnerRelease("v2.338.0", BODY)).toEqual(release);
  });

  it("falla si falta un sha256", () => {
    expect(() => parseRunnerRelease("v2.338.0", "sin hashes")).toThrow(/sha256/);
  });
});

describe("planRunner", () => {
  const home = "/Users/x/.agent-runner";

  it("instala si no hay runner del repo", () => {
    expect(planRunner({ repo: "edcilo/web", home, installed: false, legacy: undefined })).toEqual({ kind: "install" });
  });

  it("migra el runner viejo de ~/actions-runner si es de este repo", () => {
    const legacy = { dir: "/Users/x/actions-runner", gitHubUrl: "https://github.com/edcilo/web" };

    expect(planRunner({ repo: "edcilo/web", home, installed: false, legacy })).toEqual({
      kind: "migrate",
      legacyDir: "/Users/x/actions-runner",
    });
  });

  it("ignora un runner viejo de otro repo", () => {
    const legacy = { dir: "/Users/x/actions-runner", gitHubUrl: "https://github.com/edcilo/otro" };

    expect(planRunner({ repo: "edcilo/web", home, installed: false, legacy }).kind).toBe("install");
  });

  it("no hace nada si ya está instalado en la ruta nueva", () => {
    expect(planRunner({ repo: "edcilo/web", home, installed: true, legacy: undefined })).toEqual({ kind: "installed" });
  });
});

describe("renderRunnerScript", () => {
  const install = renderRunnerScript({ repo: "edcilo/web", release, plan: { kind: "install" }, plistTemplate: "<plist/>" });
  const migrate = renderRunnerScript({
    repo: "edcilo/web",
    release,
    plan: { kind: "migrate", legacyDir: "/Users/x/actions-runner" },
    plistTemplate: "<plist/>",
  });

  it("es sh válido", () => {
    const dir = mkdtempSync(join(tmpdir(), "runner-script-"));
    for (const [name, script] of [["install.sh", install], ["migrate.sh", migrate]] as const) {
      writeFileSync(join(dir, name), script);
      execFileSync("sh", ["-n", join(dir, name)]);
    }
  });

  it("descarga una vez por versión, verifica el sha256 y clona con cp -c", () => {
    expect(install).toContain("VERSION='2.338.0'");
    expect(install).toContain("SHA='bbb222'");
    expect(install).toContain("shasum -a 256 -c");
    expect(install).toContain('cp -c -R "$DIST" "$RUNNER_DIR"');
    expect(install).toContain('RUNNER_DIR="$HOME/.agent-runner/edcilo/web/runner"');
    // Una instalación a medias se descarta antes de clonar.
    expect(install.indexOf('rm -rf "$RUNNER_DIR"')).toBeLessThan(install.indexOf("cp -c -R"));
  });

  it("el token de registro va por el entorno, nunca como argumento ni en pantalla", () => {
    expect(install).toContain('ACTIONS_RUNNER_INPUT_TOKEN="$TOKEN" ./config.sh --unattended');
    expect(install).not.toMatch(/--token/);
    expect(install).not.toMatch(/echo[^\n]*\$TOKEN/);
    expect(install).not.toMatch(/set -x/);
  });

  it("instala el servicio con la plantilla de plist del paquete y comprueba SessionCreate=false", () => {
    expect(install).toContain("<plist/>");
    expect(install).toContain('GITHUB_ACTIONS_RUNNER_SERVICE_TEMPLATE="$RUNNER_DIR/.agent-runner.plist.template" ./svc.sh install');
    expect(install).toContain("SessionCreate");
  });

  it("la migración espera a que no haya job, desinstala y da de baja el runner viejo antes de instalar", () => {
    const steps = ["busy", "./svc.sh uninstall", "remove-token", "./config.sh remove", "cp -c -R"].map((s) => migrate.indexOf(s));
    expect(steps.every((i) => i >= 0)).toBe(true);
    expect([...steps].sort((a, b) => a - b)).toEqual(steps);
    expect(install).not.toContain("./config.sh remove");
    // Repetible: la baja solo ocurre si el runner viejo sigue configurado.
    expect(migrate.indexOf('if [ -f "$LEGACY_DIR/.runner" ]')).toBeLessThan(migrate.indexOf("busy"));
  });
});

describe("secretSteps", () => {
  it("solo los secrets que faltan, con gh secret set (el valor se escribe en el prompt, no en argumentos)", () => {
    const text = secretSteps("edcilo/web", ["AGENT_GH_TOKEN"]);

    expect(text).toContain("gh secret set AGENT_SANDBOX_GH_TOKEN --repo edcilo/web");
    expect(text).not.toContain("gh secret set AGENT_GH_TOKEN");
    expect(text).not.toMatch(/--body/);
  });

  it("remite a la sección del README que explica cómo crear cada token (F2)", () => {
    expect(secretSteps("edcilo/web", [])).toContain("https://github.com/edcilo/agent-runner/blob/main/README.es.md#4-secrets");
  });

  it("nada si ya están los dos", () => {
    expect(secretSteps("edcilo/web", ["AGENT_GH_TOKEN", "AGENT_SANDBOX_GH_TOKEN"])).toBe("");
  });
});

function fakeDeps(over: Partial<InitRunnerDeps> = {}) {
  const written: Record<string, string> = {};
  const deps: InitRunnerDeps = {
    home: "/Users/x/.agent-runner",
    legacyDir: "/Users/x/actions-runner",
    release: async () => release,
    readFile: async () => undefined,
    writeScript: async (path, content) => {
      written[path] = content;
    },
    secretNames: async () => [],
    plistTemplate: () => "<plist/>",
    ...over,
  };
  return { deps, written };
}

describe("initRunner", () => {
  it("escribe el script de instalación y dice cómo ejecutarlo", async () => {
    const { deps, written } = fakeDeps();

    const result = await initRunner(deps, "edcilo/web", { dryRun: false });

    expect(result).toMatchObject({ plan: { kind: "install" }, script: "/Users/x/.agent-runner/edcilo/web/install-runner.sh" });
    expect(Object.keys(written)).toEqual(["/Users/x/.agent-runner/edcilo/web/install-runner.sh"]);
    const text = formatInitRunner(result);
    expect(text).toContain("sh /Users/x/.agent-runner/edcilo/web/install-runner.sh");
    expect(text).toContain("gh secret set AGENT_GH_TOKEN --repo edcilo/web");
  });

  it("detecta el runner viejo del repo y escribe el script de migración", async () => {
    const { deps, written } = fakeDeps({
      readFile: async (path) =>
        path === "/Users/x/actions-runner/.runner" ? '﻿{"gitHubUrl": "https://github.com/edcilo/web"}' : undefined,
    });

    const result = await initRunner(deps, "edcilo/web", { dryRun: false });

    expect(result.plan).toEqual({ kind: "migrate", legacyDir: "/Users/x/actions-runner" });
    expect(Object.keys(written)).toEqual(["/Users/x/.agent-runner/edcilo/web/migrate-runner.sh"]);
  });

  it("con el runner ya instalado no escribe nada", async () => {
    const { deps, written } = fakeDeps({
      readFile: async (path) => (path === "/Users/x/.agent-runner/edcilo/web/runner/.runner" ? "{}" : undefined),
    });

    const result = await initRunner(deps, "edcilo/web", { dryRun: false });

    expect(result.plan.kind).toBe("installed");
    expect(written).toEqual({});
    expect(formatInitRunner(result)).toMatch(/ya está instalado/);
  });

  it("con --dry-run no escribe el script", async () => {
    const { deps, written } = fakeDeps();

    const result = await initRunner(deps, "edcilo/web", { dryRun: true });

    expect(written).toEqual({});
    expect(result.script).toBeUndefined();
  });
});
