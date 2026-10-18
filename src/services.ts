import { Octokit } from "octokit";
import { readdir } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { combineConfig, LABELS, loadMacConfig, requireSandboxToken, withTimeoutMinutes, type Config } from "./config/config.js";
import { loadRepoConfig } from "./config/repo-config.js";
import { selectModel } from "./config/models.js";
import { createBoard, createProjectGateway } from "./github/board.js";
import { createBranchFinder } from "./github/branches.js";
import { commentTemplates, createCommentGateway, runContextFromEnv } from "./github/comments.js";
import { createIssueCloser, createIssueGateway, fetchTask, labelNames } from "./github/issues.js";
import { applyAgentState, createLabelGateway } from "./github/labels.js";
import { createMainGuard } from "./github/main-guard.js";
import { createPullRequestFinder, createPullRequestReader } from "./github/pulls.js";
import { createSimulatedAgent, type AgentRunner } from "./orchestrator/agent.js";
import { cleanupClosedTask, type CloseResult } from "./orchestrator/close.js";
import { closeMergedTask, type MergedResult } from "./orchestrator/merged.js";
import { createMaintenanceGateway } from "./github/maintenance-gateway.js";
import { createRepoFiles, createRepoVisibility } from "./github/repo-files.js";
import { createInitGithubGateway, formatInitGithub, initGithub, projectTitle } from "./init/github.js";
import {
  FLOW_FILES,
  createInitFilesGateway,
  detectStack,
  formatInitFiles,
  initFiles,
  resolveAnswers,
  type Ask,
  type InitAnswers,
} from "./init/files.js";
import { REPO_CONFIG_PATH, parseRepoConfig } from "./config/repo-config.js";
import { formatInitRunner, initRunner, parseRunnerRelease, readPlistTemplate } from "./init/runner.js";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { readTokenExpiration } from "./github/token-expiry.js";
import { collectStatus, formatStatus, type StatusReport } from "./orchestrator/status.js";
import { readRecentRuns } from "./sandbox/run-log.js";
import type { TokenProbe } from "./orchestrator/maintain.js";
import { createMaintenanceActions } from "./orchestrator/maintenance-actions.js";
import { createMaintenanceFs, maintain, type MaintenanceReport } from "./orchestrator/maintain.js";
import { recoverTask, type RecoverDeps, type RecoverResult } from "./orchestrator/recover.js";
import { runTask, type RunDeps, type RunResult } from "./orchestrator/run.js";
import { renderShow } from "./orchestrator/show.js";
import { createWorkspace } from "./orchestrator/workspace.js";
import { createSandboxAgent } from "./sandbox/agent-runner.js";
import { createSandboxState } from "./sandbox/lifecycle.js";
import { formatSandboxList, listSandboxes, resetSandbox } from "./orchestrator/sandbox-admin.js";
import { repoPaths, repoSandboxName } from "./config/paths.js";
import { AGENT_GIT_IDENTITY, agentBranch } from "./sandbox/prompts.js";
import { createMirrorDeps, syncMirror } from "./sandbox/mirror.js";
import { createRunLog } from "./sandbox/run-log.js";
import { createSbxClient } from "./sandbox/sbx.js";
import { createLockfLocker, createSlots, waitForSlot } from "./sandbox/slots.js";
import { createCommandRunner } from "./system/command.js";

export type SimulatedOutcome = "success" | "failure";

export interface RunCommandOptions {
  issue: number;
  /** Sin valor se usa el agente real (Claude Code en Docker Sandbox). */
  simulate?: SimulatedOutcome;
  sender?: string;
  /** Reemplaza `agent.timeoutMinutes` del config (pruebas de diagnóstico). */
  timeoutMinutes?: number;
}

/** Variables de la Mac + `.github/agent-runner.yml` leído desde la rama por defecto del repositorio. */
export async function loadConfig(env: Record<string, string | undefined> = process.env): Promise<Config> {
  const mac = loadMacConfig(env);
  const octokit = new Octokit({ auth: mac.github.token });
  return combineConfig(mac, await loadRepoConfig(createRepoFiles(octokit, mac.github)));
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
    ...(simulate ? {} : { previousWork: createPreviousWorkLookup(octokit, repo) }),
  };
}

