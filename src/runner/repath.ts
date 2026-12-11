import { dirname } from "node:path";
import { MIN_NODE_MAJOR } from "../doctor/checks.js";
import { installCommand } from "../version.js";
import { runnerMessages as msg } from "./messages.js";

/**
 * `agent-runner runner repath`: después de cambiar de versión de Node, escribe el PATH de esta terminal en
 * el `.path` de cada runner y reinicia su servicio de launchd (`runsvc.sh` lo lee al arrancar). No toca un
 * runner con un job en curso: lo omite o, con `--wait`, espera a que termine (D6, Fase 12).
 */

export interface RepathDeps {
  /** Repos con runner en esta Mac (o solo el de `--repo`). */
  repos(): Promise<string[]>;
  /** Contenido de `.path`; undefined si no existe. */
  readPath(repo: string): Promise<string | undefined>;
  writePath(repo: string, text: string): Promise<void>;
  /** Algún runner del repo en GitHub tiene un job en curso. */
  busy(repo: string): Promise<boolean>;
  /** `./svc.sh stop` y `./svc.sh start`; lanza si falla. */
  restart(repo: string): Promise<void>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

export interface RepathOptions {
  /** El PATH de esta terminal. */
  path: string;
  wait: boolean;
  waitMs: number;
  pollMs: number;
}

export interface RepathResult {
  repo: string;
  status: "updated" | "current" | "busy" | "error";
  from?: string;
  to?: string;
  detail?: string;
}

/** Versión del primer node de nvm del PATH (`…/node/vX.Y.Z/bin`), para mostrarla. */
export function nodeOfPath(path: string): string | undefined {
  for (const dir of path.split(":")) {
    const match = /\/node\/v(\d+\.\d+\.\d+)\/bin\/?$/.exec(dir.trim());
    if (match) return match[1];
  }
  return undefined;
}

/** Espera a que el repo no tenga jobs en curso; false si sigue ocupado (sin `--wait`, o al agotar el tiempo). */
async function waitIdle(deps: RepathDeps, repo: string, options: RepathOptions): Promise<boolean> {
  const deadline = deps.now() + options.waitMs;
  for (;;) {
    if (!(await deps.busy(repo))) return true;
    if (!options.wait || deps.now() >= deadline) return false;
    await deps.sleep(options.pollMs);
  }
}

export async function repathRunners(deps: RepathDeps, options: RepathOptions): Promise<RepathResult[]> {
  const to = nodeOfPath(options.path);
  const results: RepathResult[] = [];
  for (const repo of await deps.repos()) {
    try {
      const current = await deps.readPath(repo);
      if (current === undefined) {
        results.push({ repo, status: "error", detail: msg().noPath(`~/.agent-runner/${repo}/runner/.path`) });
        continue;
      }
      if (current.trim() === options.path.trim()) {
        results.push({ repo, status: "current", ...(to ? { to } : {}) });
        continue;
      }
      if (!(await waitIdle(deps, repo, options))) {
        results.push({ repo, status: "busy" });
        continue;
      }
      await deps.writePath(repo, `${options.path.trim()}\n`);
      await deps.restart(repo);
      const from = nodeOfPath(current);
      results.push({ repo, status: "updated", ...(from ? { from } : {}), ...(to ? { to } : {}) });
    } catch (error) {
      results.push({ repo, status: "error", detail: (error as Error).message });
    }
  }
  return results;
}

export interface RepathPreflightInput {
  /** Node que ejecuta este comando (versión y ruta real). */
  nodeVersion: string;
  execNode: string;
  /** El primer node del PATH (ruta y ruta real); undefined si no hay. */
  pathNode: { path: string; real: string } | undefined;
  /** El primer agent-runner del PATH. */
  pathCli: string | undefined;
  /** Herramientas del flujo que el PATH no encuentra. */
  missingBins: string[];
  version: string;
  /** El PATH que se escribiría en los runners. */
  path: string;
}

/** Directorios que npm agrega al PATH al ejecutar con npx o un script (no deben llegar a los runners). */
const NPM_ENTRY = /\/node_modules\/\.bin\/?$|\/node-gyp-bin\/?$/;

/** Problemas que impiden usar el PATH de esta terminal para los runners; vacío si se puede. */
export function repathPreflight(input: RepathPreflightInput): string[] {
  const m = msg();
  const problems: string[] = [];
  if (Number(input.nodeVersion.split(".")[0]) < MIN_NODE_MAJOR) problems.push(m.nodeTooOld(input.nodeVersion, MIN_NODE_MAJOR));
  if (input.pathNode?.real !== input.execNode) problems.push(m.otherNode(input.pathNode?.path, input.execNode));
  if (!input.pathCli || !input.pathNode || dirname(input.pathCli) !== dirname(input.pathNode.path)) {
    problems.push(m.cliElsewhere(installCommand(input.version)));
  }
  if (input.missingBins.length > 0) problems.push(m.missingBins(input.missingBins.join(", ")));
  const npm = input.path.split(":").filter((entry) => NPM_ENTRY.test(entry));
  if (npm.length > 0) problems.push(m.npmPath(npm.join(", ")));
  return problems;
}

export function formatRepath(results: readonly RepathResult[]): string {
  const m = msg();
  if (results.length === 0) return m.none;
  const lines = results.map((r) => {
    switch (r.status) {
      case "updated":
        return m.updated(r.repo, r.from ?? m.unknownNode, r.to ?? m.unknownNode);
      case "current":
        return m.current(r.repo, r.to ?? m.unknownNode);
      case "busy":
        return m.busy(r.repo);
      case "error":
        return m.error(r.repo, r.detail ?? "");
    }
  });
  const done = results.filter((r) => r.status === "updated" || r.status === "current").length;
  return [...lines, "", m.summary(done, results.length)].join("\n");
}
