import { localized } from "../i18n/index.js";

/** Mensajes de `agent-runner runner repath`. */

const es = {
  updated: (repo: string, from: string, to: string) => `✓ ${repo}: Node ${from} → ${to}, servicio reiniciado`,
  current: (repo: string, node: string) => `✓ ${repo}: ya usa Node ${node}`,
  busy: (repo: string) => `! ${repo}: tiene un job en curso; no se tocó (vuelve a ejecutarlo al terminar, o usa --wait)`,
  error: (repo: string, detail: string) => `✗ ${repo}: ${detail}`,
  unknownNode: "?",
  noPath: (file: string) => `no existe ${file}: el runner no está bien instalado (agent-runner doctor owner/name)`,
  summary: (done: number, total: number) => `${done} de ${total} runner(s) con el PATH de esta terminal.`,
  none: "No hay runners en esta Mac (~/.agent-runner/<owner>/<repo>/runner).",
  refused: "No se cambió ningún runner:",
  nodeTooOld: (node: string, min: number) => `esta terminal usa Node ${node}; agent-runner necesita ${min} o más`,
  otherNode: (path: string | undefined, exec: string) =>
    `el node del PATH (${path ?? "ninguno"}) no es el que ejecuta este comando (${exec}); ejecútalo como agent-runner, no con npx ni con otra ruta`,
  cliElsewhere: (install: string) => `agent-runner no está instalado en este Node: ${install}`,
  missingBins: (bins: string) => `el PATH de esta terminal no encuentra: ${bins}`,
  npmPath: (entries: string) =>
    `el PATH tiene directorios que agrega npm (${entries}); ejecútalo como agent-runner, no con npx ni desde un script de npm`,
};

const en: typeof es = {
  updated: (repo, from, to) => `✓ ${repo}: Node ${from} → ${to}, service restarted`,
  current: (repo, node) => `✓ ${repo}: already on Node ${node}`,
  busy: (repo) => `! ${repo}: has a job in progress; left untouched (run it again once it's done, or use --wait)`,
  error: (repo, detail) => `✗ ${repo}: ${detail}`,
  unknownNode: "?",
  noPath: (file) => `${file} doesn't exist: the runner isn't installed properly (agent-runner doctor owner/name)`,
  summary: (done, total) => `${done} of ${total} runner(s) on this terminal's PATH.`,
  none: "There are no runners on this Mac (~/.agent-runner/<owner>/<repo>/runner).",
  refused: "No runner was changed:",
  nodeTooOld: (node, min) => `this terminal uses Node ${node}; agent-runner needs ${min} or later`,
  otherNode: (path, exec) =>
    `the PATH's node (${path ?? "none"}) isn't the one running this command (${exec}); run it as agent-runner, not with npx or another path`,
  cliElsewhere: (install) => `agent-runner isn't installed in this Node: ${install}`,
  missingBins: (bins) => `this terminal's PATH doesn't find: ${bins}`,
  npmPath: (entries) => `the PATH has directories added by npm (${entries}); run it as agent-runner, not with npx or from an npm script`,
};

export const runnerMessages = localized({ es, en });
