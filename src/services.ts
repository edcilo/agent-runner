import { Octokit } from "octokit";
import { readFileSync } from "node:fs";
import { access, constants, readdir, realpath } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  combineConfig,
  LABELS,
  ConfigError,
  loadMacConfig,
  macConfigPath,
  parseMacConfigFile,
  requireSandboxToken,
  withGhCliToken,
  withMacConfigFile,
  withTimeoutMinutes,
  type Config,
} from "./config/config.js";
import { loadRepoConfig, readRepoLanguage } from "./config/repo-config.js";
import { setLang } from "./i18n/index.js";
import { selectModel } from "./config/models.js";
import { createBoard, createProjectGateway } from "./github/board.js";
import { createBranchFinder } from "./github/branches.js";
import { commentTemplates, createCommentGateway, runContextFromEnv } from "./github/comments.js";
import { createIssueCloser, createIssueGateway, fetchTask, labelNames } from "./github/issues.js";
import { applyAgentState, createLabelGateway } from "./github/labels.js";
import { createMainGuard } from "./github/main-guard.js";
import { createPullRequestReviewReader } from "./github/pr-review.js";
import { createPullRequestFinder, createPullRequestReader } from "./github/pulls.js";
import { createSimulatedAgent, type AgentRunner } from "./orchestrator/agent.js";
import { cleanupClosedTask, type CloseResult } from "./orchestrator/close.js";
import { closeMergedTask, type MergedResult } from "./orchestrator/merged.js";
import { createMaintenanceGateway } from "./github/maintenance-gateway.js";
import { createRepoFiles, createRepoVisibility } from "./github/repo-files.js";
import { createInitGithubGateway, formatInitGithub, initGithub, projectTitle, type InitGithubResult } from "./init/github.js";
import {
  FLOW_FILES,
  INIT_BRANCH,
  createInitFilesGateway,
  detectStack,
  formatInitFiles,
  initFiles,
  planFiles,
  resolveAnswers,
  sandboxNote,
  languageConflict,
  workflowsRepoConflict,
  type Ask,
  type InitAnswers,
} from "./init/files.js";
import { REPO_CONFIG_PATH, parseRepoConfig, type RepoConfig, type RepoFiles } from "./config/repo-config.js";
import { formatInitRunner, initRunner, parseRunnerRelease, readPlistTemplate } from "./init/runner.js";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, dirname } from "node:path";
import { TOKEN_ROTATION_TITLES, readTokenExpiration } from "./github/token-expiry.js";
import { collectStatus, formatStatus, type StatusReport } from "./orchestrator/status.js";
import { readRecentRuns } from "./sandbox/run-log.js";
import type { TokenProbe } from "./orchestrator/maintain.js";
import { createMaintenanceActions } from "./orchestrator/maintenance-actions.js";
import { createMaintenanceFs, findOpenIssueByTitles, maintain, type MaintenanceReport } from "./orchestrator/maintain.js";
import { createPreviousWorkLookup } from "./orchestrator/previous-work.js";
import { recoverTask, type RecoverDeps, type RecoverResult } from "./orchestrator/recover.js";
import { requestReview, type ReviewResult } from "./orchestrator/review.js";
import { runTask, type RunDeps, type RunResult } from "./orchestrator/run.js";
import { renderShow } from "./orchestrator/show.js";
import { createWorkspace } from "./orchestrator/workspace.js";
import { createSandboxAgent } from "./sandbox/agent-runner.js";
import { createSandboxState } from "./sandbox/lifecycle.js";
import { formatSandboxList, listSandboxes, resetSandbox } from "./orchestrator/sandbox-admin.js";
import { repoPaths, repoSandboxName } from "./config/paths.js";
import { agentGitIdentity } from "./sandbox/prompts.js";
import { createMirrorDeps, syncMirror } from "./sandbox/mirror.js";
import { createRunLog } from "./sandbox/run-log.js";
import { createSbxClient } from "./sandbox/sbx.js";
import { createLockfLocker, createSlots, slotOwners, waitForSlot } from "./sandbox/slots.js";
import { readRunProgress, type RunProgress } from "./sandbox/run-progress.js";
import { createCommandRunner, runChecked, type CommandRunner } from "./system/command.js";
import { formatRepath, repathPreflight, repathRunners } from "./runner/repath.js";
import { runnerMessages } from "./runner/messages.js";
import { doctorExitCode, formatDoctor, type CurrentRuntime, type RunnerRuntime, type TemplateImage } from "./doctor/checks.js";
import { runDoctor, type DoctorDeps } from "./doctor/doctor.js";
import { runMacDoctor } from "./doctor/mac.js";
import { doctorMessages } from "./doctor/messages.js";
import { initMessages } from "./init/messages.js";
import { cliMessages } from "./messages.js";
import { dispatchWorkflow } from "./github/dispatch.js";
import { INIT_SCOPES, READ_SCOPES, parseScopes, readTokenScopes, requireScopes } from "./github/scopes.js";
import { checkAgentToken, formatTokenCheck } from "./doctor/token-check.js";
import { VERSION } from "./version.js";

export type SimulatedOutcome = "success" | "failure";

export interface RunCommandOptions {
  issue: number;
  /** Sin valor se usa el agente real (Claude Code en Docker Sandbox). */
  simulate?: SimulatedOutcome;
  sender?: string;
  /** Reemplaza `agent.timeoutMinutes` del config (pruebas de diagnóstico). */
  timeoutMinutes?: number;
}

