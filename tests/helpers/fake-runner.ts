import type { CommandOptions, CommandResult, CommandRunner } from "../../src/system/command.js";

export interface RecordedCall {
  command: string;
  args: string[];
  options: CommandOptions | undefined;
}

type Responder = (call: RecordedCall) => Partial<CommandResult> | undefined;

/**
 * CommandRunner en memoria: registra cada llamada y responde con el primer
 * responder que devuelva algo (por defecto, éxito con salida vacía).
 */
export function fakeRunner(...responders: Responder[]): CommandRunner & { calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  return {
    calls,
    async run(command, args, options) {
      const call = { command, args, options };
      calls.push(call);
      const response = responders.map((respond) => respond(call)).find(Boolean) ?? {};
      return { exitCode: 0, stdout: "", stderr: "", timedOut: false, ...response };
    },
  };
}

/** Responder que contesta cuando los argumentos contienen la secuencia indicada. */
export function when(argsInclude: string[], result: Partial<CommandResult>): Responder {
  return ({ args }) => {
    const joined = args.join("\u0000");
    return joined.includes(argsInclude.join("\u0000")) ? result : undefined;
  };
}

/** Línea de comando legible de una llamada, sin las opciones `-c` de configuración de git. */
export function commandLine({ command, args }: RecordedCall): string {
  const visible: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "-c") {
      i++;
      continue;
    }
    visible.push(args[i] as string);
  }
  return [command, ...visible].join(" ");
}
