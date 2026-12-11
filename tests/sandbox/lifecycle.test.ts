import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildReleaseCommand,
  buildResetCommand,
  createSandboxState,
  DISK_FULL_EXIT,
  recreateReason,
} from "../../src/sandbox/lifecycle.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-10-15T12:00:00Z");

describe("recreateReason", () => {
  const fresh = { createdAt: new Date(NOW - 2 * DAY).toISOString(), mcp: "static" as const };

  it("un sandbox reciente con la misma plantilla se reutiliza", () => {
    expect(recreateReason(fresh, { now: NOW, maxAgeDays: 7 })).toBeUndefined();
  });

  it("sin metadatos se recrea (no se sabe cuándo se creó)", () => {
    expect(recreateReason(undefined, { now: NOW, maxAgeDays: 7 })).toMatch(/metadatos/);
  });

  it("se recrea si pasa de la antigüedad máxima", () => {
    const old = { createdAt: new Date(NOW - 8 * DAY).toISOString(), mcp: "static" as const };

    expect(recreateReason(old, { now: NOW, maxAgeDays: 7 })).toMatch(/8 días/);
  });

  it("se recrea si cambió la plantilla", () => {
    expect(recreateReason(fresh, { now: NOW, maxAgeDays: 7, template: "agent-node" })).toMatch(/plantilla/);
    expect(
      recreateReason({ ...fresh, template: "agent-node" }, { now: NOW, maxAgeDays: 7, template: "agent-node" }),
    ).toBeUndefined();
    expect(recreateReason({ ...fresh, template: "agent-node" }, { now: NOW, maxAgeDays: 7 })).toMatch(/plantilla/);
  });

  it("una fecha inválida cuenta como sin metadatos", () => {
    expect(recreateReason({ createdAt: "ayer" }, { now: NOW, maxAgeDays: 7 })).toMatch(/metadatos/);
  });

  it("se recrea una vez si se creó con MCP dinámico (antes de --static-mcp none)", () => {
    expect(recreateReason({ createdAt: fresh.createdAt }, { now: NOW, maxAgeDays: 7 })).toMatch(/MCP dinámico/);
  });
});

describe("buildResetCommand", () => {
  const command = buildResetCommand("/repo", "develop");
  const script = command[2]!;

  it("recibe el workspace y la rama base como argumentos, nunca dentro del script", () => {
    expect(command.slice(0, 2)).toEqual(["sh", "-c"]);
    expect(command.slice(3)).toEqual(["sh", "/repo", "develop"]);
    expect(script).not.toContain("/repo");
    expect(script).not.toContain("develop");
  });

  it("deja el clon idéntico a origin/<base> y conserva lo ignorado (node_modules)", () => {
    expect(script).toContain("git fetch --quiet --prune origin");
    expect(script).toContain('git checkout --quiet --force -B "$2" "origin/$2"');
    expect(script).toContain("git clean -fdq");
    expect(script).not.toMatch(/clean -[a-z]*x/);
  });

  it("recupera los archivos de root que dejan los contenedores antes de limpiar", () => {
    expect(script.indexOf("sudo -n chown -R")).toBeLessThan(script.indexOf("git clean"));
  });

  it("borra ramas locales, hooks y la configuración de hooks de la tarea anterior", () => {
    expect(script).toContain("git branch -D");
    expect(script).toContain("find .git/hooks -type f ! -name '*.sample' -delete");
    expect(script).toContain("core.hooksPath");
  });

  it("borra el historial y la memoria de Claude sin tocar la credencial", () => {
    expect(script).toContain('"$HOME/.claude/$d"');
    for (const dir of ["projects", "sessions", "todos", "shell-snapshots"]) expect(script).toContain(dir);
    expect(script).not.toContain(".credentials");
  });

  it("borra el TASK.md anterior y los contenedores que quedaron", () => {
    expect(script).toContain("rm -rf /home/agent/task");
    expect(script).toContain("docker rm -f");
  });

  it("falla con un código propio si el disco del sandbox está casi lleno", () => {
    expect(script).toContain(`exit ${DISK_FULL_EXIT}`);
  });
});

describe("buildReleaseCommand", () => {
  it("elimina los contenedores que quedaron, sin fallar si no hay", () => {
    const [sh, flag, script] = buildReleaseCommand();

    expect([sh, flag]).toEqual(["sh", "-c"]);
    expect(script).toContain("docker rm -f");
    expect(script).toContain("|| true");
  });
});

describe("createSandboxState", () => {
  let dir: string;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("guarda, lee y borra los metadatos del sandbox", async () => {
    dir = await mkdtemp(join(tmpdir(), "state-"));
    const state = createSandboxState(join(dir, "sub", "sandbox.json"));

    await expect(state.read()).resolves.toBeUndefined();
    await state.write({ createdAt: "2026-10-15T12:00:00.000Z", template: "agent-node" });
    await expect(state.read()).resolves.toEqual({ createdAt: "2026-10-15T12:00:00.000Z", template: "agent-node" });
    expect(JSON.parse(await readFile(join(dir, "sub", "sandbox.json"), "utf8"))).toMatchObject({ template: "agent-node" });
    await state.remove();
    await expect(state.read()).resolves.toBeUndefined();
    await expect(state.remove()).resolves.toBeUndefined();
  });

  it("un archivo dañado se lee como sin metadatos", async () => {
    dir = await mkdtemp(join(tmpdir(), "state-"));
    const file = join(dir, "sandbox.json");
    await (await import("node:fs/promises")).writeFile(file, "{no es json");

    await expect(createSandboxState(file).read()).resolves.toBeUndefined();
  });
});
