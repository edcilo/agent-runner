import { describe, expect, it, vi } from "vitest";
import { createProgram, exitCodeFor, type CliHandlers } from "../src/cli.js";
import type { RunResult } from "../src/orchestrator/run.js";
import { ConfigError } from "../src/config/config.js";
import { VERSION } from "../src/version.js";
import type { RunProgress } from "../src/sandbox/run-progress.js";

const progressRun: RunProgress = {
  issue: 16,
  state: "running",
  eventsFile: "/logs/issue-16.events.jsonl",
  startedAt: "2026-10-29T12:53:49.981Z",
  progress: {
    model: "claude-opus-5-5",
    turns: 1,
    tokens: 1000,
    lines: Array.from({ length: 22 }, (_, i) => ({
      at: "2026-10-29T12:54:00.000Z",
      kind: "tool" as const,
      text: `Bash paso ${i + 1}`,
    })),
  },
};

function setup(handlers: Partial<CliHandlers> = {}) {
  const output: string[] = [];
  const exitCodes: number[] = [];
  const all: CliHandlers = {
    run: vi.fn().mockResolvedValue({ outcome: "succeeded" }),
    show: vi.fn().mockResolvedValue("# Tarea"),
    close: vi.fn().mockResolvedValue({ outcome: "cleaned", removed: ["agent:review"] }),
    recover: vi.fn().mockResolvedValue({ outcome: "recovered", sandboxRemoved: true }),
    maintain: vi.fn().mockResolvedValue({ dryRun: true, sandboxes: [], logs: [], workDirs: [], errors: [] }),
    status: vi.fn().mockResolvedValue({ text: "Issues\n  ready: #21", json: { issues: { ready: [21] } } }),
    sandboxReset: vi.fn().mockResolvedValue({ sandbox: "agent-x", removed: true }),
    sandboxLs: vi.fn().mockResolvedValue("SANDBOX  ESTADO\nagent-x  stopped"),
    merged: vi.fn().mockResolvedValue({ outcome: "closed", issue: 12, base: "develop" }),
    review: vi.fn().mockResolvedValue({ outcome: "queued", issue: 12, state: "ready" }),
    init: vi.fn().mockResolvedValue({ text: "init edcilo/web", refused: false }),
    doctor: vi.fn().mockResolvedValue({ text: "doctor edcilo/web\nTodo listo.", exitCode: 0 }),
    checkToken: vi.fn().mockResolvedValue({ text: "✓ gh en el sandbox: autenticado", ok: true }),
    progress: vi.fn().mockResolvedValue({ repo: "edcilo/web", run: progressRun }),
    runnerRepath: vi.fn().mockResolvedValue({ text: "✓ edcilo/web: Node 24.21.0 → 24.24.0", ok: true }),
    ...handlers,
  };
  const program = createProgram({
    handlers: all,
    print: (line) => output.push(line),
    printError: (line) => output.push(`ERR ${line}`),
    setExitCode: (code) => exitCodes.push(code),
    sleep: async () => undefined,
  });
  // commander copia estos ajustes a los subcomandos solo al crearlos; se aplican a todos.
  for (const command of [program, ...program.commands]) {
    command
      .exitOverride()
      .configureOutput({ writeOut: (s) => output.push(s), writeErr: (s) => output.push(`ERR ${s}`) });
  }

  const parse = (...args: string[]) => program.parseAsync(["node", "agent-runner", ...args]);
  return { parse, handlers: all, output, exitCodes };
}

describe("createProgram", () => {
  it("se llama agent-runner y expone la versión", () => {
    const program = createProgram();
    expect(program.name()).toBe("agent-runner");
    expect(program.version()).toBe(VERSION);
  });
});

