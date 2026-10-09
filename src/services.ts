import { Octokit } from "octokit";
import { loadConfig, type Config } from "./config/config.js";
import { createBoard, createProjectGateway } from "./github/board.js";
import { createCommentGateway, runContextFromEnv } from "./github/comments.js";
import { createIssueGateway, fetchTask } from "./github/issues.js";
import { createLabelGateway } from "./github/labels.js";
import { createSimulatedAgent } from "./orchestrator/agent.js";
import { runTask, type RunDeps, type RunResult } from "./orchestrator/run.js";
import { renderShow } from "./orchestrator/show.js";
import { createWorkspace } from "./orchestrator/workspace.js";

export type SimulatedOutcome = "success" | "failure";

export interface RunCommandOptions {
  issue: number;
  simulate: SimulatedOutcome;
  sender?: string;
}

/** Composición: arma las dependencias reales a partir de la configuración. */
export function createRunDeps(
  config: Config,
  simulate: SimulatedOutcome,
  env: Record<string, string | undefined> = process.env,
): RunDeps {
  const octokit = new Octokit({ auth: config.github.token });
  const repo = { owner: config.github.owner, repo: config.github.repo };
  const project = { owner: config.github.projectOwner, number: config.github.projectNumber };

  return {
    config,
    issues: createIssueGateway(octokit, repo),
    labels: createLabelGateway(octokit, repo),
    board: createBoard(createProjectGateway(octokit, repo), project, config.statuses),
    comments: createCommentGateway(octokit, repo),
    agent: createSimulatedAgent(simulate),
    workspace: createWorkspace(config.workDir),
    run: runContextFromEnv(env),
    // Los logs van a stderr para que stdout quede solo con el resultado.
    log: (message) => console.error(`[agent-runner] ${message}`),
  };
}

export async function runCommand({ issue, simulate, sender }: RunCommandOptions): Promise<RunResult> {
  const config = loadConfig();
  return runTask(createRunDeps(config, simulate), issue, sender === undefined ? {} : { sender });
}

export async function showCommand({ issue }: { issue: number }): Promise<string> {
  const config = loadConfig();
  const octokit = new Octokit({ auth: config.github.token });
  const task = await fetchTask(createIssueGateway(octokit, config.github), issue);
  return renderShow(task, config.allowlist);
}
