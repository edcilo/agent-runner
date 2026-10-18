import { createHash } from "node:crypto";
import { join } from "node:path";

/** Límite de `sbx create --name`. */
const SANDBOX_NAME_MAX = 63;
const HASH_LENGTH = 6;

/**
 * Sandbox del repositorio: `agent-<slug>`. El slug va en minúsculas, con todo carácter que sbx no
 * acepta cambiado por `-`. Si no cabe en 63 caracteres se recorta y se agrega un hash de
 * `owner/repo`, para que siga siendo único. Con otro `prefix` (`doctor`) se nombran sandboxes
 * temporales que no se confunden con el del agente.
 */
export function repoSandboxName(owner: string, repo: string, prefix = "agent"): string {
  const name = `${prefix}-${repo.toLowerCase().replace(/[^a-z0-9.-]/g, "-")}`;
  if (name.length <= SANDBOX_NAME_MAX) return name;
  const hash = createHash("sha256").update(`${owner}/${repo}`).digest("hex").slice(0, HASH_LENGTH);
  return `${name.slice(0, SANDBOX_NAME_MAX - HASH_LENGTH - 1)}-${hash}`;
}

/** Todo lo de un repositorio en la Mac vive en `<home>/<owner>/<repo>`. */
export function repoPaths(home: string, owner: string, repo: string) {
  const root = join(home, owner, repo);
  return {
    root,
    mirror: join(root, "repo"),
    work: join(root, "work"),
    logs: join(root, "logs"),
    sandboxState: join(root, "sandbox.json"),
  };
}