describe("--requires", () => {
  it("ejecuta el comando si la versión instalada es suficiente", async () => {
    const { parse, handlers } = setup();

    await parse("--requires", VERSION, "run", "--issue", "7");

    expect(handlers.run).toHaveBeenCalled();
  });

  it("falla con código 2 y las instrucciones si la versión instalada es más vieja", async () => {
    const { parse, handlers, output, exitCodes } = setup();

    await expect(parse("--requires", "999.0.0", "run", "--issue", "7")).rejects.toThrow(/999\.0\.0/);

    expect(handlers.run).not.toHaveBeenCalled();
    expect(exitCodes).toEqual([2]);
    expect(output.join("\n")).toContain("npm i -g @edcilo/agent-runner@999.0.0");
  });

  it("aplica a cualquier comando (mantenimiento)", async () => {
    const { parse, handlers } = setup();

    await expect(parse("--requires", "999.0.0", "maintain")).rejects.toThrow();
    expect(handlers.maintain).not.toHaveBeenCalled();
  });
});

describe("agent-runner run", () => {
  it("pasa el issue, el modo simulado y el sender al handler", async () => {
    const { parse, handlers, exitCodes } = setup();

    await parse("run", "--issue", "7", "--simulate", "failure", "--sender", "edcilo");

    expect(handlers.run).toHaveBeenCalledWith({ issue: 7, simulate: "failure", sender: "edcilo" });
    expect(exitCodes).toEqual([0]);
  });

  it("no incluye sender si no se indica", async () => {
    const { parse, handlers } = setup();

    await parse("run", "--issue", "7", "--simulate", "success");

    expect(handlers.run).toHaveBeenCalledWith({ issue: 7, simulate: "success" });
  });

  it("pasa --timeout-minutes al handler (diagnóstico)", async () => {
    const { parse, handlers } = setup();

    await parse("run", "--issue", "7", "--timeout-minutes", "10");

    expect(handlers.run).toHaveBeenCalledWith({ issue: 7, timeoutMinutes: 10 });
  });

  it.each(["0", "-1", "x"])("rechaza --timeout-minutes %s", async (value) => {
    const { parse, handlers } = setup();

    await expect(parse("run", "--issue", "7", "--timeout-minutes", value)).rejects.toThrow(/entero positivo/);
    expect(handlers.run).not.toHaveBeenCalled();
  });

  it("imprime el resultado", async () => {
    const { parse, output } = setup();

    await parse("run", "--issue", "7", "--simulate", "success");

    expect(output.join("\n")).toContain('"outcome": "succeeded"');
  });

  it.each(["0", "-3", "abc", "1.5"])("rechaza --issue %s", async (value) => {
    const { parse, handlers } = setup();

    await expect(parse("run", "--issue", value, "--simulate", "success")).rejects.toThrow(/entero positivo/);
    expect(handlers.run).not.toHaveBeenCalled();
  });

  it("sin --simulate usa el agente real", async () => {
    const { parse, handlers } = setup();

    await parse("run", "--issue", "7");

    expect(handlers.run).toHaveBeenCalledWith({ issue: 7 });
  });

  it("rechaza valores de --simulate desconocidos", async () => {
    const { parse } = setup();

    await expect(parse("run", "--issue", "7", "--simulate", "tal-vez")).rejects.toThrow(/tal-vez/);
  });

  it("usa el código de salida del resultado", async () => {
    const { parse, exitCodes } = setup({ run: vi.fn().mockResolvedValue({ outcome: "failed", reason: "x" }) });

    await parse("run", "--issue", "7", "--simulate", "failure");

    expect(exitCodes).toEqual([1]);
  });

  it("un error de configuración sale con 2 y muestra el mensaje", async () => {
    const { parse, exitCodes, output } = setup({
      run: vi.fn().mockRejectedValue(new ConfigError("Configuración inválida:\n- GH_TOKEN: es obligatorio")),
    });

    await parse("run", "--issue", "7", "--simulate", "success");

    expect(exitCodes).toEqual([2]);
    expect(output.join("\n")).toContain("GH_TOKEN: es obligatorio");
  });

  it("un error inesperado sale con 2", async () => {
    const { parse, exitCodes, output } = setup({ run: vi.fn().mockRejectedValue(new Error("red caída")) });

    await parse("run", "--issue", "7", "--simulate", "success");

    expect(exitCodes).toEqual([2]);
    expect(output.join("\n")).toContain("red caída");
  });
});

