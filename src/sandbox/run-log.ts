import { createWriteStream } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentResult } from "../orchestrator/agent.js";

/** Registro completo de una ejecución del agente, para depurar. */
export interface RunRecord {
  issue: number;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  model: string;
  sandbox: string;
  /** SHA de la rama base al empezar (copia espejo). */
  mirrorSha: string;
  /** Resultado final, ya clasificado (incluye el consumo). */
  result: AgentResult;
  /** Ejecución de Claude Code; los eventos completos están en `eventsFile`. */
  claude: { exitCode: number | null; timedOut: boolean; stderr: string; events: number; eventsFile?: string };
}

export interface EventsLog {
  path: string;
  write(chunk: string): void;
  close(): Promise<void>;
}

export interface RunLog {
  /** Escribe el registro y devuelve su ruta. */
  write(record: RunRecord): Promise<string>;
  /** Abre `issue-<n>-<inicio>.events.jsonl` para escribir los eventos a medida que llegan. */
  openEvents(issue: number, startedAt: string): Promise<EventsLog>;
}

export function createRunLog(dir: string): RunLog {
  return {
    async write(record) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const path = join(dir, `issue-${record.issue}-${stamp(record.finishedAt)}.json`);
      // Contiene la salida del agente (fragmentos del repositorio): solo para el usuario.
      await writeFile(path, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
      return path;
    },
    async openEvents(issue, startedAt) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const path = join(dir, `issue-${issue}-${stamp(startedAt)}.events.jsonl`);
      const stream = createWriteStream(path, { flags: "a", mode: 0o600 });
      return {
        path,
        write: (chunk) => void stream.write(chunk),
        close: () => new Promise((resolve) => stream.end(resolve)),
      };
    },
  };
}

/** Los `limit` registros más recientes (por `finishedAt`); ignora eventos y archivos ilegibles. */
export async function readRecentRuns(dir: string, limit: number): Promise<RunRecord[]> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const records = await Promise.all(
    names
      .filter((name) => /^issue-\d+-.+\.json$/.test(name))
      .map(async (name) => {
        try {
          const record = JSON.parse(await readFile(join(dir, name), "utf8")) as RunRecord;
          return typeof record.finishedAt === "string" && record.result ? [record] : [];
        } catch {
          return [];
        }
      }),
  );
  return records
    .flat()
    .sort((a, b) => b.finishedAt.localeCompare(a.finishedAt))
    .slice(0, limit);
}

/** La fecha ISO tal como va en el nombre de los archivos (sin `:` ni `.`). */
export function stamp(iso: string): string {
  return iso.replace(/[:.]/g, "-");
}
