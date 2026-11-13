import { describe, expect, it, vi } from "vitest";
import { followRunProgress } from "../../src/sandbox/follow-progress.js";
import type { ProgressLine } from "../../src/sandbox/progress.js";
import type { RunRecord } from "../../src/sandbox/run-log.js";
import type { RunProgress } from "../../src/sandbox/run-progress.js";

const REPO = "edcilo/agent-runner-e2e";
const FILE = "/logs/issue-16-2026-10-29T12-53-49-981Z.events.jsonl";

const tool = (second: number, text: string, failed = false): ProgressLine => ({
  at: `2026-10-29T12:54:${String(second).padStart(2, "0")}.000Z`,
  kind: "tool",
  text,
  ...(failed ? { failed } : {}),
});

function running(lines: ProgressLine[], extra: Partial<RunProgress> = {}): RunProgress {
  return {
    issue: 16,
    state: "running",
    eventsFile: FILE,
    startedAt: "2026-10-29T12:53:49.981Z",
    slotSince: "2026-10-29T12:53:45.000Z",
    progress: { model: "claude-opus-5-5", turns: lines.length, tokens: 1000 * lines.length, lines },
    ...extra,
  };
}

const result = { ok: true, subtype: "success", numTurns: 3, durationMs: 50_000, costUsd: 0.2, tokens: 9000 };

const record = {
  issue: 16,
  startedAt: "2026-10-29T12:53:49.981Z",
  finishedAt: "2026-10-29T12:54:49.768Z",
  durationMs: 60_000,
  result: { status: "success", prUrl: `https://github.com/${REPO}/pull/17` },
} as unknown as RunRecord;

function finished(lines: ProgressLine[], withSlot = false): RunProgress {
  const { slotSince: _slotSince, ...base } = running(lines);
  return {
    ...base,
    state: "finished",
    ...(withSlot ? { slotSince: "2026-10-29T12:53:45.000Z" } : { record, prUrl: `https://github.com/${REPO}/pull/17` }),
    progress: { ...base.progress, result },
  };
}

/** Devuelve las lecturas en orden; la última se repite. */
function setup(initial: RunProgress, reads: (RunProgress | undefined)[]) {
  const output: string[] = [];
  let index = 0;
  const deps = {
    read: vi.fn(async () => reads[Math.min(index++, reads.length - 1)]),
    sleep: vi.fn(async () => undefined),
    print: (line: string) => void output.push(line),
    now: () => Date.parse("2026-10-29T12:55:00.000Z"),
  };
  const follow = () => followRunProgress(deps, initial, { repo: REPO });
  return { deps, output, follow };
}