describe("agent-runner show", () => {
  it("imprime lo que devuelve el handler", async () => {
    const { parse, handlers, output, exitCodes } = setup();

    await parse("show", "--issue", "12");

    expect(handlers.show).toHaveBeenCalledWith({ issue: 12 });
    expect(output).toContain("# Tarea");
    expect(exitCodes).toEqual([0]);
  });
});

describe("agent-runner merged", () => {
  it("llama al handler con el PR e imprime el resultado", async () => {
    const { parse, handlers, output, exitCodes } = setup();

    await parse("merged", "--pr", "20");

    expect(handlers.merged).toHaveBeenCalledWith({ pr: 20 });
    expect(output.join("\n")).toContain('"closed"');
    expect(exitCodes).toEqual([0]);
  });

  it("rechaza --pr inválido", async () => {
    const { parse } = setup();

    await expect(parse("merged", "--pr", "x")).rejects.toThrow(/entero positivo/);
  });
});

describe("agent-runner review", () => {
  it("llama al handler con el PR y el sender e imprime el resultado", async () => {
    const { parse, handlers, output, exitCodes } = setup();

    await parse("review", "--pr", "13", "--sender", "edcilo");

    expect(handlers.review).toHaveBeenCalledWith({ pr: 13, sender: "edcilo" });
    expect(output.join("\n")).toContain('"queued"');
    expect(exitCodes).toEqual([0]);
  });

  it("exige --sender y un --pr válido", async () => {
    const { parse } = setup();

    await expect(parse("review", "--pr", "13")).rejects.toThrow(/--sender/);
    await expect(parse("review", "--pr", "x", "--sender", "edcilo")).rejects.toThrow(/entero positivo/);
  });
});

describe("agent-runner init", () => {
  it("pasa el repo y --dry-run al handler e imprime el resumen", async () => {
    const { parse, handlers, output, exitCodes } = setup();

    await parse("init", "edcilo/web", "--dry-run");

    expect(handlers.init).toHaveBeenCalledWith({ repo: "edcilo/web", dryRun: true, yes: false, answers: {} });
    expect(output).toContain("init edcilo/web");
    expect(exitCodes).toEqual([0]);
  });

  it("--language elige el idioma del repo (en o es)", async () => {
    const { parse, handlers } = setup();

    await parse("init", "acme/web", "--yes", "--language", "ES");

    expect(handlers.init).toHaveBeenCalledWith({ repo: "acme/web", dryRun: false, yes: true, answers: { language: "es" } });
    await expect(parse("init", "acme/web", "--language", "fr")).rejects.toThrow(/en o es/);
  });

  it("--workflows elige el repo de los workflows reutilizables (owner/name)", async () => {
    const { parse, handlers } = setup();

    await parse("init", "acme/web", "--yes", "--workflows", "acme/agent-runner");

    expect(handlers.init).toHaveBeenCalledWith({
      repo: "acme/web",
      dryRun: false,
      yes: true,
      answers: { workflowsRepo: "acme/agent-runner" },
    });
    await expect(parse("init", "acme/web", "--workflows", "agent-runner")).rejects.toThrow(/owner\/name/);
  });

  it("con la sesión de Docker caducada imprime el reporte, una anotación de error y termina con 1", async () => {
    const { parse, output, exitCodes } = setup({
      maintain: vi.fn().mockResolvedValue({
        dryRun: false,
        sandboxes: [],
        logs: [],
        workDirs: [],
        errors: [],
        dockerLogin: { error: "not signed in to Docker", issue: "created" },
      }),
    });

    await parse("maintain");

    expect(output.join("\n")).toContain('"dockerLogin"');
    expect(output).toContain(
      "ERR ::error title=Sesión de Docker caducada::Ejecuta `sbx login` en la terminal de la Mac del runner " +
        "(issue \"Iniciar sesión en Docker (`sbx login`)\").",
    );
    expect(exitCodes).toEqual([1]);
  });

  it("sin --dry-run aplica los cambios", async () => {
    const { parse, handlers } = setup();

    await parse("init", "edcilo/web");

    expect(handlers.init).toHaveBeenCalledWith({ repo: "edcilo/web", dryRun: false, yes: false, answers: {} });
  });

  it("pasa las respuestas de las opciones (listas separadas por comas)", async () => {
    const { parse, handlers } = setup();

    await parse("init", "edcilo/web", "-y", "--base", "develop", "--protected", "main, develop", "--allowlist", "a,b", "--image", "node:24-alpine");

    expect(handlers.init).toHaveBeenCalledWith({
      repo: "edcilo/web",
      dryRun: false,
      yes: true,
      answers: { base: "develop", protectedBranches: ["main", "develop"], allowlist: ["a", "b"], image: "node:24-alpine" },
    });
  });

  it("un repo rechazado (público) sale con 1", async () => {
    const { parse, exitCodes } = setup({ init: vi.fn().mockResolvedValue({ text: "es público", refused: true }) });

    await parse("init", "edcilo/web");

    expect(exitCodes).toEqual([1]);
  });

  it("rechaza un repo sin el formato owner/name", async () => {
    const { parse, handlers } = setup();

    await expect(parse("init", "web")).rejects.toThrow(/owner\/name/);
    expect(handlers.init).not.toHaveBeenCalled();
  });
});