/** `<AGENT_HOME>/config.env`; que no exista no es un error. */
function readMacConfigFile(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

/** Configuración de la Mac: el entorno más el archivo global `config.env` (el entorno gana). */
function loadMac(env: Record<string, string | undefined>) {
  return loadMacConfig(withMacConfigFile(env, readMacConfigFile));
}

/** Variables de la Mac + `.github/agent-runner.yml` leído desde la rama por defecto del repositorio. */
export async function loadConfig(env: Record<string, string | undefined> = process.env): Promise<Config> {
  const mac = loadMac(env);
  const octokit = new Octokit({ auth: mac.github.token });
  return combineConfig(mac, await loadRepoConfig(createRepoFiles(octokit, mac.github)));
}

/**
 * Para los comandos que lanza Actions (`run`, `close`, `review`, `recover`, `maintain`, `show`):
 * lo que escriben lo ve el repo, así que usan su idioma (`language` del config) y no el de la Mac.
 */
async function loadRepoCommandConfig(): Promise<Config> {
  const config = await loadConfig();
  setLang(config.language);
  return config;
}

/** Composición: arma las dependencias reales a partir de la configuración. */
export function createRunDeps(
  config: Config,
  simulate: SimulatedOutcome | undefined,
  env: Record<string, string | undefined> = process.env,
): RunDeps {
  const octokit = new Octokit({ auth: config.github.token });
  const repo = { owner: config.github.owner, repo: config.github.repo };
  const project = { owner: config.github.projectOwner, number: config.github.projectNumber };
  // Los logs van a stderr para que stdout quede solo con el resultado.
  const log = (message: string) => console.error(`[agent-runner] ${message}`);

  return {
    config,
    issues: createIssueGateway(octokit, repo),
    labels: createLabelGateway(octokit, repo),
    board: createBoard(createProjectGateway(octokit, repo), project, config.statuses),
    comments: createCommentGateway(octokit, repo),
    agent: simulate ? createSimulatedAgent(simulate) : createRealAgent(config, octokit, log),
    workspace: createWorkspace(config.workDir),
    branches: createBranchFinder(octokit, repo),
    visibility: createRepoVisibility(octokit, repo),
    run: runContextFromEnv(env),
    log,
    ...(simulate
      ? {}
      : {
          previousWork: createPreviousWorkLookup({
            branches: createBranchFinder(octokit, repo),
            pulls: createPullRequestFinder(octokit, repo),
            reviews: createPullRequestReviewReader(octokit, repo),
            log,
          }),
        }),
  };
}

/** Cada cuánto se reintenta tomar un lugar del límite global. */
const SLOT_POLL_MS = 15_000;

function createRealAgent(config: Config, octokit: Octokit, log: (message: string) => void): AgentRunner {
  const runner = createCommandRunner();
  const { owner, repo, token } = config.github;
  const { agent } = config;

  return createSandboxAgent(
    {
      sbx: createSbxClient(runner),
      syncMirror: (branch) =>
        syncMirror(createMirrorDeps(runner), { path: agent.mirrorDir, owner, repo, token, branch }),
      pulls: createPullRequestFinder(octokit, { owner, repo }),
      modelFor: (task) => selectModel(task.labels, agent.model, log),
      // La cuenta dueña del token del agente firma sus commits (correo noreply); con el token del agente.
      gitIdentity: async () => {
        const { data } = await new Octokit({ auth: requireSandboxToken(config) }).rest.users.getAuthenticated();
        return agentGitIdentity(data);
      },
      mainGuard: createMainGuard(octokit, { owner, repo }),
      branches: createBranchFinder(octokit, { owner, repo }),
      runLog: createRunLog(agent.logsDir),
      sandboxState: createSandboxState(agent.sandboxStateFile),
      acquireSlot: (issue) => {
        const slots = createSlots({ dir: agent.slotsDir, max: agent.maxConcurrent, locker: createLockfLocker() });
        const comments = createCommentGateway(octokit, { owner, repo });
        const slotOwner = { repo: `${owner}/${repo}`, issue, pid: process.pid, startedAt: new Date().toISOString() };
        return waitForSlot(slots, slotOwner, {
          waitMs: agent.slotWaitMinutes * 60_000,
          pollMs: SLOT_POLL_MS,
          now: () => Date.now(),
          sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
          onWait: async () => {
            log(cliMessages().errors.waitingSlot(issue, agent.slotWaitMinutes));
            await comments.createComment(
              issue,
              commentTemplates.waitingForSlot(runContextFromEnv(process.env), agent.maxConcurrent, agent.slotWaitMinutes),
            );
          },
        });
      },
      now: () => Date.now(),
      log,
    },
    {
      owner,
      repo,
      base: agent.baseBranch,
      maxTurns: agent.maxTurns,
      timeoutMs: agent.timeoutMs,
      keepSandbox: agent.keepSandbox,
      sandboxName: agent.sandboxName,
      maxAgeDays: agent.sandboxMaxAgeDays,
      protectedBranches: config.protectedBranches,
      protectedPaths: config.agent.protectedPaths,
      sandbox: config.sandbox,
      maxConcurrent: agent.maxConcurrent,
      slotWaitMinutes: agent.slotWaitMinutes,
      template: config.sandbox.template,
      sandboxToken: requireSandboxToken(config),
    },
  );
}

export async function runCommand({ issue, simulate, sender, timeoutMinutes }: RunCommandOptions): Promise<RunResult> {
  const config = withTimeoutMinutes(await loadRepoCommandConfig(), timeoutMinutes);
  // Se arma (y valida el token del agente) antes de tocar el issue.
  const deps = createRunDeps(config, simulate);
  return runTask(deps, issue, sender === undefined ? {} : { sender });
}

export async function closeCommand({ issue }: { issue: number }): Promise<CloseResult> {
  const config = await loadRepoCommandConfig();
  const octokit = new Octokit({ auth: config.github.token });
  const repo = { owner: config.github.owner, repo: config.github.repo };
  return cleanupClosedTask(
    {
      config,
      issues: createIssueGateway(octokit, repo),
      labels: createLabelGateway(octokit, repo),
      branches: createBranchFinder(octokit, repo),
      pulls: createPullRequestFinder(octokit, repo),
      log: (message) => console.error(`[agent-runner] ${message}`),
    },
    issue,
  );
}

/** Solo necesita el token y el repositorio; del `.github/agent-runner.yml` solo toma el idioma, si lo puede leer. */
export async function mergedCommand({ pr }: { pr: number }): Promise<MergedResult> {
  const { github } = loadMac(process.env);
  const octokit = new Octokit({ auth: github.token });
  const language = await readRepoLanguage(createRepoFiles(octokit, github));
  if (language) setLang(language);
  const repo = { owner: github.owner, repo: github.repo };
  const issues = createIssueGateway(octokit, repo);
  return closeMergedTask(
    {
      repo: `${github.owner}/${github.repo}`,
      pulls: createPullRequestReader(octokit, repo),
      issues,
      closeIssue: createIssueCloser(octokit, repo).close,
      comments: createCommentGateway(octokit, repo),
      run: runContextFromEnv(process.env),
      log: (message) => console.error(`[agent-runner] ${message}`),
    },
    pr,
  );
}

/** `agent:ready` en un PR del agente: valida y releva la petición al issue de la tarea. */
export async function reviewCommand({ pr, sender }: { pr: number; sender: string }): Promise<ReviewResult> {
  const config = await loadRepoCommandConfig();
  const octokit = new Octokit({ auth: config.github.token });
  const repo = { owner: config.github.owner, repo: config.github.repo };
  const project = { owner: config.github.projectOwner, number: config.github.projectNumber };
  return requestReview(
    {
      repo: `${repo.owner}/${repo.repo}`,
      allowlist: config.allowlist,
      labels: config.labels,
      pulls: createPullRequestReader(octokit, repo),
      issues: createIssueGateway(octokit, repo),
      labelGateway: createLabelGateway(octokit, repo),
      board: createBoard(createProjectGateway(octokit, repo), project, config.statuses),
      comments: createCommentGateway(octokit, repo),
      reviews: createPullRequestReviewReader(octokit, repo),
      run: runContextFromEnv(process.env),
      log: (message) => console.error(`[agent-runner] ${message}`),
    },
    pr,
    { sender },
  );
}

function createRecoverDeps(config: Config, octokit: Octokit): RecoverDeps {
  const repo = { owner: config.github.owner, repo: config.github.repo };
  const project = { owner: config.github.projectOwner, number: config.github.projectNumber };
  return {
    config,
    issues: createIssueGateway(octokit, repo),
    labels: createLabelGateway(octokit, repo),
    board: createBoard(createProjectGateway(octokit, repo), project, config.statuses),
    comments: createCommentGateway(octokit, repo),
    sbx: createSbxClient(createCommandRunner()),
    branches: createBranchFinder(octokit, repo),
    pulls: createPullRequestFinder(octokit, repo),
    run: runContextFromEnv(),
    log: (message) => console.error(`[agent-runner] ${message}`),
  };
}

export async function recoverCommand({ issue }: { issue: number }): Promise<RecoverResult> {
  const config = await loadRepoCommandConfig();
  return recoverTask(createRecoverDeps(config, new Octokit({ auth: config.github.token })), issue);
}

/** Tokens vigilados: solo se expone su nombre, nunca el valor. */
function tokenProbes(config: Config, octokit: Octokit): TokenProbe[] {
  const sandboxToken = config.agent.sandboxToken;
  return [
    { name: "AGENT_GH_TOKEN", expiresAt: () => readTokenExpiration(octokit) },
    ...(sandboxToken
      ? [{ name: "AGENT_SANDBOX_GH_TOKEN", expiresAt: () => readTokenExpiration(new Octokit({ auth: sandboxToken })) }]
      : []),
  ];
}

const RECENT_RUNS = 5;

export async function statusCommand(): Promise<{ text: string; json: StatusReport }> {
  const config = await loadConfig();
  const octokit = new Octokit({ auth: config.github.token });
  const status = await collectStatus({
    config,
    openIssuesWithLabel: createMaintenanceGateway(octokit, config.github).openIssuesWithLabel,
    sbx: createSbxClient(createCommandRunner()),
    recentRuns: () => readRecentRuns(config.agent.logsDir, RECENT_RUNS),
    tokens: tokenProbes(config, octokit),
    slots: () =>
      createSlots({ dir: config.agent.slotsDir, max: config.agent.maxConcurrent, locker: createLockfLocker() }).status(),
    now: () => Date.now(),
  });
  return { text: formatStatus(status), json: status };
}

export async function maintainCommand({ dryRun }: { dryRun: boolean }): Promise<MaintenanceReport> {
  const config = await loadRepoCommandConfig();
  const octokit = new Octokit({ auth: config.github.token });
  const recoverDeps = createRecoverDeps(config, octokit);
  const gateway = createMaintenanceGateway(octokit, config.github);
  const { labels } = config;
  return maintain(
    {
      config,
      sbx: createSbxClient(createCommandRunner()),
      sandboxState: createSandboxState(config.agent.sandboxStateFile),
      fs: createMaintenanceFs(),
      github: {
        ...gateway,
        recover: (issue) => recoverTask(recoverDeps, issue),
        ...createMaintenanceActions(recoverDeps),
        orchestratorComments: (issue) => recoverDeps.issues.listComments(issue),
      },
      tokens: tokenProbes(config, octokit),
      now: () => Date.now(),
      log: recoverDeps.log,
    },
    { dryRun },
  );
}

export async function showCommand({ issue }: { issue: number }): Promise<string> {
  const config = await loadRepoCommandConfig();
  const octokit = new Octokit({ auth: config.github.token });
  const task = await fetchTask(createIssueGateway(octokit, config.github), issue);
  return renderShow(task, config.allowlist);
}

/** Archivos del flujo y nombres de la raíz en la rama por defecto (nada si el repo está vacío). */
async function readFlowState(
  octokit: Octokit,
  { owner, repo }: { owner: string; repo: string },
  files: RepoFiles,
  branch: string | undefined,
) {
  const read = async (path: string) => (branch ? files.read(path, branch) : undefined);
  const existing: Record<string, string | undefined> = {};
  for (const path of [REPO_CONFIG_PATH, ...FLOW_FILES, "CLAUDE.md"]) existing[path] = await read(path);
  const rootNames = branch
    ? await octokit.rest.repos
        .getContent({ owner, repo, path: "", ref: branch })
        .then(({ data }) => (Array.isArray(data) ? data.map((entry) => entry.name) : []))
    : [];
  return { existing, rootNames, read };
}

const answersFromConfig = (current: RepoConfig): InitAnswers => ({
  allowlist: current.allowlist,
  base: current.pullRequest.base,
  protectedBranches: current.protectedBranches,
  model: current.agent.model,
  ...current.sandbox,
  workflowsRepo: current.workflows.repo,
  language: current.language,
});

/** Entorno de `init` y `doctor` en la Mac: AGENT_REPO del argumento y, sin GH_TOKEN, la sesión de `gh`. */
/** El token sale por stdout y no se registra; sin gh o sin sesión, undefined. */
async function ghAuthToken() {
  const result = await createCommandRunner()
    .run("gh", ["auth", "token"])
    .catch(() => undefined);
  return result?.exitCode === 0 ? result.stdout : undefined;
}

/** Sin gh o sin sesión, loadMacConfig avisa que falta GH_TOKEN. */
async function macEnv(repo: string) {
  return withGhCliToken({ ...process.env, AGENT_REPO: repo }, ghAuthToken);
}

export interface InitCommandOptions {
  repo: string;
  dryRun: boolean;
  /** Sin preguntas: valores sugeridos y opciones. */
  yes: boolean;
  answers: Partial<InitAnswers>;
}

/**
 * `init owner/name`: lado de GitHub (etiquetas, Project, ajustes) y archivos del flujo (PR, o commit
 * directo si el repo está vacío). Solo necesita GH_TOKEN, con el scope `workflow` para los workflows.
 */
export async function initCommand({ repo, dryRun, yes, answers: flags }: InitCommandOptions, ask?: Ask) {
  const mac = loadMac(await macEnv(repo));
  const octokit = new Octokit({ auth: mac.github.token });
  // Antes de tocar nada: sin los scopes, init fallaría a medias con un error de la API.
  requireScopes(await readTokenScopes(octokit), dryRun ? READ_SCOPES : INIT_SCOPES, dryRun ? "init --dry-run" : "init");
  const files = createRepoFiles(octokit, mac.github);
  const githubGateway = createInitGithubGateway(octokit, mac.github, files);
  // Primero solo se lee GitHub (rama por defecto, repo vacío); las etiquetas y columnas se crean
  // después, cuando ya se conoce el idioma del repo.
  const probe = await initGithub(githubGateway, repo, { dryRun: true });
  if (probe.outcome === "refused") return { text: formatInitGithub(probe), refused: true };

  const branch = probe.defaultBranch;
  const { existing, rootNames, read } = await readFlowState(octokit, mac.github, files, probe.empty ? undefined : branch);

  // Con un agent-runner.yml existente se conservan sus valores y no se pregunta nada.
  let answers: InitAnswers;
  const config = existing[REPO_CONFIG_PATH];
  if (config !== undefined) {
    answers = answersFromConfig(parseRepoConfig(config, cliMessages().config.branch(branch)));
    const conflict =
      workflowsRepoConflict(answers.workflowsRepo!, flags.workflowsRepo) ??
      languageConflict(answers.language!, flags.language);
    if (conflict) throw new ConfigError(conflict);
  } else {
    const stack = await detectStack({ names: rootNames, read });
    for (const note of stack.notes) console.error(`[agent-runner] ${note}`);
    const { data: viewer } = await octokit.rest.users.getAuthenticated();
    const base = branch ?? "main";
    const { notes: _notes, ...suggested } = stack;
    answers = await resolveAnswers(
      { allowlist: [viewer.login], base, protectedBranches: [base], model: "claude-opus-5-5", language: "en", ...suggested },
      flags,
      yes ? undefined : ask,
    );
    const note = sandboxNote(answers);
    if (note) console.error(`[agent-runner] ${note}`);
    if (!answers.protectedBranches.includes(answers.base)) {
      console.error(`[agent-runner] ${initMessages().files.baseNotProtected(answers.base)}`);
    }
    // `run` bloquea las tareas si la rama destino no existe; se avisa ahora, sin impedir init.
    if (branch && !probe.empty && answers.base !== branch) {
      const exists = await createBranchFinder(octokit, mac.github).find(answers.base);
      if (!exists) {
        console.error(`[agent-runner] ${initMessages().files.baseMissing(answers.base, repo)}`);
      }
    }
  }

  const github = await initGithub(githubGateway, repo, { dryRun, language: answers.language ?? "es" });
  if (github.outcome === "refused") return { text: formatInitGithub(github), refused: true };
  const result = await initFiles(
    createInitFilesGateway(octokit, mac.github),
    {
      repo,
      project: github.project ?? { number: 0, url: initMessages().github.projectPending, title: projectTitle(repo) },
      answers,
      existing,
      hasAgentsMd: rootNames.includes("AGENTS.md"),
    },
    { empty: github.empty, defaultBranch: branch, dryRun },
  );
  // Runner y secrets: init solo escribe el script; los cambios en la Mac los ejecuta la persona.
  const runner = await initRunner(
    {
      home: process.env.AGENT_HOME ?? join(homedir(), ".agent-runner"),
      legacyDir: join(homedir(), "actions-runner"),
      async release() {
        const { data } = await octokit.rest.repos.getLatestRelease({ owner: "actions", repo: "runner" });
        return parseRunnerRelease(data.tag_name, data.body ?? "");
      },
      readFile: (path) => readFile(path, "utf8").catch(() => undefined),
      async writeScript(path, content) {
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, content, { mode: 0o700 });
      },
      async secretNames() {
        const { data } = await octokit.rest.actions.listRepoSecrets({ owner: mac.github.owner, repo: mac.github.repo });
        return data.secrets.map((secret) => secret.name);
      },
      plistTemplate: readPlistTemplate,
    },
    repo,
    { dryRun },
  );

  return {
    text: [formatInitGithub(github), formatInitFiles(result), formatInitRunner(runner)].join("\n\n"),
    refused: false,
  };
}

