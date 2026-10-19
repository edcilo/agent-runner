import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SCRIPT = new URL("../scripts/install.sh", import.meta.url);

function runInstaller(content: string, args: string[]) {
  const path = join(mkdtempSync(join(tmpdir(), "install-")), "install.sh");
  writeFileSync(path, content);
  // Por seguridad, un repo inexistente: si el script llegara a ejecutarse, el clon falla sin instalar nada.
  return spawnSync("sh", [path, ...args], {
    encoding: "utf8",
    env: { ...process.env, AGENT_RUNNER_GIT: join(tmpdir(), "no-existe.git") },
  });
}

describe("scripts/install.sh", () => {
  const script = readFileSync(SCRIPT, "utf8");

  it("rechaza una versión inválida con código 2", () => {
    const result = runInstaller(script, ["latest"]);
    expect(result.status).toBe(2);
    expect(result.stderr).toMatch(/Uso: install.sh <X.Y.Z>/);
  });

  it("si la descarga se cortó y falta el final, falla en lugar de salir con 0 sin instalar", () => {
    const lines = script.trimEnd().split("\n");
    for (const cut of [1, 3]) {
      const result = runInstaller(lines.slice(0, -cut).join("\n") + "\n", ["0.2.0"]);
      expect(result.status).not.toBe(0);
    }
    const missingCall = runInstaller(lines.slice(0, -1).join("\n") + "\n", ["0.2.0"]);
    expect(missingCall.stderr).toMatch(/incompleto/);
  });
});
