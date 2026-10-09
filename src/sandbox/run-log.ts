import { mkdir, writeFile } from "node:fs/promises";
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
  /** Ejecución de Claude Code completa, sin recortar. */
  claude: { exitCode: number | null; timedOut: boolean; stdout: string; stderr: string };
}

export interface RunLog {
  /** Escribe el registro y devuelve su ruta. */
  write(record: RunRecord): Promise<string>;
}

export function createRunLog(dir: string): RunLog {
  return {
    async write(record) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const stamp = record.finishedAt.replace(/[:.]/g, "-");
      const path = join(dir, `issue-${record.issue}-${stamp}.json`);
      // Contiene la salida del agente (fragmentos del repositorio): solo para el usuario.
      await writeFile(path, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
      return path;
    },
  };
}
