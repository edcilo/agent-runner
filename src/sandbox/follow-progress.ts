import { formatLine, formatRunHeader, formatRunLines, formatRunProgress, type RunProgress } from "./run-progress.js";

export interface FollowDeps {
  /** Vuelve a leer la ejecución más reciente del issue (como `readRunProgress`). */
  read(): Promise<RunProgress | undefined>;
  sleep(ms: number): Promise<void>;
  print(line: string): void;
  now(): number;
}

export interface FollowOptions {
  repo: string;
  all?: boolean;
  pollMs?: number;
}

const PREP_FAILED =
  "La tarea dejó su lugar sin que el agente empezara: falló o se canceló durante la preparación " +
  "(sincronizar el repo o crear el sandbox). El motivo está en el comentario del issue.";

/** Cada cuánto se vuelve a leer el log (D6). */
export const FOLLOW_POLL_MS = 1000;

/**
 * `progress --follow` (Fase 10, D6): muestra lo existente y, cada segundo, solo las líneas nuevas,
 * hasta que la ejecución termina o deja su lugar; entonces imprime el resumen. Solo lee: salir con
 * Ctrl+C no afecta a la tarea.
 */
export async function followRunProgress(deps: FollowDeps, initial: RunProgress, options: FollowOptions): Promise<void> {
  const { repo, all = false, pollMs = FOLLOW_POLL_MS } = options;
  const { print } = deps;

  if (isDone(initial)) {
    print(formatRunProgress(initial, { repo, now: deps.now(), all }));
    return;
  }

  formatRunHeader(initial, { repo, now: deps.now() }).forEach(print);
  let file = initial.eventsFile;
  let printed = 0;
  let failed = new Set<number>();
  if (file) {
    print(`Log: ${file}`);
    print("");
    formatRunLines(initial.progress.lines, all).forEach(print);
    printed = initial.progress.lines.length;
    failed = failedIndexes(initial);
  }
  print("Siguiendo… (Ctrl+C para salir; la tarea sigue)");

  // El lugar se toma antes de abrir el log: uno iniciado antes es de una ejecución anterior.
  const since = initial.slotSince;
  const isPrevious = (run: RunProgress) => since !== undefined && run.startedAt !== undefined && run.startedAt < since;

  let waitingRecord = false;
  for (;;) {
    await deps.sleep(pollMs);
    const run = await deps.read();
    // Esperando a que el agente empiece: dejó el lugar sin abrir un log nuevo.
    if (file === undefined && (!run || (run.state !== "starting" && isPrevious(run)))) {
      print("");
      print(PREP_FAILED);
      return;
    }
    if (!run) {
      print("La ejecución ya no aparece en esta Mac (¿se borraron sus logs?).");
      return;
    }

    // Una ejecución que estaba preparándose abre su log: se sigue desde el principio.
    if (run.eventsFile && run.eventsFile !== file && run.state !== "starting") {
      file = run.eventsFile;
      printed = 0;
      failed = new Set();
      print("");
      print(`▶ El agente empezó${run.progress.model ? ` (modelo ${run.progress.model})` : ""}`);
      print(`Log: ${file}`);
    }

    if (file === run.eventsFile) {
      const { lines } = run.progress;
      lines.slice(0, printed).forEach((line, index) => {
        if (line.failed && !failed.has(index)) print(`${line.at?.slice(11, 19) ?? "--:--:--"}  ✗ falló: ${line.text}`);
      });
      lines.slice(printed).forEach((line) => print(formatLine(line)));
      printed = lines.length;
      failed = failedIndexes(run);
    }

    if (isDone(run)) {
      print("");
      formatRunHeader(run, { repo, now: deps.now() }).forEach(print);
      return;
    }
    if (run.state === "finished" && !waitingRecord) {
      waitingRecord = true;
      print("Claude Code terminó; el orquestador revisa el resultado…");
    }
  }
}

/**
 * Terminó del todo: interrumpida, o terminada con su registro final (que trae el PR) o sin lugar
 * (el registro se escribe antes de soltar el lugar; si no está, no va a llegar).
 */
function isDone(run: RunProgress): boolean {
  return run.state === "interrupted" || (run.state === "finished" && (run.record !== undefined || !run.slotSince));
}

function failedIndexes(run: RunProgress): Set<number> {
  return new Set(run.progress.lines.flatMap((line, index) => (line.failed ? [index] : [])));
}