describe("agent-runner doctor", () => {
  it("lanza la prueba del sandbox por defecto e imprime el reporte", async () => {
    const { parse, handlers, output, exitCodes } = setup();

    await parse("doctor", "edcilo/web");

    expect(handlers.doctor).toHaveBeenCalledWith({ repo: "edcilo/web", sandboxTest: true });
    expect(output.join("\n")).toContain("Todo listo.");
    expect(exitCodes).toEqual([0]);
  });

  it("--skip-sandbox omite la prueba; un problema sale con 1", async () => {
    const { parse, handlers, exitCodes } = setup({ doctor: vi.fn().mockResolvedValue({ text: "1 problema.", exitCode: 1 }) });

    await parse("doctor", "edcilo/web", "--skip-sandbox");

    expect(handlers.doctor).toHaveBeenCalledWith({ repo: "edcilo/web", sandboxTest: false });
    expect(exitCodes).toEqual([1]);
  });

  it("rechaza un repo sin el formato owner/name", async () => {
    const { parse, handlers } = setup();

    await expect(parse("doctor", "web")).rejects.toThrow(/owner\/name/);
    expect(handlers.doctor).not.toHaveBeenCalled();
  });

  it("sin repo revisa la Mac", async () => {
    const { parse, handlers } = setup();
    await parse("doctor");
    expect(handlers.doctor).toHaveBeenCalledWith({ repo: undefined, sandboxTest: true });
  });
});

describe("agent-runner sandbox check-token", () => {
  it("imprime cada paso y sale con 1 si alguno falla", async () => {
    const { parse, output, exitCodes } = setup({
      checkToken: vi.fn().mockResolvedValue({ text: "✗ Escritura (git push --dry-run): 403", ok: false }),
    });

    await parse("sandbox", "check-token");

    expect(output.join("\n")).toContain("403");
    expect(exitCodes).toEqual([1]);
  });
});

describe("agent-runner close", () => {
  it("llama al handler con el issue e imprime el resultado", async () => {
    const { parse, handlers, output, exitCodes } = setup();

    await parse("close", "--issue", "6");

    expect(handlers.close).toHaveBeenCalledWith({ issue: 6 });
    expect(output.join("\n")).toContain('"removed"');
    expect(exitCodes).toEqual([0]);
  });

  it("rechaza --issue inválido", async () => {
    const { parse } = setup();

    await expect(parse("close", "--issue", "x")).rejects.toThrow(/entero positivo/);
  });
});

describe("agent-runner recover", () => {
  it("llama al handler con el issue e imprime el resultado", async () => {
    const { parse, handlers, output, exitCodes } = setup();

    await parse("recover", "--issue", "6");

    expect(handlers.recover).toHaveBeenCalledWith({ issue: 6 });
    expect(output.join("\n")).toContain('"recovered"');
    expect(exitCodes).toEqual([0]);
  });
});