describe("followRunProgress", () => {
  it("si ya terminó, imprime el progreso completo y sale sin sondear", async () => {
    const { deps, output, follow } = setup(finished([tool(1, "Bash uno")]), []);

    await follow();

    expect(deps.sleep).not.toHaveBeenCalled();
    expect(output.join("\n")).toContain(`#16 · ${REPO} · terminada ✅`);
    expect(output.join("\n")).toContain("12:54:01  🔧 Bash uno");
    expect(output.join("\n")).not.toContain("Siguiendo");
  });

  it("en curso: muestra lo existente, agrega solo lo nuevo cada segundo y cierra con el resumen", async () => {
    const one = [tool(1, "Bash uno")];
    const two = [...one, tool(2, "Edit `a.ts`")];
    const three = [...two, tool(3, "Bash tres")];
    const { deps, output, follow } = setup(running(one), [running(two), running(two), finished(three)]);

    await follow();

    expect(deps.sleep).toHaveBeenCalledWith(1000);
    expect(deps.sleep).toHaveBeenCalledTimes(3);
    expect(output).toEqual([
      `#16 · ${REPO} · en curso`,
      "Modelo claude-opus-5-5 · inicio 2026-10-29 12:53:49Z · lleva 1 min 10 s",
      "1 turno · ≈ 1.0 k tokens (el costo se sabe al terminar)",
      `Log: ${FILE}`,
      "",
      "12:54:01  🔧 Bash uno",
      "Siguiendo… (Ctrl+C para salir; la tarea sigue)",
      "12:54:02  🔧 Edit `a.ts`",
      "12:54:03  🔧 Bash tres",
      "",
      `#16 · ${REPO} · terminada ✅`,
      "Modelo claude-opus-5-5 · inicio 2026-10-29 12:53:49Z · duró 1 min 0 s",
      "3 turnos · 9.0 k tokens · ≈ $0.20 USD",
      `PR: https://github.com/${REPO}/pull/17`,
    ]);
  });

  it("si una acción ya mostrada termina en error, lo avisa", async () => {
    const { output, follow } = setup(running([tool(1, "Bash uno")]), [finished([tool(1, "Bash uno", true), tool(2, "Bash dos")])]);

    await follow();

    expect(output).toContain("12:54:01  ✗ falló: Bash uno");
    expect(output).toContain("12:54:02  🔧 Bash dos");
  });

  it("con el resultado de Claude Code pero sin el registro final, espera al orquestador para mostrar el PR", async () => {
    const lines = [tool(1, "Bash uno")];
    const { deps, output, follow } = setup(running(lines), [finished(lines, true), finished(lines, true), finished(lines)]);

    await follow();

    expect(deps.read).toHaveBeenCalledTimes(3);
    expect(output.filter((line) => line.startsWith("Claude Code terminó"))).toEqual([
      "Claude Code terminó; el orquestador revisa el resultado…",
    ]);
    expect(output.at(-1)).toBe(`PR: https://github.com/${REPO}/pull/17`);
  });

  it("si deja su lugar sin terminar, cierra como interrumpida", async () => {
    const lines = [tool(1, "Bash uno")];
    const { slotSince: _slotSince, ...rest } = running(lines);
    const { output, follow } = setup(running(lines), [{ ...rest, state: "interrupted" }]);

    await follow();

    expect(output).toContain(`#16 · ${REPO} · interrumpida (no terminó y ya no ocupa un lugar)`);
  });

  it("preparando: espera a que el agente empiece y sigue el log nuevo desde el principio", async () => {
    const starting: RunProgress = {
      issue: 16,
      state: "starting",
      slotSince: "2026-10-29T12:53:45.000Z",
      progress: { turns: 0, tokens: 0, lines: [] },
    };
    const { output, follow } = setup(starting, [
      starting,
      running([]),
      running([tool(1, "Bash uno")]),
      finished([tool(1, "Bash uno")]),
    ]);

    await follow();

    expect(output.slice(0, 3)).toEqual([
      `#16 · ${REPO} · preparando (ocupa un lugar desde 12:53:45Z)`,
      "Sincroniza el repositorio y prepara el sandbox; el agente todavía no empieza.",
      "Siguiendo… (Ctrl+C para salir; la tarea sigue)",
    ]);
    expect(output.slice(3, 6)).toEqual(["", "▶ El agente empezó (modelo claude-opus-5-5)", `Log: ${FILE}`]);
    expect(output).toContain("12:54:01  🔧 Bash uno");
    expect(output.filter((line) => line.startsWith("▶"))).toHaveLength(1);
  });

  describe("la preparación termina sin que el agente empiece (falla o se cancela antes de abrir el log)", () => {
    const starting: RunProgress = {
      issue: 22,
      state: "starting",
      slotSince: "2026-11-13T16:43:44.000Z",
      progress: { turns: 0, tokens: 0, lines: [] },
    };
    const PREP_FAILED =
      "La tarea dejó su lugar sin que el agente empezara: falló o se canceló durante la preparación " +
      "(sincronizar el repo o crear el sandbox). El motivo está en el comentario del issue.";

    it("sin ejecuciones anteriores: lo explica en lugar de decir que se borraron los logs", async () => {
      const { output, follow } = setup(starting, [starting, undefined]);

      await follow();

      expect(output.at(-1)).toBe(PREP_FAILED);
      expect(output.join("\n")).not.toContain("se borraron");
    });

    it("con una ejecución anterior del issue: no la confunde con la nueva", async () => {
      // Al soltarse el lugar, la más reciente vuelve a ser la anterior (iniciada antes de tomar el lugar).
      const previous = { ...finished([tool(1, "Bash vieja")]), issue: 22, startedAt: "2026-11-13T10:00:00.000Z" };
      const { output, follow } = setup(starting, [starting, previous]);

      await follow();

      expect(output.at(-1)).toBe(PREP_FAILED);
      expect(output.join("\n")).not.toContain("▶");
      expect(output.join("\n")).not.toContain("Bash vieja");
    });
  });

  it("si la ejecución desaparece (logs borrados), lo dice y termina", async () => {
    const { output, follow } = setup(running([tool(1, "Bash uno")]), [undefined]);

    await follow();

    expect(output.at(-1)).toBe("La ejecución ya no aparece en esta Mac (¿se borraron sus logs?).");
  });

  it("--all muestra todas las líneas existentes al empezar", async () => {
    const many = Array.from({ length: 25 }, (_, i) => tool(i, `Bash paso ${i + 1}`));
    const output: string[] = [];
    await followRunProgress(
      { read: async () => finished(many), sleep: async () => undefined, print: (l) => void output.push(l), now: () => 0 },
      running(many),
      { repo: REPO, all: true },
    );
    expect(output).toContain("12:54:00  🔧 Bash paso 1");
    expect(output.join("\n")).not.toContain("líneas anteriores");
  });
});
