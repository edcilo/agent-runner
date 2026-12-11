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
  protectedPathsCheck,
  repoSkillsCheck,
  sbxSkillsCheck,
  mcpChecks,
  networkCheck,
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
  type SandboxNetworkState,
  type RepoSkill,
  type McpRegistryEntry,
  type SandboxMcpState,
  type TemplateImage,
  type TokenTest,
} from "./checks.js";
import { doctorMessages as msg } from "./messages.js";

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
  files(): Promise<{
    input: FileChecksInput;
    template: string | undefined;
    workflowsRepo?: string;
    /** `sandbox.network` del config; undefined sin la clave o si no se pudo leer. */
    network?: string[] | undefined;
    /** `agent.protectedPaths` del config; undefined si no se pudo leer. */
    protectedPaths?: string[] | undefined;
    /** `sandbox.mcp` del config; undefined sin la clave o si no se pudo leer. */
    mcp?: string[] | undefined;
  }>;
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
  /** Reglas de red propias del sandbox del repo (`agent-<repo>`). */
  sandboxNetwork(): Promise<SandboxNetworkState>;
  /** Carpetas de `.claude/skills/` en la rama por defecto con su SKILL.md; undefined si no existe. */
  repoSkills(): Promise<RepoSkill[] | undefined>;
  /** Entradas de la carpeta de skills de sbx; undefined si no existe. */
  sbxSkills(): Promise<string[] | undefined>;
  /** Servidores MCP registrados en la Mac (`sbx mcp ls`). */
  mcpRegistry(): Promise<McpRegistryEntry[]>;
  /** Modo de MCP del sandbox del repo y servidores cargados. */
  sandboxMcp(): Promise<SandboxMcpState>;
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
      checks.push({ section: name, name: msg().readError, status: "fail", detail: (error as Error).message });
      return undefined;
    }
  };

  const m = msg();
  await section(m.sections.github, deps.tokenScopes, (scopes) => [tokenScopesCheck(scopes)]);
  const github = await section(m.sections.github, deps.github, githubChecks);
  if (github?.outcome === "refused") return checks;
  const files = await section(m.sections.files, deps.files, ({ input }) => fileChecks(input));
  if (files?.protectedPaths) checks.push(protectedPathsCheck(files.protectedPaths));
  await section(m.sections.files, deps.repoSkills, (skills) => {
    const check = repoSkillsCheck(skills);
    return check ? [check] : [];
  });
  await section(m.sections.secrets, deps.secretNames, (names) => secretChecks(deps.repo, names));
  await section(m.sections.secrets, deps.tokenIssue, (issue) => [tokenIssueCheck(issue)]);
  const workflowsRepo = files?.workflowsRepo ?? DEFAULT_WORKFLOWS_REPO;
  await section(m.sections.package, () => deps.workflowsAccess(workflowsRepo), (access) => [accessCheck(access, deps.repo, workflowsRepo)]);
  await section(m.sections.package, deps.actionsPolicy, (policy) => [
    actionsPolicyCheck(policy, deps.repo, workflowsRepo, WORKFLOWS_REF),
  ]);
  await section(
    m.sections.package,
    () => deps.packageWorkflows(workflowsRepo, WORKFLOWS_REF),
    (workflows) => [cliVersionCheck(deps.version, workflows, WORKFLOWS_REF)],
  );
  await section(m.sections.runnerMac, deps.runnerLocal, runnerLocalChecks);
  await section(m.sections.runnerMac, deps.macConfig, macConfigChecks);
  await section(m.sections.runnerGithub, deps.runners, (runners) => [runnerRemoteCheck(runners)]);
  await section(m.sections.sandbox, deps.sbxDiagnose, (output) => [sbxCheck(output)]);
  await section(m.sections.sandbox, deps.sbxSkills, (entries) => [sbxSkillsCheck(entries)]);
  await section(m.sections.sandbox, deps.sandboxNetwork, (state) => {
    const check = networkCheck(files?.network, state);
    return check ? [check] : [];
  });
  await section(
    m.sections.sandbox,
    async () => ({ registry: files?.mcp?.length ? await deps.mcpRegistry() : [], sandbox: await deps.sandboxMcp() }),
    ({ registry, sandbox }) => mcpChecks(files?.mcp, registry, sandbox),
  );
  if (files?.template !== undefined) {
    await section(m.sections.sandbox, deps.templates, (images) => [templateCheck(files.template, images)!]);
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
    return { kind: "skipped", reason: msg().tokenTest.fixFirst };
  }
  // El caller viejo no acepta el input de la prueba: GitHub rechazaría el dispatch.
  if (files?.planned.find((file) => file.path === DIAGNOSE)?.action !== "keep") {
    return { kind: "skipped", reason: msg().tokenTest.outdated(DIAGNOSE) };
  }

  const run = await deps.dispatchDiagnose();
  const deadline = deps.now() + timeoutMs;
  for (;;) {
    const state = await runStatusOrPending(deps, run.id);
    if (state?.status === "completed") {
      return { kind: "run", conclusion: state.conclusion ?? msg().tokenTest.unknown, url: run.url, failedSteps: state.failedSteps };
    }
    if (deps.now() >= deadline) return { kind: "timeout", url: run.url };
    await deps.sleep(pollMs);
  }
}

/**
 * El estado del run, o undefined si GitHub todavía no lo encuentra: justo después del dispatch,
 * la API puede responder 404 unos segundos aunque el run ya exista.
 */
async function runStatusOrPending(deps: DoctorDeps, id: number): Promise<RunState | undefined> {
  try {
    return await deps.runStatus(id);
  } catch (error) {
    if ((error as { status?: number }).status === 404) return undefined;
    throw error;
  }
}