describe("agent-runner maintain", () => {
  it("pasa --dry-run e imprime el reporte", async () => {
    const { parse, handlers, output, exitCodes } = setup();

    await parse("maintain", "--dry-run");

    expect(handlers.maintain).toHaveBeenCalledWith({ dryRun: true });
    expect(output.join("\n")).toContain('"dryRun": true');
    expect(exitCodes).toEqual([0]);
  });

  it("sin --dry-run aplica los cambios", async () => {
    const { parse, handlers } = setup();

    await parse("maintain");

    expect(handlers.maintain).toHaveBeenCalledWith({ dryRun: false });
  });
});

describe("agent-runner status", () => {
  it("imprime el resumen legible", async () => {
    const { parse, output, exitCodes } = setup();

    await parse("status");

    expect(output.join("\n")).toContain("ready: #21");
    expect(exitCodes).toEqual([0]);
  });

  it("con --json imprime el reporte estructurado", async () => {
    const { parse, output } = setup();

    await parse("status", "--json");

    expect(JSON.parse(output.join("\n"))).toEqual({ issues: { ready: [21] } });
  });
});

describe("exitCodeFor", () => {
  it.each([
    [{ outcome: "succeeded" }, 0],
    [{ outcome: "skipped", reason: "not-ready" }, 0],
    [{ outcome: "failed", reason: "x" }, 1],
    [{ outcome: "invalid", missing: ["Contexto"] }, 1],
    [{ outcome: "refused", reason: "public-repo" }, 1],
  ] as [RunResult, number][])("%j → %i", (result, code) => {
    expect(exitCodeFor(result)).toBe(code);
  });
});

describe("agent-runner sandbox", () => {
  it("reset pasa --repo y --force al handler e imprime el resultado", async () => {
    const { parse, handlers, output, exitCodes } = setup();

    await parse("sandbox", "reset", "--repo", "edcilo/otro", "--force");

    expect(handlers.sandboxReset).toHaveBeenCalledWith({ repo: "edcilo/otro", force: true });
    expect(output.join("\n")).toContain('"removed": true');
    expect(exitCodes).toEqual([0]);
  });

  it("reset sin opciones no fuerza ni cambia de repositorio", async () => {
    const { parse, handlers } = setup();

    await parse("sandbox", "reset");

    expect(handlers.sandboxReset).toHaveBeenCalledWith({ force: false });
  });

  it("ls imprime la tabla", async () => {
    const { parse, output } = setup();

    await parse("sandbox", "ls");

    expect(output.join("\n")).toContain("agent-x  stopped");
  });

  it("un error de reset sale con 2", async () => {
    const { parse, output, exitCodes } = setup({
      sandboxReset: vi.fn().mockRejectedValue(new Error("Hay tareas en curso")),
    });

    await parse("sandbox", "reset");

    expect(exitCodes).toEqual([2]);
    expect(output.join("\n")).toContain("Hay tareas en curso");
  });
});

describe("agent-runner runner repath", () => {
  it("pasa --repo y --wait al handler, imprime y sale con 0", async () => {
    const { parse, handlers, output, exitCodes } = setup();

    await parse("runner", "repath", "--repo", "edcilo/web", "--wait");

    expect(handlers.runnerRepath).toHaveBeenCalledWith({ repo: "edcilo/web", wait: true });
    expect(output.join("\n")).toContain("24.21.0 → 24.24.0");
    expect(exitCodes).toEqual([0]);
  });

  it("sin opciones: todos los runners y sin esperar; si algo quedó pendiente sale con 1", async () => {
    const { parse, handlers, exitCodes } = setup({ runnerRepath: vi.fn().mockResolvedValue({ text: "! ocupado", ok: false }) });

    await parse("runner", "repath");

    expect(handlers.runnerRepath).toHaveBeenCalledWith({ wait: false });
    expect(exitCodes).toEqual([1]);
  });
});

