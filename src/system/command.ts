import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { cliMessages } from "../messages.js";

export interface CommandOptions {
  cwd?: string;
  /** Se agregan al entorno actual. */
  env?: Record<string, string>;
  /** Se escribe en stdin y se cierra. Puede contener secretos: nunca se registra. */
  input?: string;
  timeoutMs?: number;
  /** Espera entre SIGTERM y SIGKILL al agotar el tiempo. */
  killGraceMs?: number;
  /** Recibe stdout a medida que llega (además de acumularse en el resultado). */
  onStdout?: (chunk: string) => void;
}

export interface CommandResult {
  /** null si el proceso terminó por una señal (p. ej. al agotar el tiempo). */
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface CommandRunner {
  run(command: string, args: string[], options?: CommandOptions): Promise<CommandResult>;
}

export class CommandError extends Error {
  override name = "CommandError";
  constructor(
    message: string,
    readonly result: CommandResult,
  ) {
    super(message);
  }
}

const DEFAULT_KILL_GRACE_MS = 5000;
const MAX_STDERR_IN_MESSAGE = 800;

export function createCommandRunner(): CommandRunner {
  return {
    run(command, args, { cwd, env, input, timeoutMs, killGraceMs = DEFAULT_KILL_GRACE_MS, onStdout } = {}) {
      return new Promise((resolve, reject) => {
        // Sin shell: los argumentos llegan tal cual al proceso.
        const child = spawn(command, args, { cwd, env: { ...process.env, ...env } });
        const stdout: Buffer[] = [];
        const stderr: Buffer[] = [];
        let timedOut = false;
        let settled = false;
        const timers: NodeJS.Timeout[] = [];

        const finish = (exitCode: number | null) => {
          if (settled) return;
          settled = true;
          timers.forEach(clearTimeout);
          resolve({
            exitCode,
            stdout: Buffer.concat(stdout).toString("utf8"),
            stderr: Buffer.concat(stderr).toString("utf8"),
            timedOut,
          });
        };

        // El decoder evita partir un carácter UTF-8 entre dos fragmentos.
        const decoder = new StringDecoder("utf8");
        child.stdout.on("data", (chunk: Buffer) => {
          stdout.push(chunk);
          onStdout?.(decoder.write(chunk));
        });
        child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));

        child.on("error", (error: NodeJS.ErrnoException) => {
          if (settled) return;
          settled = true;
          timers.forEach(clearTimeout);
          reject(
            error.code === "ENOENT" ? new Error(cliMessages().command.notFound(command)) : error,
          );
        });

        child.on("close", (code) => finish(code));
        // Tras un timeout, un nieto huérfano puede mantener abiertos los pipes y retrasar "close".
        child.on("exit", (code) => {
          if (timedOut) {
            child.stdout.destroy();
            child.stderr.destroy();
            finish(code);
          }
        });

        if (timeoutMs !== undefined) {
          timers.push(
            setTimeout(() => {
              timedOut = true;
              child.kill("SIGTERM");
              timers.push(setTimeout(() => child.kill("SIGKILL"), killGraceMs));
            }, timeoutMs),
          );
        }

        child.stdin.on("error", () => {}); // el proceso puede cerrar stdin antes de leerlo
        child.stdin.end(input);
      });
    },
  };
}

/** Como `run`, pero lanza `CommandError` si el comando falla o se agota el tiempo. */
export async function runChecked(
  runner: CommandRunner,
  command: string,
  args: string[],
  options?: CommandOptions,
): Promise<CommandResult> {
  const result = await runner.run(command, args, options);
  const printable = [command, ...args].join(" ");

  if (result.timedOut) {
    throw new CommandError(cliMessages().command.timeout(printable, options?.timeoutMs), result);
  }
  if (result.exitCode !== 0) {
    throw new CommandError(
      cliMessages().command.exited(printable, result.exitCode, tail(result.stderr.trim())),
      result,
    );
  }
  return result;
}

function tail(text: string): string {
  return text.length <= MAX_STDERR_IN_MESSAGE ? text : `…${text.slice(-MAX_STDERR_IN_MESSAGE)}`;
}
