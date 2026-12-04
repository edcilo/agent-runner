import { readFileSync } from "node:fs";

/** Versión del paquete, leída de `package.json` (junto a `src/` y a `dist/`). */
export const VERSION = (
  JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }
).version;

/** Repo del paquete: instalador y, por defecto, los workflows reutilizables. */
export const PACKAGE_REPO = "edcilo/agent-runner";

/** Repo de los workflows reutilizables si `.github/agent-runner.yml` no indica otro (`workflows.repo`). */
export const DEFAULT_WORKFLOWS_REPO = PACKAGE_REPO;

/** Tag mayor móvil con el que los repos llaman a los workflows reutilizables: `v0`, `v1`… */
export const workflowsRef = (version: string) => `v${version.split(".")[0]}`;

/** Tag de los workflows que corresponde a este CLI. */
export const WORKFLOWS_REF = workflowsRef(VERSION);

/**
 * Descarga `scripts/install.sh` del repo privado con `gh` y lo ejecuta con la versión indicada. Se
 * descarga a un archivo antes de ejecutarlo: con `gh api … | sh`, una descarga fallida deja a `sh`
 * sin nada que ejecutar y sale con 0 sin instalar.
 */
export const installCommand = (version: string) =>
  `f=$(mktemp) && gh api repos/${PACKAGE_REPO}/contents/scripts/install.sh -H 'Accept: application/vnd.github.raw' > "$f" && sh "$f" ${version}`;
const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

/** Negativo si `a` es anterior a `b`, 0 si son iguales, positivo si es posterior (solo `X.Y.Z`). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * El workflow reutilizable y el CLI de la Mac se actualizan por separado: el workflow pasa
 * `--requires <versión>` y, si el CLI instalado es más viejo, se explica cómo actualizarlo.
 */
export function requiredVersionProblem(installed: string, required: string): string | undefined {
  if (!SEMVER.test(required)) return `--requires: versión inválida ${JSON.stringify(required)} (se espera X.Y.Z)`;
  if (compareVersions(installed, required) >= 0) return undefined;
  return (
    `Este workflow requiere agent-runner ${required} o posterior, pero la Mac tiene ${installed}.\n` +
    `Actualiza el CLI en la Mac:\n  ${installCommand(required)}`
  );
}
