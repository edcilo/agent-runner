import type { InitGithubResult } from "../init/github.js";
import { DEFAULT_WORKFLOWS_REPO, WORKFLOWS_REF } from "../version.js";
import {
  accessCheck,
  tokenScopesCheck,
  tokenIssueCheck,
  actionsPolicyCheck,
  cliVersionCheck,
  fileChecks,
  githubChecks,
  macConfigChecks,
  runnerLocalChecks,
  runnerRemoteCheck,
  sbxCheck,
  secretChecks,
  templateCheck,
  tokenTestCheck,
  type ActionsPolicy,
  type Check,
  type WorkflowsAccess,
  type FileChecksInput,
  type MacConfigInput,
  type RemoteRunner,
  type RunnerLocalInput,
  type TemplateImage,
  type TokenTest,
} from "./checks.js";

/** `doctor owner/repo`: lee cada parte de la configuración y dice qué falta y cómo arreglarlo. No cambia nada, salvo lanzar el diagnóstico. */

export interface RunState {
  status: string;
  conclusion: string | null;
  failedSteps: string[];
}

export interface DoctorDeps {
  repo: string;
  /** Versión del CLI instalado. */
  version: string;
  /** Scopes del token de gh; undefined si no es un token clásico. */
  tokenScopes(): Promise<string[] | undefined>;
  /** `init` en simulación. */
  github(): Promise<InitGithubResult>;
  /** `workflowsRepo`: `workflows.repo` del config, si se pudo leer. */
  files(): Promise<{ input: FileChecksInput; template: string | undefined; workflowsRepo?: string }>;
  secretNames(): Promise<string[]>;
  /** Issue "Rotar tokens del agente" abierto, si lo hay. */
  tokenIssue(): Promise<{ number: number; url: string; body: string } | undefined>;
  /** Visibilidad del repo de los workflows reutilizables y, si es privado, su `access_level`. */
  workflowsAccess(workflowsRepo: string): Promise<WorkflowsAccess>;
  /** Política de Actions del repo; undefined si no se pudo leer. */
  actionsPolicy(): Promise<ActionsPolicy | undefined>;
  /** Workflows reutilizables del repo de workflows en el tag `ref`, por ruta. */
  packageWorkflows(workflowsRepo: string, ref: string): Promise<Record<string, string>>;
  runnerLocal(): Promise<RunnerLocalInput>;
  /** `config.env` global de la Mac y el `.env` del runner. */
  macConfig(): Promise<MacConfigInput>;
  runners(): Promise<RemoteRunner[]>;
  templates(): Promise<TemplateImage[]>;
  /** Salida de `sbx diagnose` (stdout y stderr). */
  sbxDiagnose(): Promise<string>;
  /** Lanza `agent-diagnose.yml` con la prueba del token. */
  dispatchDiagnose(): Promise<{ id: number; url: string }>;
  runStatus(id: number): Promise<RunState>;
  sleep(ms: number): Promise<void>;
  now(): number;
}

export interface DoctorOptions {
  sandboxTest: boolean;
  timeoutMs: number;
  pollMs: number;
}

const DIAGNOSE = ".github/workflows/agent-diagnose.yml";

export async function runDoctor(deps: DoctorDeps, options: DoctorOptions): Promise<Check[]> {
  const checks: Check[] = [];
  /** Un error al leer una sección se informa como fallo de esa sección; doctor sigue con las demás. */
  const section = async <T>(name: string, read: () => Promise<T>, toChecks: (value: T) => Check[]) => {
    try {
      const value = await read();
      checks.push(...toChecks(value));
      return value;
    } catch (error) {
      checks.push({ section: name, name: "Lectura", status: "fail", detail: (error as Error).message });
      return undefined;
    }
  };

  await section("GitHub", deps.tokenScopes, (scopes) => [tokenScopesCheck(scopes)]);
  const github = await section("GitHub", deps.github, githubChecks);
  if (github?.outcome === "refused") return checks;
  const files = await section("Archivos", deps.files, ({ input }) => fileChecks(input));
  await section("Secrets", deps.secretNames, (names) => secretChecks(deps.repo, names));
  await section("Secrets", deps.tokenIssue, (issue) => [tokenIssueCheck(issue)]);
  const workflowsRepo = files?.workflowsRepo ?? DEFAULT_WORKFLOWS_REPO;
  await section("Paquete", () => deps.workflowsAccess(workflowsRepo), (access) => [accessCheck(access, deps.repo, workflowsRepo)]);
  await section("Paquete", deps.actionsPolicy, (policy) => [
    actionsPolicyCheck(policy, deps.repo, workflowsRepo, WORKFLOWS_REF),
  ]);
  await section(
    "Paquete",
    () => deps.packageWorkflows(workflowsRepo, WORKFLOWS_REF),
    (workflows) => [cliVersionCheck(deps.version, workflows, WORKFLOWS_REF)],
  );
  await section("Runner (Mac)", deps.runnerLocal, runnerLocalChecks);
  await section("Runner (Mac)", deps.macConfig, macConfigChecks);
  await section("Runner (GitHub)", deps.runners, (runners) => [runnerRemoteCheck(runners)]);
  await section("Sandbox", deps.sbxDiagnose, (output) => [sbxCheck(output)]);
  if (files?.template !== undefined) {
    await section("Sandbox", deps.templates, (images) => [templateCheck(files.template, images)!]);
  }

  checks.push(tokenTestCheck(await tokenTest(deps, options, checks, files?.input)));
  return checks;
}

async function tokenTest(
  deps: DoctorDeps,
  { sandboxTest, timeoutMs, pollMs }: DoctorOptions,
  checks: readonly Check[],
  files: FileChecksInput | undefined,
): Promise<TokenTest> {
  if (!sandboxTest) return { kind: "skipped", reason: "--skip-sandbox" };
  if (checks.some((check) => check.status === "fail")) {
    return { kind: "skipped", reason: "primero corrige los problemas de arriba" };
  }
  // El caller viejo no acepta el input de la prueba: GitHub rechazaría el dispatch.
  if (files?.planned.find((file) => file.path === DIAGNOSE)?.action !== "keep") {
    return { kind: "skipped", reason: `${DIAGNOSE} no está al día` };
  }

  const run = await deps.dispatchDiagnose();
  const deadline = deps.now() + timeoutMs;
  for (;;) {
    const state = await deps.runStatus(run.id);
    if (state.status === "completed") {
      return { kind: "run", conclusion: state.conclusion ?? "desconocido", url: run.url, failedSteps: state.failedSteps };
    }
    if (deps.now() >= deadline) return { kind: "timeout", url: run.url };
    await deps.sleep(pollMs);
  }
}