function createPreviousWorkLookup(octokit: Octokit, repo: { owner: string; repo: string }) {
  const branches = createBranchFinder(octokit, repo);
  const pulls = createPullRequestFinder(octokit, repo);
  return async (issueNumber: number) => {
    const branch = agentBranch(issueNumber);
    const [found, pr] = await Promise.all([branches.find(branch), pulls.findOpen(branch)]);
    return { ...(found ? { branchUrl: found.url } : {}), ...(pr ? { prUrl: pr.url } : {}) };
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
      mainGuard: createMainGuard(octokit, { owner, repo }, AGENT_GIT_IDENTITY.email),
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
            log(`#${issue}: sin lugar libre; esperando hasta ${agent.slotWaitMinutes} min`);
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
  const config = withTimeoutMinutes(await loadConfig(), timeoutMinutes);
  // Se arma (y valida el token del agente) antes de tocar el issue.
  const deps = createRunDeps(config, simulate);
  return runTask(deps, issue, sender === undefined ? {} : { sender });
}

export async function closeCommand({ issue }: { issue: number }): Promise<CloseResult> {
  const config = await loadConfig();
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

/** Solo necesita el token y el repositorio: no lee `.github/agent-runner.yml`. */
export async function mergedCommand({ pr }: { pr: number }): Promise<MergedResult> {
  const { github } = loadMacConfig(process.env);
  const octokit = new Octokit({ auth: github.token });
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
  const config = await loadConfig();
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
  const config = await loadConfig();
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
  const config = await loadConfig();
  const octokit = new Octokit({ auth: config.github.token });
  const task = await fetchTask(createIssueGateway(octokit, config.github), issue);
  return renderShow(task, config.allowlist);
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
  const mac = loadMacConfig({ ...process.env, AGENT_REPO: repo });
  const octokit = new Octokit({ auth: mac.github.token });
  const files = createRepoFiles(octokit, mac.github);
  const github = await initGithub(createInitGithubGateway(octokit, mac.github, files), repo, { dryRun });
  if (github.outcome === "refused") return { text: formatInitGithub(github), refused: true };

  // Estado actual de los archivos del flujo en la rama por defecto (nada si el repo está vacío).
  const branch = github.defaultBranch;
  const read = async (path: string) => (branch && !github.empty ? files.read(path, branch) : undefined);
  const existing: Record<string, string | undefined> = {};
  for (const path of [REPO_CONFIG_PATH, ...FLOW_FILES, "CLAUDE.md"]) existing[path] = await read(path);
  const rootNames =
    branch && !github.empty
      ? await octokit.rest.repos
          .getContent({ owner: mac.github.owner, repo: mac.github.repo, path: "", ref: branch })
          .then(({ data }) => (Array.isArray(data) ? data.map((entry) => entry.name) : []))
      : [];

  // Con un agent-runner.yml existente se conservan sus valores y no se pregunta nada.
  let answers: InitAnswers;
  const config = existing[REPO_CONFIG_PATH];
  if (config !== undefined) {
    const current = parseRepoConfig(config, ` (rama ${branch})`);
    answers = {
      allowlist: current.allowlist,
      base: current.pullRequest.base,
      protectedBranches: current.protectedBranches,
      model: current.agent.model,
      ...current.sandbox,
    };
  } else {
    const stack = await detectStack({ names: rootNames, read });
    for (const note of stack.notes) console.error(`[agent-runner] ${note}`);
    const { data: viewer } = await octokit.rest.users.getAuthenticated();
    const base = branch ?? "main";
    const { notes: _notes, ...suggested } = stack;
    answers = await resolveAnswers(
      { allowlist: [viewer.login], base, protectedBranches: [base], model: "claude-opus-5-5", ...suggested },
      flags,
      yes ? undefined : ask,
    );
    if (!answers.protectedBranches.includes(answers.base)) {
      console.error(`[agent-runner] Aviso: la rama destino ${answers.base} no está en protectedBranches.`);
    }
    // `run` bloquea las tareas si la rama destino no existe; se avisa ahora, sin impedir init.
    if (branch && !github.empty && answers.base !== branch) {
      const exists = await createBranchFinder(octokit, mac.github).find(answers.base);
      if (!exists) {
        console.error(
          `[agent-runner] Aviso: la rama ${answers.base} no existe en ${repo}. Créala antes de la primera tarea ` +
            "o las tareas quedarán en Blocked.",
        );
      }
    }
  }

  const result = await initFiles(
    createInitFilesGateway(octokit, mac.github),
    {
      repo,
      project: github.project ?? { number: 0, url: "(se crea al aplicar)", title: projectTitle(repo) },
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
  const mac = loadMacConfig(repo ? { ...process.env, AGENT_REPO: repo } : process.env);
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

async function subdirs(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}
