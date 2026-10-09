import type { Task } from "../github/task.js";
import type { AgentUsage } from "../sandbox/claude-output.js";

export interface AgentInput {
  task: Task;
  /** Ruta absoluta del TASK.md generado para el agente. */
  taskFile: string;
}

export type AgentResult =
  | { status: "success"; prUrl?: string; draft?: boolean; summary?: string; usage?: AgentUsage }
  | { status: "failure"; reason: string; log?: string; usage?: AgentUsage };

export interface AgentRunner {
  run(input: AgentInput): Promise<AgentResult>;
}

/** Agente de la Fase 1: no ejecuta nada; devuelve el resultado indicado. */
export function createSimulatedAgent(outcome: "success" | "failure"): AgentRunner {
  return {
    async run() {
      return outcome === "success"
        ? { status: "success" }
        : { status: "failure", reason: "Fallo simulado (--simulate failure)" };
    },
  };
}