/** `init` desde la terminal: pregunta (por stderr) solo si stdin es una terminal. */
export async function initCommandWithPrompts(options: InitCommandOptions) {
  if (!process.stdin.isTTY) return initCommand(options);
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return await initCommand(options, (question, suggestion) =>
      prompt.question(`${question}${suggestion ? ` [${suggestion}]` : ""}: `),
    );
  } finally {
    prompt.close();
  }
}

/** `sandbox reset`: con `repo`, actúa sobre ese repositorio en lugar de AGENT_REPO. */
export async function sandboxResetCommand({ repo, force }: { repo?: string; force: boolean }) {
  const mac = loadMac(repo ? { ...process.env, AGENT_REPO: repo } : process.env);
  const octokit = new Octokit({ auth: mac.github.token });
  return resetSandbox(
    {
      sandboxName: mac.agent.sandboxName,
      sbx: createSbxClient(createCommandRunner()),
      sandboxState: createSandboxState(mac.agent.sandboxStateFile),
      workingIssues: () => createMaintenanceGateway(octokit, mac.github).openIssuesWithLabel(LABELS.working),
      log: (message) => console.error(`[agent-runner] ${message}`),
    },
    { force },
  );
}

/** `sandbox ls`: no necesita token ni repositorio; lee los metadatos de `AGENT_HOME`. */
export async function sandboxLsCommand(env: Record<string, string | undefined> = process.env): Promise<string> {
  const home = env.AGENT_HOME ?? join(env.HOME ?? homedir(), ".agent-runner");
  const rows = await listSandboxes({
    sbx: createSbxClient(createCommandRunner()),
    states: async () => {
      const states = [];
      for (const owner of await subdirs(home)) {
        for (const repo of await subdirs(join(home, owner))) {
          const meta = await createSandboxState(repoPaths(home, owner, repo).sandboxState).read();
          states.push({ repo: `${owner}/${repo}`, sandbox: repoSandboxName(owner, repo), meta });
        }
      }
      return states;
    },
    now: () => Date.now(),
  });
  return formatSandboxList(rows);
}

