import { Octokit } from "octokit";
import { loadConfig, requireSandboxToken, type Config } from "./config/config.js";
import { selectModel } from "./config/models.js";
import { createBoard, createProjectGateway } from "./github/board.js";
import { createBranchFinder } from "./github/branches.js";
import { commentTemplates, createCommentGateway, runContextFromEnv } from "./github/comments.js";
import { createIssueGateway, fetchTask, labelNames } from "./github/issues.js";
import { applyAgentState, createLabelGateway } from "./github/labels.js";
import { createMainGuard } from "./github/main-guard.js";
import { createPullRequestFinder } from "./github/pulls.js";
import { createSimulatedAgent, type AgentRunner } from "./orchestrator/agent.js";
import { cleanupClosedTask, type CloseResult } from "./orchestrator/close.js";
import { createMaintenanceGateway } from "./github/maintenance-gateway.js";
import { readTokenExpiration } from "./github/token-expiry.js";
import { collectStatus, formatStatus, type StatusReport } from "./orchestrator/status.js";
import { readRecentRuns } from "./sandbox/run-log.js";
import type { TokenProbe } from "./orchestrator/maintain.js";
import { createMaintenanceFs, maintain, type MaintenanceReport } from "./orchestrator/maintain.js";
import { recoverTask, type RecoverDeps, type RecoverResult } from "./orchestrator/recover.js";
import { runTask, type RunDeps, type RunResult } from "./orchestrator/run.js";
import { renderShow } from "./orchestrator/show.js";
import { createWorkspace } from "./orchestrator/workspace.js";
import { createSandboxAgent } from "./sandbox/agent-runner.js";
import { AGENT_GIT_IDENTITY, agentBranch } from "./sandbox/prompts.js";
import { createMirrorDeps, syncMirror } from "./sandbox/mirror.js";
import { createRunLog } from "./sandbox/run-log.js";
import { createSbxClient } from "./sandbox/sbx.js";
import { createCommandRunner } from "./system/command.js";

export type SimulatedOutcome = "success" | "failure";

export interface RunCommandOptions {
  issue: number;
  /** Sin valor se usa el agente real (Claude Code en Docker Sandbox). */
  simulate?: SimulatedOutcome;
  sender?: string;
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

function createRealAgent(config: Config, octokit: Octokit, log: (message: string) => void): AgentRunner {
  const runner = createCommandRunner();
  const { owner, repo, token } = config.github;
  const { agent } = config;

  return createSandboxAgent(
    {
      sbx: createSbxClient(runner),
      syncMirror: () =>
        syncMirror(createMirrorDeps(runner), { reposDir: agent.reposDir, owner, repo, token, branch: agent.baseBranch }),
      pulls: createPullRequestFinder(octokit, { owner, repo }),
      modelFor: (task) => selectModel(task.labels, agent.model, log),
      mainGuard: createMainGuard(octokit, { owner, repo }, AGENT_GIT_IDENTITY.email),
      branches: createBranchFinder(octokit, { owner, repo }),
      runLog: createRunLog(agent.logsDir),
      log,
    },
    {
      owner,
      repo,
      base: agent.baseBranch,
      maxTurns: agent.maxTurns,
      timeoutMs: agent.timeoutMs,
      keepSandbox: agent.keepSandbox,
      sandboxToken: requireSandboxToken(config),
    },
  );
}

export async function runCommand({ issue, simulate, sender }: RunCommandOptions): Promise<RunResult> {
  const config = loadConfig();
  // Se arma (y valida el token del agente) antes de tocar el issue.
  const deps = createRunDeps(config, simulate);
  return runTask(deps, issue, sender === undefined ? {} : { sender });
}

export async function closeCommand({ issue }: { issue: number }): Promise<CloseResult> {
  const config = loadConfig();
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
  const config = loadConfig();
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
  const config = loadConfig();
  const octokit = new Octokit({ auth: config.github.token });
  const status = await collectStatus({
    config,
    openIssuesWithLabel: createMaintenanceGateway(octokit, config.github).openIssuesWithLabel,
    sbx: createSbxClient(createCommandRunner()),
    recentRuns: () => readRecentRuns(config.agent.logsDir, RECENT_RUNS),
    tokens: tokenProbes(config, octokit),
    now: () => Date.now(),
  });
  return { text: formatStatus(status), json: status };
}

export async function maintainCommand({ dryRun }: { dryRun: boolean }): Promise<MaintenanceReport> {
  const config = loadConfig();
  const octokit = new Octokit({ auth: config.github.token });
  const recoverDeps = createRecoverDeps(config, octokit);
  const gateway = createMaintenanceGateway(octokit, config.github);
  const { labels } = config;
  return maintain(
    {
      config,
      sbx: recoverDeps.sbx,
      fs: createMaintenanceFs(),
      github: {
        ...gateway,
        recover: (issue) => recoverTask(recoverDeps, issue),
        async retrigger(issue) {
          // Quitar y volver a poner la etiqueta (con el PAT) genera un evento labeled nuevo.
          await recoverDeps.labels.removeLabel(issue, labels.ready);
          await recoverDeps.labels.addLabels(issue, [labels.ready]);
          await recoverDeps.comments.createComment(
            issue,
            commentTemplates.expiredRequeued(recoverDeps.run, config.agent.readyExpiryHours),
          );
        },
        orchestratorComments: (issue) => recoverDeps.issues.listComments(issue),
        async retryUsageLimit(issue, attempt, max) {
          // El comentario va antes de la etiqueta, que dispara la nueva ejecución.
          await recoverDeps.comments.createComment(issue, commentTemplates.usageLimitRetry(recoverDeps.run, attempt, max));
          await recoverDeps.board.moveIssue(issue, "ready");
          const current = labelNames(await recoverDeps.issues.getIssue(issue));
          await applyAgentState(recoverDeps.labels, issue, current, "ready", labels);
        },
        async markUsageLimitExhausted(issue, max) {
          await recoverDeps.comments.createComment(issue, commentTemplates.usageLimitExhausted(recoverDeps.run, max));
        },
      },
      tokens: tokenProbes(config, octokit),
      now: () => Date.now(),
      log: recoverDeps.log,
    },
    { dryRun },
  );
}

export async function showCommand({ issue }: { issue: number }): Promise<string> {
  const config = loadConfig();
  const octokit = new Octokit({ auth: config.github.token });
  const task = await fetchTask(createIssueGateway(octokit, config.github), issue);
  return renderShow(task, config.allowlist);
}
