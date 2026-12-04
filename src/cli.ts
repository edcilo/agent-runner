#!/usr/bin/env node
import { parseLang, type Lang } from "./i18n/index.js";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Command, CommanderError, InvalidArgumentError, Option } from "commander";
import { ConfigError } from "./config/config.js";
import { requiredVersionProblem, VERSION } from "./version.js";
import type { CloseResult } from "./orchestrator/close.js";
import type { MergedResult } from "./orchestrator/merged.js";
import { DOCKER_LOGIN_TITLE } from "./github/docker-login.js";
import type { MaintenanceReport } from "./orchestrator/maintain.js";
import type { RecoverResult } from "./orchestrator/recover.js";
import type { ReviewResult } from "./orchestrator/review.js";
import type { StatusReport } from "./orchestrator/status.js";
import type { RunResult } from "./orchestrator/run.js";
import { followRunProgress } from "./sandbox/follow-progress.js";
import { PROGRESS_TAIL, formatRunProgress, runProgressJson, type RunProgress } from "./sandbox/run-progress.js";
import {
  checkTokenCommand,
  closeCommand,
  doctorCommand,
  initCommandWithPrompts,
  maintainCommand,
  mergedCommand,
  recoverCommand,
  reviewCommand,
  runCommand,
  progressCommand,
  sandboxLsCommand,
  sandboxResetCommand,
  showCommand,
  statusCommand,
  type InitCommandOptions,
  type RunCommandOptions,
} from "./services.js";

export interface CliHandlers {
  run(options: RunCommandOptions): Promise<RunResult>;
  show(options: { issue: number }): Promise<string>;
  close(options: { issue: number }): Promise<CloseResult>;
  merged(options: { pr: number }): Promise<MergedResult>;
  review(options: { pr: number; sender: string }): Promise<ReviewResult>;
  recover(options: { issue: number }): Promise<RecoverResult>;
  maintain(options: { dryRun: boolean }): Promise<MaintenanceReport>;
  status(): Promise<{ text: string; json: StatusReport }>;
  sandboxReset(options: { repo?: string; force: boolean }): Promise<{ sandbox: string; removed: boolean }>;
  sandboxLs(): Promise<string>;
  init(options: InitCommandOptions): Promise<{ text: string; refused: boolean }>;
  /** Sin repo, revisa solo la Mac. */
  doctor(options: { repo: string | undefined; sandboxTest: boolean }): Promise<{ text: string; exitCode: number }>;
  checkToken(): Promise<{ text: string; ok: boolean }>;
  progress(options: { issue: number; repo?: string }): Promise<{ repo: string; run?: RunProgress }>;
}

interface ProgramOptions {
  handlers?: CliHandlers;
  print?: (line: string) => void;
  printError?: (line: string) => void;
  setExitCode?: (code: number) => void;
  /** Pausa de `progress --follow` (en los tests, inmediata). */
  sleep?: (ms: number) => Promise<void>;
}

/** 0: terminó bien o no había nada que hacer · 1: la tarea falló, está incompleta o se rechazó. */
export function exitCodeFor(result: RunResult): 0 | 1 {
  return result.outcome === "failed" || result.outcome === "invalid" || result.outcome === "refused" ? 1 : 0;
}

/** Errores de configuración o inesperados del orquestador. */
const EXIT_ERROR = 2;

function parseRepo(value: string): string {
  if (!/^[\w.-]+\/[\w.-]+$/.test(value)) throw new InvalidArgumentError("debe tener el formato owner/name.");
  return value;
}

function parseLanguage(value: string): Lang {
  const lang = parseLang(value);
  if (!lang) throw new InvalidArgumentError("debe ser en o es.");
  return lang;
}

function parsePositiveInt(value: string): number {
  if (!/^[1-9]\d*$/.test(value)) throw new InvalidArgumentError("debe ser un entero positivo.");
  return Number(value);
}

