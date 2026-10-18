import { Octokit } from "octokit";
import { readdir } from "node:fs/promises";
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
import { createInitGithubGateway, formatInitGithub, initGithub } from "./init/github.js";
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

/** `init owner/name`: lado de GitHub (etiquetas, Project, ajustes). Solo necesita GH_TOKEN. */
export async function initCommand({ repo, dryRun }: { repo: string; dryRun: boolean }) {
  const mac = loadMacConfig({ ...process.env, AGENT_REPO: repo });
  const octokit = new Octokit({ auth: mac.github.token });
  const gateway = createInitGithubGateway(octokit, mac.github, createRepoFiles(octokit, mac.github));
  const result = await initGithub(gateway, repo, { dryRun });
  return { text: formatInitGithub(result), refused: result.outcome === "refused" };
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
