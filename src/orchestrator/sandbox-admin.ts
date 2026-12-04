import type { SandboxMeta, SandboxState } from "../sandbox/lifecycle.js";
import type { SbxClient } from "../sandbox/sbx.js";
import { cliMessages } from "../messages.js";

export interface ResetDeps {
  sandboxName: string;
  sbx: Pick<SbxClient, "list" | "remove">;
  sandboxState: SandboxState;
  /** Issues en `agent:working`: con alguno, el sandbox puede estar en uso. */
  workingIssues(): Promise<number[]>;
  log(message: string): void;
}

/** `agent-runner sandbox reset`: borra el sandbox del repositorio; la próxima tarea lo crea de nuevo. */
export async function resetSandbox(
  deps: ResetDeps,
  { force }: { force: boolean },
): Promise<{ sandbox: string; removed: boolean }> {
  const sandbox = deps.sandboxName;
  const working = await deps.workingIssues();
  if (working.length > 0 && !force) {
    throw new Error(
      `Hay tareas en curso (${working.map((n) => `#${n}`).join(", ")}) que pueden estar usando ${sandbox}. ` +
        "Espera a que terminen o usa --force.",
    );
  }
  const removed = (await deps.sbx.list()).includes(sandbox);
  if (removed) await deps.sbx.remove(sandbox);
  await deps.sandboxState.remove();
  deps.log(removed ? `sandbox ${sandbox} eliminado` : `no existe el sandbox ${sandbox}`);
  return { sandbox, removed };
}

export interface SandboxRow {
  sandbox: string;
  status: string;
  repo?: string;
  createdAt?: string;
  ageDays?: number;
}

export interface ListDeps {
  sbx: Pick<SbxClient, "listDetailed">;
  /** Metadatos de cada repositorio con datos en la Mac. */
  states(): Promise<{ repo: string; sandbox: string; meta: SandboxMeta | undefined }[]>;
  now(): number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** `agent-runner sandbox ls`: los sandboxes del agente (`agent-*`) con su repositorio y antigüedad. */
export async function listSandboxes(deps: ListDeps): Promise<SandboxRow[]> {
  const states = await deps.states();
  return (await deps.sbx.listDetailed())
    .filter(({ name }) => name.startsWith("agent-"))
    .map(({ name, status }) => {
      const state = states.find((entry) => entry.sandbox === name);
      const createdAt = state?.meta?.createdAt;
      return {
        sandbox: name,
        status,
        ...(state ? { repo: state.repo } : {}),
        ...(createdAt
          ? { createdAt, ageDays: Math.floor((deps.now() - Date.parse(createdAt)) / DAY_MS) }
          : {}),
      };
    });
}

export function formatSandboxList(rows: SandboxRow[]): string {
  const m = cliMessages().sandbox;
  if (rows.length === 0) return m.none;
  const table = [
    m.columns,
    ...rows.map((row) => [
      row.sandbox,
      row.status,
      row.repo ?? "—",
      row.createdAt?.slice(0, 16).replace("T", " ") ?? "—",
      row.ageDays === undefined ? "—" : cliMessages().status.days(row.ageDays),
    ]),
  ];
  const widths = table[0]!.map((_, i) => Math.max(...table.map((cells) => cells[i]!.length)));
  return table.map((cells) => cells.map((cell, i) => cell.padEnd(widths[i]!)).join("  ").trimEnd()).join("\n");
}