export function createProgram({
  handlers = {
    run: runCommand,
    show: showCommand,
    close: closeCommand,
    merged: mergedCommand,
    review: reviewCommand,
    recover: recoverCommand,
    maintain: maintainCommand,
    status: statusCommand,
    sandboxReset: sandboxResetCommand,
    sandboxLs: () => sandboxLsCommand(),
    init: initCommandWithPrompts,
    doctor: doctorCommand,
    checkToken: checkTokenCommand,
    progress: (options) => progressCommand(options),
  },
  print = (line) => console.log(line),
  printError = (line) => console.error(line),
  setExitCode = (code) => {
    process.exitCode = code;
  },
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}: ProgramOptions = {}): Command {
  const program = new Command()
    .name("agent-runner")
    .description("Orquestador que ejecuta tareas de GitHub Issues con un agente en Docker Sandbox")
    .version(VERSION)
    .option("--requires <versión>", "versión mínima del CLI que necesita quien lo invoca (el workflow)")
    // Se aplica antes de crear los subcomandos para que lo hereden (ver el bloque final).
    .exitOverride();

  program.hook("preAction", () => {
    const { requires } = program.opts<{ requires?: string }>();
    const problem = requires === undefined ? undefined : requiredVersionProblem(VERSION, requires);
    if (!problem) return;
    printError(problem);
    setExitCode(EXIT_ERROR);
    // Detiene la ejecución antes del comando; el bloque final lo trata como error de uso (2).
    throw new CommanderError(EXIT_ERROR, "agent-runner.requires", problem);
  });

  const guarded =
    <T>(action: (options: T) => Promise<number>) =>
    async (options: T) => {
      try {
        setExitCode(await action(options));
      } catch (error) {
        printError(error instanceof ConfigError ? error.message : `Error: ${(error as Error).message ?? error}`);
        setExitCode(EXIT_ERROR);
      }
    };

  program
    .command("run")
    .description("Procesa un issue con agent:ready: etiquetas, tablero, agente y comentarios")
    .requiredOption("--issue <number>", "número del issue", parsePositiveInt)
    .addOption(
      new Option("--simulate <outcome>", "simula el agente con este resultado (sin él se usa el agente real)").choices([
        "success",
        "failure",
      ]),
    )
    .option("--sender <login>", "usuario que puso la etiqueta (se valida contra la lista permitida)")
    .option(
      "--timeout-minutes <n>",
      "timeout del agente para esta ejecución (diagnóstico); reemplaza agent.timeoutMinutes",
      parsePositiveInt,
    )
    .action(
      guarded(async (options: RunCommandOptions) => {
        const { issue, simulate, sender, timeoutMinutes } = options;
        const result = await handlers.run({
          issue,
          ...(simulate === undefined ? {} : { simulate }),
          ...(sender === undefined ? {} : { sender }),
          ...(timeoutMinutes === undefined ? {} : { timeoutMinutes }),
        });
        print(JSON.stringify(result, null, 2));
        return exitCodeFor(result);
      }),
    );

  const commaList = (value: string) =>
    value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);

  program
    .command("init")
    .description(
      "Prepara un repo privado: etiquetas, Project, ajustes y archivos del flujo (PR, o commit directo si está vacío)",
    )
    .argument("<owner/name>", "repositorio", parseRepo)
    .option("--dry-run", "muestra qué haría, sin cambiar nada")
    .option("-y, --yes", "no pregunta: usa los valores sugeridos y las opciones")
    .option("--allowlist <logins>", "usuarios permitidos, separados por comas", commaList)
    .option("--base <rama>", "rama destino de los PR")
    .option("--protected <ramas>", "ramas protegidas, separadas por comas", commaList)
    .option("--model <id>", "modelo por defecto (p. ej. claude-opus-5-5)")
    .option("--setup <comando>", "sandbox.setup")
    .option("--verify <comando>", "sandbox.verify")
    .option("--image <imagen>", "sandbox.image")
    .option("--language <en|es>", "idioma de lo que ve el repo (por defecto, en)", parseLanguage)
    .option("--workflows <owner/name>", "repo de los workflows reutilizables (por defecto, el del paquete)", parseRepo)
    .action(
      async (
        repo: string,
        options: {
          dryRun?: boolean;
          yes?: boolean;
          allowlist?: string[];
          base?: string;
          protected?: string[];
          model?: string;
          setup?: string;
          verify?: string;
          image?: string;
          workflows?: string;
        },
      ) =>
        guarded(async () => {
          const { dryRun, yes, protected: protectedBranches, workflows: workflowsRepo, ...rest } = options;
          const answers = Object.fromEntries(
            Object.entries({ ...rest, protectedBranches, workflowsRepo }).filter(([, value]) => value !== undefined),
          );
          const result = await handlers.init({ repo, dryRun: dryRun === true, yes: yes === true, answers });
          print(result.text);
          return result.refused ? 1 : 0;
        })(undefined),
    );

  program
    .command("doctor")
    .description(
      "Comprueba la configuración de un repo (GitHub, archivos, secrets, runner y token del agente); sin repo, la de la Mac",
    )
    .argument("[owner/name]", "repositorio (sin él, revisa la Mac)", parseRepo)
    .option("--skip-sandbox", "no lanza el diagnóstico que prueba el token del agente en un sandbox")
    .action(async (repo: string | undefined, { skipSandbox }: { skipSandbox?: boolean }) =>
      guarded(async () => {
        const result = await handlers.doctor({ repo, sandboxTest: skipSandbox !== true });
        print(result.text);
        return result.exitCode;
      })(undefined),
    );

  program
    .command("show")
    .description("Muestra (solo lectura) la tarea parseada y el TASK.md que recibiría el agente")
    .requiredOption("--issue <number>", "número del issue", parsePositiveInt)
    .action(
      guarded(async ({ issue }: { issue: number }) => {
        print(await handlers.show({ issue }));
        return 0;
      }),
    );

  program
    .command("close")
    .description("Quita las etiquetas agent:* de un issue cerrado (lo invoca agent-close.yml)")
    .requiredOption("--issue <number>", "número del issue", parsePositiveInt)
    .action(
      guarded(async ({ issue }: { issue: number }) => {
        print(JSON.stringify(await handlers.close({ issue }), null, 2));
        return 0;
      }),
    );

  program
    .command("merged")
    .description("Cierra el issue de un PR del agente mergeado en cualquier rama (lo invoca agent-merged.yml)")
    .requiredOption("--pr <number>", "número del PR", parsePositiveInt)
    .action(
      guarded(async ({ pr }: { pr: number }) => {
        print(JSON.stringify(await handlers.merged({ pr }), null, 2));
        return 0;
      }),
    );

  program
    .command("review")
    .description("Pide al agente que atienda la revisión de su PR: releva agent:ready al issue (lo invoca agent-review.yml)")
    .requiredOption("--pr <number>", "número del PR", parsePositiveInt)
    .requiredOption("--sender <login>", "usuario que puso la etiqueta en el PR (se valida contra la lista permitida)")
    .action(
      guarded(async ({ pr, sender }: { pr: number; sender: string }) => {
        print(JSON.stringify(await handlers.review({ pr, sender }), null, 2));
        return 0;
      }),
    );

  program
    .command("recover")
    .description("Tras un job cancelado o agotado: elimina el sandbox y marca como fallida la tarea interrumpida")
    .requiredOption("--issue <number>", "número del issue", parsePositiveInt)
    .action(
      guarded(async ({ issue }: { issue: number }) => {
        print(JSON.stringify(await handlers.recover({ issue }), null, 2));
        return 0;
      }),
    );

  program
    .command("status")
    .description("Vista rápida: issues por estado, sandboxes, últimas ejecuciones, uso de Max y tokens")
    .option("--json", "imprime el reporte estructurado")
    .action(
      guarded(async ({ json }: { json?: boolean }) => {
        const status = await handlers.status();
        print(json ? JSON.stringify(status.json, null, 2) : status.text);
        return 0;
      }),
    );

  program
    .command("progress")
    .description("Qué hace o hizo el agente en la ejecución más reciente de un issue en esta Mac (sin token)")
    .requiredOption("--issue <number>", "número del issue", parsePositiveInt)
    .option("--repo <owner/name>", "repositorio (por defecto, AGENT_REPO)", parseRepo)
    .option("--all", `muestra todas las líneas (por defecto, las últimas ${PROGRESS_TAIL})`)
    .option("--follow", "sigue mostrando lo nuevo hasta que el agente termina (Ctrl+C sale sin afectar a la tarea)")
    .addOption(new Option("--json", "imprime el reporte estructurado, con todas las líneas").conflicts("follow"))
    .action(
      guarded(
        async ({
          issue,
          repo,
          all,
          follow,
          json,
        }: {
          issue: number;
          repo?: string;
          all?: boolean;
          follow?: boolean;
          json?: boolean;
        }) => {
          const request = { issue, ...(repo === undefined ? {} : { repo }) };
          const found = await handlers.progress(request);
          if (!found.run) {
            printError(`No hay ejecuciones de #${issue} de ${found.repo} en esta Mac.`);
            return 1;
          }
          if (follow) {
            await followRunProgress(
              { read: async () => (await handlers.progress(request)).run, sleep, print, now: () => Date.now() },
              found.run,
              { repo: found.repo, all: all === true },
            );
            return 0;
          }
          print(
            json
              ? JSON.stringify(runProgressJson(found.run, found.repo), null, 2)
              : formatRunProgress(found.run, { repo: found.repo, now: Date.now(), all: all === true }),
          );
          return 0;
        },
      ),
    );

  program
    .command("maintain")
    .description("Mantenimiento: detiene o recrea el sandbox del repositorio y borra logs/TASK.md viejos")
    .option("--dry-run", "muestra qué haría, sin cambiar nada")
    .action(
      guarded(async ({ dryRun }: { dryRun?: boolean }) => {
        const report = await handlers.maintain({ dryRun: dryRun === true });
        print(JSON.stringify(report, null, 2));
        if (!report.dockerLogin) return 0;
        // Fase 9 (D3): el job queda en rojo, para que llegue el correo, con una anotación que dice qué hacer.
        printError(
          `::error title=Sesión de Docker caducada::Ejecuta \`sbx login\` en la terminal de la Mac del runner ` +
            `(issue "${DOCKER_LOGIN_TITLE}").`,
        );
        return 1;
      }),
    );

  const sandbox = program.command("sandbox").description("Administra el sandbox reutilizable de cada repositorio");

  sandbox
    .command("reset")
    .description("Elimina el sandbox del repositorio; la próxima tarea lo crea de nuevo")
    .option("--repo <owner/name>", "repositorio (por defecto, AGENT_REPO)")
    .option("--force", "elimina aunque haya una tarea en agent:working")
    .action(
      guarded(async ({ repo, force }: { repo?: string; force?: boolean }) => {
        const result = await handlers.sandboxReset({ ...(repo === undefined ? {} : { repo }), force: force === true });
        print(JSON.stringify(result, null, 2));
        return 0;
      }),
    );

  sandbox
    .command("check-token")
    .description("Prueba el token del agente en un sandbox temporal (lo ejecuta agent-diagnose.yml para doctor)")
    .action(
      guarded(async () => {
        const result = await handlers.checkToken();
        print(result.text);
        return result.ok ? 0 : 1;
      }),
    );

  sandbox
    .command("ls")
    .description("Muestra los sandboxes del agente con su repositorio y antigüedad")
    .action(
      guarded(async () => {
        print(await handlers.sandboxLs());
        return 0;
      }),
    );

  return program;
}

// Solo se ejecuta al invocarse como binario, no al importarse en los tests.
// realpath resuelve el symlink que crea `npm link`.
const invokedPath = process.argv[1] ? realpathSync(process.argv[1]) : "";
if (invokedPath === fileURLToPath(import.meta.url)) {
  try {
    await createProgram().parseAsync(process.argv);
  } catch (error) {
    // Errores de uso de commander (argumentos inválidos u obligatorios faltantes) salen con 2,
    // para no confundirlos con "la tarea falló" (1). --help y --version salen con 0.
    if (!(error instanceof CommanderError)) throw error;
    process.exitCode = error.exitCode === 0 ? 0 : EXIT_ERROR;
  }
}
