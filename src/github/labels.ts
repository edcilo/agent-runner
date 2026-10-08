import type { Octokit } from "octokit";
import type { Config } from "../config/config.js";
import type { RepoRef } from "./issues.js";

/** Estados del flujo representados por etiquetas mutuamente excluyentes. */
export type AgentState = "ready" | "working" | "review" | "failed";

const AGENT_STATES: readonly AgentState[] = ["ready", "working", "review", "failed"];

export interface LabelGateway {
  addLabels(number: number, labels: string[]): Promise<void>;
  removeLabel(number: number, label: string): Promise<void>;
}

export function createLabelGateway(octokit: Octokit, { owner, repo }: RepoRef): LabelGateway {
  return {
    async addLabels(number, labels) {
      await octokit.rest.issues.addLabels({ owner, repo, issue_number: number, labels });
    },
    async removeLabel(number, label) {
      try {
        await octokit.rest.issues.removeLabel({ owner, repo, issue_number: number, name: label });
      } catch (error) {
        // Si la etiqueta ya no está, el resultado deseado ya se cumple.
        if ((error as { status?: number }).status !== 404) throw error;
      }
    },
  };
}

/** Calcula los cambios para que el issue quede exactamente con la etiqueta del estado destino. */
export function planAgentState(
  current: readonly string[],
  target: AgentState,
  labels: Config["labels"],
): { add: string[]; remove: string[] } {
  const targetLabel = labels[target];
  return {
    add: current.includes(targetLabel) ? [] : [targetLabel],
    remove: AGENT_STATES.map((state) => labels[state]).filter(
      (label) => label !== targetLabel && current.includes(label),
    ),
  };
}

/**
 * Aplica el estado destino. Agrega antes de quitar: si algo falla a mitad,
 * el issue queda con dos estados (detectable) en lugar de ninguno.
 * Devuelve las etiquetas resultantes.
 */
export async function applyAgentState(
  gateway: LabelGateway,
  number: number,
  current: readonly string[],
  target: AgentState,
  labels: Config["labels"],
): Promise<string[]> {
  const { add, remove } = planAgentState(current, target, labels);
  if (add.length > 0) await gateway.addLabels(number, add);
  for (const label of remove) await gateway.removeLabel(number, label);
  return [...current.filter((label) => !remove.includes(label)), ...add];
}

/** Agrega una etiqueta independiente del estado (p. ej. `agent:changed`). */
export async function setFlag(
  gateway: LabelGateway,
  number: number,
  current: readonly string[],
  flag: string,
): Promise<string[]> {
  if (current.includes(flag)) return [...current];
  await gateway.addLabels(number, [flag]);
  return [...current, flag];
}

/** Quita una etiqueta independiente del estado (p. ej. `agent:changed`). */
export async function clearFlag(
  gateway: LabelGateway,
  number: number,
  current: readonly string[],
  flag: string,
): Promise<string[]> {
  if (!current.includes(flag)) return [...current];
  await gateway.removeLabel(number, flag);
  return current.filter((label) => label !== flag);
}
