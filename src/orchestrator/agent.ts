import type { Task } from "../github/task.js";
import type { AgentUsage } from "../sandbox/claude-output.js";
import type { FailureKind } from "../sandbox/failures.js";

export interface AgentInput {
  task: Task;
  /** Ruta absoluta del TASK.md generado para el agente. */
  taskFile: string;
  /** Rama destino de esta tarea; sin ella, la del repositorio (`pullRequest.base`). */
  base?: string;
}

export type AgentResult =
  | { status: "success"; prUrl?: string; draft?: boolean; summary?: string; usage?: AgentUsage }
  | {
      status: "failure";
      kind: FailureKind;
      reason: string;
      /** Qué hacer a continuación. */
      hint?: string;
      log?: string;
      usage?: AgentUsage;
      /** PR del agente, si lo abrió (p. ej. en borrador). */
      prUrl?: string;
      /** Rama del agente, si alcanzó a publicarla. */
      branchUrl?: string;
      /** Último progreso del agente (p. ej. tras un timeout). */
      progress?: string;
    };

export interface AgentRunner {
  run(input: AgentInput): Promise<AgentResult>;
}

/** Agente de la Fase 1: no ejecuta nada; devuelve el resultado indicado. */
export function createSimulatedAgent(outcome: "success" | "failure"): AgentRunner {
  return {
    async run() {
      return outcome === "success"
        ? { status: "success" }
        : { status: "failure", kind: "simulated", reason: "Fallo simulado (--simulate failure)" };
    },
  };
}