describe("agent-runner progress", () => {
  it("imprime el progreso legible (últimas 20 líneas) y sale con 0", async () => {
    const { parse, handlers, output, exitCodes } = setup();

    await parse("progress", "--issue", "16");

    expect(handlers.progress).toHaveBeenCalledWith({ issue: 16 });
    const text = output.join("\n");
    expect(text).toContain("#16 · edcilo/web · en curso");
    expect(text).toContain("… 2 líneas anteriores");
    expect(text).toContain("Bash paso 22");
    expect(exitCodes).toEqual([0]);
  });

  it("--repo pasa al handler y --all muestra todas las líneas", async () => {
    const { parse, handlers, output } = setup();

    await parse("progress", "--issue", "16", "--repo", "edcilo/otro", "--all");

    expect(handlers.progress).toHaveBeenCalledWith({ issue: 16, repo: "edcilo/otro" });
    expect(output.join("\n")).toContain("Bash paso 1\n");
    expect(output.join("\n")).not.toContain("líneas anteriores");
  });

  it("--json imprime el reporte estructurado con todas las líneas", async () => {
    const { parse, output } = setup();

    await parse("progress", "--issue", "16", "--json");

    const json = JSON.parse(output.join("\n"));
    expect(json).toMatchObject({ repo: "edcilo/web", issue: 16, state: "running", turns: 1 });
    expect(json.lines).toHaveLength(22);
  });

  it("sin ejecuciones lo dice y sale con 1", async () => {
    const { parse, output, exitCodes } = setup({ progress: vi.fn().mockResolvedValue({ repo: "edcilo/web" }) });

    await parse("progress", "--issue", "999");

    expect(output).toEqual(["ERR No hay ejecuciones de #999 de edcilo/web en esta Mac."]);
    expect(exitCodes).toEqual([1]);
  });

  it("valida --repo y --issue (error de uso)", async () => {
    const { parse, handlers } = setup();

    await expect(parse("progress", "--issue", "16", "--repo", "malo")).rejects.toThrow();
    await expect(parse("progress", "--issue", "0")).rejects.toThrow();
    expect(handlers.progress).not.toHaveBeenCalled();
  });

  it("--follow vuelve a leer hasta que termina e imprime el resumen", async () => {
    const done: RunProgress = {
      ...progressRun,
      state: "finished",
      progress: {
        ...progressRun.progress,
        result: { ok: true, subtype: "success", numTurns: 2, durationMs: 1000, costUsd: 0.1, tokens: 2000 },
      },
    };
    const progress = vi
      .fn()
      .mockResolvedValueOnce({ repo: "edcilo/web", run: progressRun })
      .mockResolvedValueOnce({ repo: "edcilo/web", run: progressRun })
      .mockResolvedValue({ repo: "edcilo/web", run: done });
    const { parse, output, exitCodes } = setup({ progress });

    await parse("progress", "--issue", "16", "--repo", "edcilo/web", "--follow");

    expect(progress).toHaveBeenCalledTimes(3);
    expect(progress).toHaveBeenLastCalledWith({ issue: 16, repo: "edcilo/web" });
    expect(output).toContain("Siguiendo… (Ctrl+C para salir; la tarea sigue)");
    expect(output).toContain("#16 · edcilo/web · terminada ✅");
    expect(exitCodes).toEqual([0]);
  });

  it("--follow sin ejecuciones sale con 1, y no se combina con --json", async () => {
    const { parse, exitCodes } = setup({ progress: vi.fn().mockResolvedValue({ repo: "edcilo/web" }) });
    await parse("progress", "--issue", "999", "--follow");
    expect(exitCodes).toEqual([1]);

    const other = setup();
    await expect(other.parse("progress", "--issue", "16", "--follow", "--json")).rejects.toThrow();
    expect(other.handlers.progress).not.toHaveBeenCalled();
  });

  it("un error del handler (p. ej. sin repositorio) sale con 2", async () => {
    const { parse, output, exitCodes } = setup({
      progress: vi.fn().mockRejectedValue(new Error("Falta el repositorio")),
    });

    await parse("progress", "--issue", "16");

    expect(output.join("\n")).toContain("Falta el repositorio");
    expect(exitCodes).toEqual([2]);
  });
});
