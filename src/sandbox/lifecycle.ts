import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { repoMessages } from "../orchestrator/messages.js";

/** Metadatos del sandbox del repositorio, guardados en la Mac (`<repo>/sandbox.json`). */
export interface SandboxMeta {
  createdAt: string;
  /** Plantilla propia con la que se creó; sin ella, la imagen estándar. */
  template?: string;
  /** `static`: creado con `--static-mcp none`. Sin la marca, es anterior y tiene MCP dinámico. */
  mcp?: "static";
}

export interface SandboxState {
  read(): Promise<SandboxMeta | undefined>;
  write(meta: SandboxMeta): Promise<void>;
  remove(): Promise<void>;
}

/** Código de salida del reinicio cuando el disco del sandbox está casi lleno. */
export const DISK_FULL_EXIT = 3;
/** Uso del disco del sandbox (%) a partir del cual se recrea. */
const DISK_FULL_PERCENT = 85;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Motivo para recrear el sandbox en lugar de reutilizarlo; undefined si se puede reutilizar. */
export function recreateReason(
  meta: SandboxMeta | undefined,
  { now, maxAgeDays, template }: { now: number; maxAgeDays: number; template?: string | undefined },
): string | undefined {
  const createdAt = meta ? Date.parse(meta.createdAt) : Number.NaN;
  const m = repoMessages().sandbox;
  if (!meta || Number.isNaN(createdAt)) return m.noMeta;
  const ageDays = Math.floor((now - createdAt) / DAY_MS);
  if (ageDays >= maxAgeDays) return m.tooOld(ageDays, maxAgeDays);
  // En modo dinámico el agente puede agregar con `mcp-add` cualquier servidor registrado en la Mac.
  if (meta.mcp !== "static") return m.mcpDynamic;
  if ((meta.template ?? "") !== (template ?? "")) {
    return m.templateChanged(meta.template ?? m.standard, template ?? m.standard);
  }
  return undefined;
}

/**
 * Deja un sandbox reutilizado como recién creado, sin perder lo ignorado por git (`node_modules`)
 * ni las imágenes de su Docker. El workspace ($1) y la rama base ($2) son argumentos, nunca código.
 */
const RESET_SCRIPT = `set -e
cd "$1"
docker ps -aq | xargs -r docker rm -f >/dev/null 2>&1 || true
sudo -n chown -R "$(id -u):$(id -g)" . 2>/dev/null || true
rm -f .git/index.lock
git fetch --quiet --prune origin
git checkout --quiet --force -B "$2" "origin/$2"
git clean -fdq
git for-each-ref --format='%(refname:short)' refs/heads | grep -vxF "$2" | xargs -r git branch -D -q
git stash clear
find .git/hooks -type f ! -name '*.sample' -delete
git config --local --unset-all core.hooksPath || true
for d in projects sessions todos shell-snapshots; do
  find "$HOME/.claude/$d" -mindepth 1 -maxdepth 1 ! -name lost+found -exec rm -rf {} + 2>/dev/null || true
done
rm -rf /home/agent/task
used=$(df -P / | awk 'NR==2 {gsub("%", "", $5); print $5}')
if [ "$used" -ge ${DISK_FULL_PERCENT} ]; then echo "disco del sandbox al $used%" >&2; exit ${DISK_FULL_EXIT}; fi`;

export function buildResetCommand(workspace: string, base: string): string[] {
  return ["sh", "-c", RESET_SCRIPT, "sh", workspace, base];
}

/** Al terminar una tarea: elimina los contenedores que el agente dejó corriendo. */
const RELEASE_SCRIPT = "docker ps -aq | xargs -r docker rm -f >/dev/null 2>&1 || true";

export function buildReleaseCommand(): string[] {
  return ["sh", "-c", RELEASE_SCRIPT];
}

export function createSandboxState(file: string): SandboxState {
  return {
    async read() {
      try {
        const data = JSON.parse(await readFile(file, "utf8")) as Partial<SandboxMeta>;
        if (typeof data.createdAt !== "string") return undefined;
        return { createdAt: data.createdAt, ...(typeof data.template === "string" ? { template: data.template } : {}) };
      } catch {
        // Sin archivo o dañado: se trata como un sandbox sin metadatos (se recrea).
        return undefined;
      }
    },
    async write(meta) {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, `${JSON.stringify(meta, null, 2)}\n`);
    },
    async remove() {
      await rm(file, { force: true });
    },
  };
}
