import { dirname } from "node:path";
import { runChecked, type CommandResult, type CommandRunner } from "../system/command.js";
import { cliMessages } from "../messages.js";

/** Adaptador del CLI `sbx` (Docker Sandboxes) para el ciclo de vida de un sandbox. */
export interface SbxClient {
  /** Verifica que sbx vea la credencial de Claude (requiere acceso al llavero). */
  checkReady(): Promise<void>;
  /** Con `template`, usa esa plantilla propia de sbx (ya cargada) en lugar de la estándar. */
  create(name: string, workspacePath: string, template?: string): Promise<void>;
  setGitHubToken(name: string, token: string): Promise<void>;
  copyIn(name: string, localPath: string, remotePath: string): Promise<void>;
  /** No lanza si el comando falla: devuelve el resultado para que lo interprete quien llama. */
  exec(
    name: string,
    args: string[],
    options: { timeoutMs: number; onStdout?: (chunk: string) => void },
  ): Promise<CommandResult>;
  remove(name: string): Promise<void>;
  /** Detiene el sandbox conservando su estado (archivos e imágenes); no falla si ya está detenido. */
  stop(name: string): Promise<void>;
  /** Borra el token de GitHub del sandbox; no falla si no existe. */
  removeSecret(name: string): Promise<void>;
  list(): Promise<string[]>;
  listDetailed(): Promise<{ name: string; status: string }[]>;
}

const TIMEOUTS = { create: 300_000, short: 60_000, remove: 120_000 };

/** Reglas de nombre de `sbx create --name`. */
export function isValidSandboxName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9.-]+$/.test(name) && name !== "default";
}

export function createSbxClient(runner: CommandRunner): SbxClient {
  const sbx = (args: string[], timeoutMs = TIMEOUTS.short, input?: string) =>
    runChecked(runner, "sbx", args, input === undefined ? { timeoutMs } : { timeoutMs, input });

  // Funciones sueltas (no `this`): el cliente se pasa por partes a otras dependencias.
  const removeSecret = async (name: string) => {
    // La salida de `secret rm` revela los últimos caracteres del token: se descarta siempre.
    // Puede fallar si el secret no existe.
    await runner
      .run("sbx", ["secret", "rm", "github", "--sandbox", name, "-f"], { timeoutMs: TIMEOUTS.short })
      .catch(() => undefined);
  };
  const listDetailed = async () => {
    const { stdout } = await sbx(["ls"]);
    return stdout
      .split("\n")
      .slice(1)
      .map((line) => line.trim().split(/\s+/))
      .filter(([name]) => Boolean(name))
      .map(([name, , status]) => ({ name: name!, status: status ?? "" }));
  };

  return {
    async checkReady() {
      const { stdout } = await sbx(["secret", "ls"]);
      if (!/\banthropic\b/.test(stdout)) {
        throw new Error(
          "sbx no encuentra la credencial de Claude (secret 'anthropic'). Si el runner corre como " +
            "servicio, verifica SessionCreate=false en su plist de LaunchAgent (ver docs/agent-workflow).",
        );
      }
    },

    async create(name, workspacePath, template) {
      if (!isValidSandboxName(name)) throw new Error(cliMessages().sandbox.invalidName(name));
      const image = template ? ["-t", template, "--pull", "never"] : ["--pull", "missing"];
      await sbx(["create", "--clone", "--name", name, ...image, "claude", workspacePath], TIMEOUTS.create);
    },

    async setGitHubToken(name, token) {
      // Por stdin: el token no aparece en los argumentos ni en los mensajes de error.
      await sbx(["secret", "set", "github", "--sandbox", name], TIMEOUTS.short, token);
    },

    async copyIn(name, localPath, remotePath) {
      await sbx(["exec", name, "mkdir", "-p", dirname(remotePath)]);
      await sbx(["cp", localPath, `${name}:${remotePath}`]);
    },

    exec(name, args, { timeoutMs, onStdout }) {
      return runner.run("sbx", ["exec", name, ...args], onStdout ? { timeoutMs, onStdout } : { timeoutMs });
    },

    async remove(name) {
      await removeSecret(name);
      await sbx(["rm", "--force", name], TIMEOUTS.remove);
    },

    async stop(name) {
      await sbx(["stop", name], TIMEOUTS.remove);
    },

    removeSecret,

    async list() {
      return (await listDetailed()).map(({ name }) => name);
    },

    listDetailed,
  };
}
