import { access, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { runChecked, type CommandRunner } from "../system/command.js";

export interface MirrorDeps {
  runner: CommandRunner;
  exists(path: string): Promise<boolean>;
  mkdirp(path: string): Promise<void>;
}

export interface MirrorOptions {
  /** Carpeta de la copia espejo. */
  path: string;
  owner: string;
  repo: string;
  /** Token con lectura del repositorio; se pasa a git solo por el entorno. */
  token: string;
  branch?: string;
}

export interface Mirror {
  path: string;
  /** SHA de la rama base tras sincronizar (referencia para detectar pushes a main). */
  headSha: string;
}

const GIT_TIMEOUT_MS = 120_000;

/**
 * Helper de credenciales que lee el token de GH_TOKEN. Se pasa con `git -c` en cada
 * comando de red, así que no queda en la configuración de la copia (que sbx copia
 * al sandbox) ni en los argumentos.
 */
const CREDENTIAL_ARGS = [
  "-c",
  "credential.helper=",
  "-c",
  'credential.helper=!f() { test "$1" = get && echo username=x-access-token && echo "password=$GH_TOKEN"; }; f',
];

export function createMirrorDeps(runner: CommandRunner): MirrorDeps {
  return {
    runner,
    async exists(path) {
      return access(path).then(
        () => true,
        () => false,
      );
    },
    async mkdirp(path) {
      await mkdir(path, { recursive: true });
    },
  };
}

/**
 * Deja la copia espejo idéntica a `origin/<branch>`: la clona si no existe, verifica
 * que `origin` sea el repositorio esperado por HTTPS y descarta cualquier cambio local.
 */
export async function syncMirror(deps: MirrorDeps, options: MirrorOptions): Promise<Mirror> {
  const { path, owner, repo, token, branch = "main" } = options;
  const url = `https://github.com/${owner}/${repo}.git`;
  const network = { env: { GH_TOKEN: token, GIT_TERMINAL_PROMPT: "0" }, timeoutMs: GIT_TIMEOUT_MS };
  const git = (args: string[], extra: object = {}) =>
    runChecked(deps.runner, "git", ["-C", path, ...args], { timeoutMs: GIT_TIMEOUT_MS, ...extra });

  if (!(await deps.exists(join(path, ".git")))) {
    await deps.mkdirp(dirname(path));
    await runChecked(deps.runner, "git", [...CREDENTIAL_ARGS, "clone", "--quiet", url, path], network);
  }

  const origin = (await git(["remote", "get-url", "origin"])).stdout.trim();
  if (origin.replace(/\.git$/, "") !== url.replace(/\.git$/, "")) {
    throw new Error(`La copia espejo ${path} tiene origin "${origin}"; se esperaba "${url}" (HTTPS)`);
  }

  await runChecked(
    deps.runner,
    "git",
    [...CREDENTIAL_ARGS, "-C", path, "fetch", "--quiet", "--prune", "origin"],
    network,
  );
  await git(["checkout", "--quiet", "--force", branch]);
  await git(["reset", "--quiet", "--hard", `origin/${branch}`]);
  await git(["clean", "-ffdxq"]);
  const headSha = (await git(["rev-parse", "HEAD"])).stdout.trim();

  return { path, headSha };
}