/**
 * `progress` (Fase 10): no necesita token; lee el log de eventos y los lugares de `AGENT_HOME`.
 * El repositorio viene de `--repo` o de AGENT_REPO.
 */
export async function progressCommand(
  { issue, repo }: { issue: number; repo?: string },
  env: Record<string, string | undefined> = process.env,
): Promise<{ repo: string; run?: RunProgress }> {
  const target = repo ?? env.AGENT_REPO?.trim();
  if (!target) throw new ConfigError(cliMessages().errors.noRepo);
  const [owner, name] = target.split("/");
  if (!owner || !name) throw new ConfigError(cliMessages().errors.badRepo(target));
  const home = env.AGENT_HOME ?? join(env.HOME ?? homedir(), ".agent-runner");
  const run = await readRunProgress(
    {
      logsDir: repoPaths(home, owner, name).logs,
      repo: target,
      busy: () => slotOwners(join(home, "slots"), createLockfLocker()),
    },
    issue,
  );
  return { repo: target, ...(run ? { run } : {}) };
}

async function subdirs(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

const DOCTOR_TIMEOUT_MS = 15 * 60_000;
const DOCTOR_POLL_MS = 10_000;
/** Herramientas que el runner debe encontrar con el PATH de `.path`. */
const RUNNER_BINS = ["node", "agent-runner", "gh", "git", "docker", "sbx"];

/** Primer `<dir>/<bin>` ejecutable de `entries`, como lo resuelve el PATH; undefined si no está. */
async function findInPath(entries: readonly string[], bin: string): Promise<string | undefined> {
  for (const dir of entries) {
    const path = join(dir, bin);
    if (await access(path, constants.X_OK).then(() => true, () => false)) return path;
  }
  return undefined;
}

const pathEntries = (text: string | undefined) => (text ?? "").trim().split(":").filter(Boolean);

/** `node` y `agent-runner` que ejecuta un runner con el PATH de su `.path` (el CLI, con ese node). */
async function runnerRuntime(runner: CommandRunner, entries: readonly string[]): Promise<RunnerRuntime | undefined> {
  const node = await findInPath(entries, "node");
  if (!node) return undefined;
  const version = async (args: string[]) => {
    const result = await runner.run(node, args, { timeoutMs: 30_000 }).catch(() => undefined);
    return result?.exitCode === 0 ? result.stdout.trim().replace(/^v/, "") : undefined;
  };
  const cliPath = await findInPath(entries, "agent-runner");
  const cliVersion = cliPath ? await version([cliPath, "--version"]) : undefined;
  return {
    node,
    nodeReal: await realpath(node),
    nodeVersion: (await version(["--version"])) ?? "?",
    cli: cliPath ? { path: cliPath, version: cliVersion ?? "?" } : undefined,
  };
}

/** Repos con runner registrado en `home` (`<owner>/<repo>/runner/.runner`). */
async function activeRepos(home: string): Promise<string[]> {
  const repos: string[] = [];
  for (const owner of await subdirs(home)) {
    for (const name of await subdirs(join(home, owner))) {
      const registered = await access(join(home, owner, name, "runner", ".runner")).then(
        () => true,
        () => false,
      );
      if (registered) repos.push(`${owner}/${name}`);
    }
  }
  return repos;
}

/** El node (ruta real) y el CLI de esta terminal. */
async function currentRuntime(): Promise<CurrentRuntime> {
  return { node: await realpath(process.execPath), nodeVersion: process.versions.node, version: VERSION };
}

/** `agent-runner runner repath`: el PATH de esta terminal en el `.path` de cada runner (D6, Fase 12). */
export async function runnerRepathCommand({ repo, wait }: { repo?: string; wait: boolean }) {
  const m = runnerMessages();
  const runner = createCommandRunner();
  const path = process.env.PATH ?? "";
  const entries = pathEntries(path);
  const nodePath = await findInPath(entries, "node");
  const missingBins: string[] = [];
  for (const bin of RUNNER_BINS.filter((bin) => bin !== "node" && bin !== "agent-runner")) {
    if (!(await findInPath(entries, bin))) missingBins.push(bin);
  }
  const problems = repathPreflight({
    nodeVersion: process.versions.node,
    execNode: await realpath(process.execPath),
    pathNode: nodePath ? { path: nodePath, real: await realpath(nodePath) } : undefined,
    pathCli: await findInPath(entries, "agent-runner"),
    missingBins,
    version: VERSION,
    path,
  });
  if (problems.length > 0) return { text: [m.refused, ...problems.map((problem) => `  - ${problem}`)].join("\n"), ok: false };

  const home = process.env.AGENT_HOME ?? join(homedir(), ".agent-runner");
  const dir = (name: string) => join(home, name, "runner");
  const token = (await withGhCliToken(process.env, ghAuthToken)).GH_TOKEN;
  const octokit = new Octokit({ auth: token });
  const results = await repathRunners(
    {
      repos: async () => (repo ? [repo] : activeRepos(home)),
      readPath: (name) => readFile(join(dir(name), ".path"), "utf8").catch(() => undefined),
      async writePath(name, text) {
        // La versión anterior queda en .path.previous por si hay que volver atrás.
        const previous = await readFile(join(dir(name), ".path"), "utf8");
        await writeFile(join(dir(name), ".path.previous"), previous);
        await writeFile(join(dir(name), ".path"), text);
      },
      async busy(name) {
        const [owner, repoName] = name.split("/") as [string, string];
        const { data } = await octokit.rest.actions.listSelfHostedRunnersForRepo({ owner, repo: repoName });
        return data.runners.some((item) => item.busy);
      },
      async restart(name) {
        await runChecked(runner, "./svc.sh", ["stop"], { cwd: dir(name), timeoutMs: 60_000 });
        await runChecked(runner, "./svc.sh", ["start"], { cwd: dir(name), timeoutMs: 60_000 });
      },
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: () => Date.now(),
    },
    { path, wait, waitMs: 60 * 60_000, pollMs: 15_000 },
  );
  return { text: formatRepath(results), ok: results.every((r) => r.status === "updated" || r.status === "current") };
}

/** Entradas de la carpeta de skills de sbx (se monta en todos los sandboxes); undefined si no existe. */
async function sbxSkillsEntries(): Promise<string[] | undefined> {
  const dir = join(homedir(), "Library", "Application Support", "com.docker.sandboxes", "sandboxes", "agent-skills");
  return readdir(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
}

/** `doctor` sin repo: la Mac (sistema, gh, Docker, sbx, credencial de Claude, config.env y repos activos). */
async function macDoctorCommand() {
  const runner = createCommandRunner();
  const home = process.env.AGENT_HOME ?? join(homedir(), ".agent-runner");
  const token = (await withGhCliToken(process.env, ghAuthToken)).GH_TOKEN;
  const checks = await runMacDoctor({
    platform: process.platform,
    nodeVersion: process.versions.node,
    version: VERSION,
    async githubAccount() {
      if (!token) return undefined;
      const octokit = new Octokit({ auth: token });
      const { data, headers } = await octokit.request("GET /user").catch((error: { status?: number }) => {
        if (error.status === 401) throw new Error(doctorMessages().token.invalid);
        throw error;
      });
      return { login: data.login, scopes: parseScopes(headers["x-oauth-scopes"] as string | undefined) };
    },
    docker: () =>
      runner.run("docker", ["info", "--format", "{{.ServerVersion}}"], { timeoutMs: 30_000 }).catch(() => undefined),
    async sbxDiagnose() {
      const { stdout, stderr } = await runner.run("sbx", ["diagnose"], { timeoutMs: 60_000 });
      return `${stdout}\n${stderr}`;
    },
    async sbxSecrets() {
      // Solo nombres de servicio; sbx nunca muestra los valores.
      const { stdout } = await runChecked(runner, "sbx", ["secret", "ls"], { timeoutMs: 30_000 });
      return stdout;
    },
    async macConfig() {
      const path = macConfigPath(process.env);
      const text = readMacConfigFile(path);
      return { path, values: text === undefined ? undefined : parseMacConfigFile(text), runnerDir: home, runnerEnv: undefined };
    },
    sbxSkills: sbxSkillsEntries,
    repos: () => activeRepos(home),
    current: await currentRuntime(),
    async runnersNode() {
      const result = [];
      for (const repo of await activeRepos(home)) {
        const [owner, name] = repo.split("/") as [string, string];
        const text = await readFile(join(home, owner, name, "runner", ".path"), "utf8").catch(() => undefined);
        result.push({ repo, runtime: await runnerRuntime(runner, pathEntries(text)) });
      }
      return result;
    },
  });
  return { text: formatDoctor(doctorMessages().summary.mac, checks), exitCode: doctorExitCode(checks) };
}

/** `doctor owner/name`: solo lectura, salvo el diagnóstico con la prueba del token del agente. */
export async function doctorCommand({ repo, sandboxTest }: { repo: string | undefined; sandboxTest: boolean }) {
  if (repo === undefined) return macDoctorCommand();
  const mac = loadMac(await macEnv(repo));
  const octokit = new Octokit({ auth: mac.github.token });
  // Solo owner y repo: mac.github lleva el token, que no debe ir en los parámetros de una petición.
  const ref = { owner: mac.github.owner, repo: mac.github.repo };
  const files = createRepoFiles(octokit, ref);
  const runner = createCommandRunner();
  const home = process.env.AGENT_HOME ?? join(homedir(), ".agent-runner");
  const runnerDir = join(home, ref.owner, ref.repo, "runner");
  const readText = (path: string) => readFile(path, "utf8").catch(() => undefined);

  const scopes = readTokenScopes(octokit);
  let github: Promise<InitGithubResult> | undefined;
  // Las descripciones de etiquetas y columnas se comparan en el idioma del repo.
  const readGithub = () =>
    (github ??= readRepoLanguage(files).then((language) =>
      initGithub(createInitGithubGateway(octokit, ref, files), repo, { dryRun: true, language: language ?? "es" }),
    ));
  const defaultBranch = async () => {
    const result = await readGithub();
    return result.outcome === "done" && !result.empty ? result.defaultBranch : undefined;
  };

  const deps: DoctorDeps = {
    tokenScopes: () => scopes,
    repo,
    version: VERSION,
    github: readGithub,
    async files() {
      const result = await readGithub();
      const branch = await defaultBranch();
      const { existing, rootNames } = await readFlowState(octokit, ref, files, branch);
      const { data: pulls } = await octokit.rest.pulls.list({ ...ref, state: "open", head: `${ref.owner}:${INIT_BRANCH}` });
      const base = { repo, defaultBranch: branch, initPr: pulls[0]?.html_url, planned: [] };
      const text = existing[REPO_CONFIG_PATH];
      if (text === undefined) return { input: { ...base, config: { found: false as const } }, template: undefined };
      let config: RepoConfig;
      try {
        config = parseRepoConfig(text, cliMessages().config.branch(branch));
      } catch (error) {
        return { input: { ...base, config: { found: true as const, error: (error as Error).message } }, template: undefined };
      }
      const target = config.pullRequest.base;
      const baseExists = target === branch || (await createBranchFinder(octokit, ref).find(target)) !== undefined;
      const project = result.outcome === "done" ? result.project : undefined;
      const planned = planFiles({
        repo,
        project: project ?? { number: config.project, url: "", title: projectTitle(repo) },
        answers: answersFromConfig(config),
        existing,
        hasAgentsMd: rootNames.includes("AGENTS.md"),
      });
      return {
        input: { ...base, planned, config: { found: true as const, base: target, baseExists } },
        template: config.sandbox.template,
        workflowsRepo: config.workflows.repo,
        network: config.sandbox.network,
        mcp: config.sandbox.mcp,
        protectedPaths: config.agent.protectedPaths,
      };
    },
    async secretNames() {
      const { data } = await octokit.rest.actions.listRepoSecrets(ref);
      return data.secrets.map((secret) => secret.name);
    },
    async tokenIssue() {
      const issue = await findOpenIssueByTitles(createMaintenanceGateway(octokit, ref), TOKEN_ROTATION_TITLES);
      return issue && { ...issue, url: `https://github.com/${repo}/issues/${issue.number}` };
    },
    async workflowsAccess(workflowsRepo) {
      const [owner, name] = workflowsRepo.split("/") as [string, string];
      const visibility = await octokit.rest.repos
        .get({ owner, repo: name })
        .then(({ data }) => data.visibility ?? (data.private ? "private" : "public"))
        .catch(() => undefined);
      if (visibility === undefined || visibility === "public") return { visibility };
      const level = await octokit
        .request("GET /repos/{owner}/{repo}/actions/permissions/access", { owner, repo: name })
        .then(({ data }) => (data as { access_level?: string }).access_level)
        .catch(() => undefined);
      return { visibility, level };
    },
    async actionsPolicy() {
      try {
        const { data } = await octokit.rest.actions.getGithubActionsPermissionsRepository(ref);
        const patterns =
          data.allowed_actions === "selected"
            ? (await octokit.rest.actions.getAllowedActionsRepository(ref)).data.patterns_allowed
            : undefined;
        return {
          enabled: data.enabled,
          allowedActions: data.allowed_actions,
          shaPinningRequired: (data as { sha_pinning_required?: boolean }).sha_pinning_required,
          patterns,
        };
      } catch {
        return undefined;
      }
    },
    async packageWorkflows(workflowsRepo, workflowsRef) {
      const [owner, name] = workflowsRepo.split("/") as [string, string];
      const { data } = await octokit.rest.repos.getContent({ owner, repo: name, path: ".github/workflows", ref: workflowsRef });
      const workflows: Record<string, string> = {};
      for (const entry of Array.isArray(data) ? data : []) {
        if (!entry.name.endsWith(".yml")) continue;
        const { data: file } = await octokit.rest.repos.getContent({ owner, repo: name, path: entry.path, ref: workflowsRef });
        if ("content" in file) workflows[entry.path] = Buffer.from(file.content, "base64").toString("utf8");
      }
      return workflows;
    },
    async runnerLocal() {
      const legacyText = await readText(join(homedir(), "actions-runner", ".runner"));
      const servicePath = (await readText(join(runnerDir, ".service")))?.trim() || undefined;
      const plist = servicePath ? await readText(servicePath) : undefined;
      const loaded = servicePath
        ? (await runner.run("launchctl", ["list", basename(servicePath, ".plist")], { timeoutMs: 10_000 })).exitCode === 0
        : false;
      const entries = pathEntries(await readText(join(runnerDir, ".path")));
      const missingBins: string[] = [];
      for (const bin of RUNNER_BINS) if (!(await findInPath(entries, bin))) missingBins.push(bin);
      return {
        repo,
        dir: runnerDir,
        runnerFile: await readText(join(runnerDir, ".runner")),
        legacy: legacyText?.includes(`"https://github.com/${repo}"`) ?? false,
        servicePath,
        plist,
        loaded,
        missingBins,
        runtime: await runnerRuntime(runner, entries),
        current: await currentRuntime(),
      };
    },
    async macConfig() {
      const path = macConfigPath(process.env);
      const text = readMacConfigFile(path);
      return {
        path,
        values: text === undefined ? undefined : parseMacConfigFile(text),
        runnerDir,
        runnerEnv: await readText(join(runnerDir, ".env")),
      };
    },
    async runners() {
      const { data } = await octokit.rest.actions.listSelfHostedRunnersForRepo(ref);
      return data.runners.map((r) => ({ name: r.name, status: r.status, busy: r.busy, labels: r.labels.map((l) => l.name) }));
    },
    async templates() {
      const { stdout } = await runChecked(runner, "sbx", ["template", "ls", "--json"], { timeoutMs: 30_000 });
      return (JSON.parse(stdout) as { images?: TemplateImage[] }).images ?? [];
    },
    async sandboxNetwork() {
      const sbx = createSbxClient(runner);
      const name = repoSandboxName(ref.owner, ref.repo);
      if (!(await sbx.list()).includes(name)) return { exists: false, applied: [] };
      return { exists: true, applied: await sbx.networkRules(name) };
    },
    mcpRegistry: () => createSbxClient(runner).mcpRegistry(),
    sbxSkills: sbxSkillsEntries,
    async repoSkills() {
      const branch = await defaultBranch();
      if (!branch) return undefined;
      const entries = await octokit.rest.repos
        .getContent({ ...ref, path: ".claude/skills", ref: branch })
        .then(({ data }) => (Array.isArray(data) ? data : []))
        .catch((error: { status?: number }) => {
          if (error.status === 404) return undefined;
          throw error;
        });
      if (!entries) return undefined;
      const skills = [];
      for (const entry of entries.filter((item) => item.type === "dir")) {
        skills.push({ dir: entry.name, skillMd: await files.read(`.claude/skills/${entry.name}/SKILL.md`, branch) });
      }
      return skills;
    },
    async sandboxMcp() {
      const sbx = createSbxClient(runner);
      const name = repoSandboxName(ref.owner, ref.repo);
      if (!(await sbx.list()).includes(name)) return { exists: false, mode: "", servers: [] };
      return { exists: true, ...(await sbx.mcpServers(name)) };
    },
    async sbxDiagnose() {
      // sbx diagnose sale con error si algo falla; lo que importa es su salida.
      const { stdout, stderr } = await runner.run("sbx", ["diagnose"], { timeoutMs: 60_000 });
      return `${stdout}\n${stderr}`;
    },
    async dispatchDiagnose() {
      return dispatchWorkflow(octokit, ref, "agent-diagnose.yml", (await defaultBranch()) ?? "main", { check_token: true });
    },
    async runStatus(id) {
      const { data: run } = await octokit.rest.actions.getWorkflowRun({ ...ref, run_id: id });
      if (run.status !== "completed") return { status: run.status ?? "queued", conclusion: null, failedSteps: [] };
      const { data } = await octokit.rest.actions.listJobsForWorkflowRun({ ...ref, run_id: id });
      const failedSteps = data.jobs.flatMap((job) =>
        (job.steps ?? []).filter((step) => step.conclusion === "failure").map((step) => step.name),
      );
      return { status: run.status, conclusion: run.conclusion, failedSteps };
    },
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
  };

  const checks = await runDoctor(deps, { sandboxTest, timeoutMs: DOCTOR_TIMEOUT_MS, pollMs: DOCTOR_POLL_MS });
  return { text: formatDoctor(repo, checks), exitCode: doctorExitCode(checks) };
}

/** Rama inexistente para el push en seco de la prueba del token. */
const TOKEN_CHECK_BRANCH = "agent/doctor-check";

/**
 * `sandbox check-token`: la parte de doctor que necesita el secret del agente; la ejecuta
 * agent-diagnose.yml en el runner (AGENT_REPO, GH_TOKEN y AGENT_SANDBOX_GH_TOKEN por el entorno).
 */
export async function checkTokenCommand(): Promise<{ text: string; ok: boolean }> {
  const config = await loadConfig();
  const token = requireSandboxToken(config);
  const { owner, repo } = config.github;
  const runner = createCommandRunner();
  const result = await checkAgentToken(
    {
      syncMirror: () =>
        syncMirror(createMirrorDeps(runner), {
          path: config.agent.mirrorDir,
          owner,
          repo,
          token: config.github.token,
          branch: config.agent.baseBranch,
        }),
      sbx: createSbxClient(runner),
      expiresAt: () => readTokenExpiration(new Octokit({ auth: token })),
      identity: async () => agentGitIdentity((await new Octokit({ auth: token }).rest.users.getAuthenticated()).data),
      now: () => Date.now(),
    },
    {
      sandboxName: repoSandboxName(owner, repo, "doctor"),
      token,
      branch: TOKEN_CHECK_BRANCH,
      template: config.sandbox.template,
    },
  );
  return { text: formatTokenCheck(result), ok: result.ok };
}
