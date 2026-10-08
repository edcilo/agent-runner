#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Command } from "commander";

export function createProgram(): Command {
  return new Command()
    .name("agent-runner")
    .description("Orquestador que ejecuta tareas de GitHub Issues con un agente en Docker Sandbox")
    .version("0.1.0");
}

// Solo se ejecuta al invocarse como binario, no al importarse en los tests.
// realpath resuelve el symlink que crea `npm link`.
const invokedPath = process.argv[1] ? realpathSync(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  await createProgram().parseAsync(process.argv);
}
