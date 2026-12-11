#!/usr/bin/env node
import { parseLang, type Lang } from "./i18n/index.js";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Command, CommanderError, InvalidArgumentError, Option } from "commander";
import { ConfigError } from "./config/config.js";
import { cliMessages } from "./messages.js";
import { requiredVersionProblem, VERSION } from "./version.js";
import type { CloseResult } from "./orchestrator/close.js";
import type { MergedResult } from "./orchestrator/merged.js";
import { repoMessages } from "./orchestrator/messages.js";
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
  runnerRepathCommand,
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
  /** `ok`: todos los runners quedaron con el PATH de esta terminal. */
  runnerRepath(options: { repo?: string; wait: boolean }): Promise<{ text: string; ok: boolean }>;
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
  if (!/^[\w.-]+\/[\w.-]+$/.test(value)) throw new InvalidArgumentError(cliMessages().args.repo);
  return value;
}

function parseLanguage(value: string): Lang {
  const lang = parseLang(value);
  if (!lang) throw new InvalidArgumentError(cliMessages().args.language);
  return lang;
}

function parsePositiveInt(value: string): number {
  if (!/^[1-9]\d*$/.test(value)) throw new InvalidArgumentError(cliMessages().args.positiveInt);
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
    runnerRepath: runnerRepathCommand,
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
  const h = cliMessages().help;
  const program = new Command()
    .name("agent-runner")
    .description(h.program)
    .version(VERSION)
    .option("--requires <version>", h.requires)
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
        printError(error instanceof ConfigError ? error.message : cliMessages().errors.generic(String((error as Error).message ?? error)));
        setExitCode(EXIT_ERROR);
      }
    };

  program
    .command("run")
    .description(h.run)
    .requiredOption("--issue <number>", h.issue, parsePositiveInt)
    .addOption(
      new Option("--simulate <outcome>", h.simulate).choices([
        "success",
        "failure",
      ]),
    )
    .option("--sender <login>", h.sender)
    .option(
      "--timeout-minutes <n>",
      h.timeout,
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
    .description(h.init)
    .argument("<owner/name>", h.repo, parseRepo)
    .option("--dry-run", h.dryRun)
    .option("-y, --yes", h.yes)
    .option("--allowlist <logins>", h.allowlist, commaList)
    .option("--base <branch>", h.base)
    .option("--protected <branches>", h.protected, commaList)
    .option("--model <id>", h.model)
    .option("--setup <command>", "sandbox.setup")
    .option("--verify <command>", "sandbox.verify")
    .option("--image <image>", "sandbox.image")
    .option("--language <en|es>", h.language, parseLanguage)
    .option("--workflows <owner/name>", h.workflows, parseRepo)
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
    .description(h.doctor)
    .argument("[owner/name]", h.doctorRepo, parseRepo)
    .option("--skip-sandbox", h.skipSandbox)
    .action(async (repo: string | undefined, { skipSandbox }: { skipSandbox?: boolean }) =>
      guarded(async () => {
        const result = await handlers.doctor({ repo, sandboxTest: skipSandbox !== true });
        print(result.text);
        return result.exitCode;
      })(undefined),
    );

  program
    .command("show")
    .description(h.preview)
    .requiredOption("--issue <number>", h.issue, parsePositiveInt)
    .action(
      guarded(async ({ issue }: { issue: number }) => {
        print(await handlers.show({ issue }));
        return 0;
      }),
    );

  program
    .command("close")
    .description(h.close)
    .requiredOption("--issue <number>", h.issue, parsePositiveInt)
    .action(
      guarded(async ({ issue }: { issue: number }) => {
        print(JSON.stringify(await handlers.close({ issue }), null, 2));
        return 0;
      }),
    );

  program
    .command("merged")
    .description(h.merged)
    .requiredOption("--pr <number>", h.pr, parsePositiveInt)
    .action(
      guarded(async ({ pr }: { pr: number }) => {
        print(JSON.stringify(await handlers.merged({ pr }), null, 2));
        return 0;
      }),
    );

  program
    .command("review")
    .description(h.review)
    .requiredOption("--pr <number>", h.pr, parsePositiveInt)
    .requiredOption("--sender <login>", h.reviewSender)
    .action(
      guarded(async ({ pr, sender }: { pr: number; sender: string }) => {
        print(JSON.stringify(await handlers.review({ pr, sender }), null, 2));
        return 0;
      }),
    );

  program
    .command("recover")
    .description(h.cleanup)
    .requiredOption("--issue <number>", h.issue, parsePositiveInt)
    .action(
      guarded(async ({ issue }: { issue: number }) => {
        print(JSON.stringify(await handlers.recover({ issue }), null, 2));
        return 0;
      }),
    );

  program
    .command("status")
    .description(h.status)
    .option("--json", h.json)
    .action(
      guarded(async ({ json }: { json?: boolean }) => {
        const status = await handlers.status();
        print(json ? JSON.stringify(status.json, null, 2) : status.text);
        return 0;
      }),
    );

  program
    .command("progress")
    .description(h.progress)
    .requiredOption("--issue <number>", h.issue, parsePositiveInt)
    .option("--repo <owner/name>", h.repoDefault, parseRepo)
    .option("--all", h.all(PROGRESS_TAIL))
    .option("--follow", h.follow)
    .addOption(new Option("--json", h.jsonAll).conflicts("follow"))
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
            printError(cliMessages().errors.noRuns(issue, found.repo));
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
    .description(h.maintain)
    .option("--dry-run", h.dryRun)
    .action(
      guarded(async ({ dryRun }: { dryRun?: boolean }) => {
        const report = await handlers.maintain({ dryRun: dryRun === true });
        print(JSON.stringify(report, null, 2));
        if (!report.dockerLogin) return 0;
        // Fase 9 (D3): el job queda en rojo, para que llegue el correo, con una anotación que dice qué hacer.
        printError(cliMessages().errors.dockerLogin(repoMessages().docker.title));
        return 1;
      }),
    );

  const sandbox = program.command("sandbox").description(h.sandbox);

  sandbox
    .command("reset")
    .description(h.reset)
    .option("--repo <owner/name>", h.repoDefault)
    .option("--force", h.force)
    .action(
      guarded(async ({ repo, force }: { repo?: string; force?: boolean }) => {
        const result = await handlers.sandboxReset({ ...(repo === undefined ? {} : { repo }), force: force === true });
        print(JSON.stringify(result, null, 2));
        return 0;
      }),
    );

  sandbox
    .command("check-token")
    .description(h.checkToken)
    .action(
      guarded(async () => {
        const result = await handlers.checkToken();
        print(result.text);
        return result.ok ? 0 : 1;
      }),
    );

  sandbox
    .command("ls")
    .description(h.ls)
    .action(
      guarded(async () => {
        print(await handlers.sandboxLs());
        return 0;
      }),
    );

  const runnerCommand = program.command("runner").description(h.runner);

  runnerCommand
    .command("repath")
    .description(h.repath)
    .option("--repo <owner/name>", h.repathRepo, parseRepo)
    .option("--wait", h.wait)
    .action(
      guarded(async ({ repo, wait }: { repo?: string; wait?: boolean }) => {
        const result = await handlers.runnerRepath({ ...(repo === undefined ? {} : { repo }), wait: wait === true });
        print(result.text);
        return result.ok ? 0 : 1;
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
