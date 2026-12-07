# Configuration guide

[README](../README.md) · [Security](security.md) · [Troubleshooting](troubleshooting.md)

The full list of keys and variables, with their defaults, is in the README: [repository configuration](../README.md#repository-configuration-githubagent-runneryml) and [Mac configuration](../README.md#mac-configuration-environment-variables-and-configenv). This page explains how to choose the values.

## Where the settings live

| Setting | File | Applies to |
|---|---|---|
| Who can create tasks, branches, model, sandbox, language | `.github/agent-runner.yml` in each repo | That repo; versioned with its code |
| Agent limits, retries, retention | `~/.agent-runner/config.env` on the Mac | Every repo on the Mac |
| Tokens | Secrets of each repo (`AGENT_GH_TOKEN`, `AGENT_SANDBOX_GH_TOKEN`) | That repo |
| Language of the CLI on the Mac | `AGENT_LANG`, or the system language | The commands you run on the Mac |

`init` writes `.github/agent-runner.yml` the first time. After that it never touches it: edit it in a pull request like any other file. The orchestrator always reads it from the default branch, so a change applies once it's merged.

## A complete example

```yaml
# .github/agent-runner.yml
language: en

allowlist: ["alice", "bob"]
project: 3

pullRequest:
  base: "develop"
protectedBranches: ["main", "develop"]

agent:
  model: claude-opus-5-5
  timeoutMinutes: 45
  protectedPaths: [".github/", "infra/"]

sandbox:
  setup: "npm install"
  verify: "docker compose run --rm test"
```

## Who can start the agent: `allowlist`

Only issues whose author **and** whose `agent:ready` sender are in the list are processed, and only their comments reach the agent. Keep it to people who could push to the repo themselves: the text of a task is a prompt with write access to your code (see [Security](security.md#who-can-start-the-agent)).

## Branches: `pullRequest.base` and `protectedBranches`

- `pullRequest.base` is the branch the agent starts from and opens its PRs to. A task can name another one in its **Target branch** field; it must exist, or the task goes to *Blocked* without running the agent.
- `protectedBranches` are the branches the agent must never push to. After each run, the orchestrator checks them (and the target branch) for agent commits, and fails the task with `main_push` if it finds any. Include your default branch and any release branches. The default is `[pullRequest.base]`.

With a `develop` → `main` flow, use `base: "develop"` and `protectedBranches: ["main", "develop"]`. Merging a PR into `develop` closes its issue too (*Agent merged*), even though GitHub only closes issues automatically for the default branch.

## The model: `agent.model` and `model:*` labels

`agent.model` is the default for the repo: `claude-opus-5-5` (Claude Opus 5.5). A label on the issue overrides it for that task:

| Label | Model | When |
|---|---|---|
| `model:opus` | Claude Opus 5.5 | Tasks with design work or several files |
| `model:sonnet` | Claude Sonnet 5.5 | Simple, well-scoped tasks; uses less of the usage limit |

## Time and size: `agent.timeoutMinutes`

45 minutes by default. When a run times out, the comment shows the agent's latest progress. Prefer splitting large tasks into several issues over raising the limit: smaller tasks give smaller PRs that are easier to review. The workflow job has 90 minutes in total, including up to 30 waiting for a free slot, so keep the timeout well below 60.

## Paths the agent leaves alone: `agent.protectedPaths`

`[".github/"]` by default. The agent's rules tell it not to change these paths unless the task explicitly asks; review those changes with special care. `.github/workflows/` can never be changed: the agent's token has no *Workflows* permission and GitHub rejects the push.

## The sandbox environment: `setup`, `verify` and `image`

The agent runs in a Docker Sandbox with Docker inside it. It never guesses your stack or installs languages on its own: you tell it how to prepare and how to verify.

### `sandbox.setup`

Runs inside the sandbox **before Claude**, on the base branch as it is on GitHub (not the agent's branch), after the sandbox is created or reset, with a 20-minute limit. In an empty repo, or before the dependency file (`package.json`…) is merged, leave it empty: it would fail with `setup_failed`. Use it for dependencies. The sandbox is reused across tasks and keeps what git ignores (`node_modules`, build caches), so use a command that reuses what's already installed.

`init` suggests one from the files at the root of the repo, run with Docker in the matching image:

| Repo has | Suggested `image` | Suggested `setup` (inside `docker run … <image>`) |
|---|---|---|
| `package.json` + `package-lock.json` | `node:<major>-alpine` (from `.nvmrc` or `engines.node`, 24 by default) | `npm install --no-audit --no-fund --no-save` (not `npm ci`, which deletes `node_modules` every time; `--no-save` leaves the lockfile alone) |
| `package.json` + `pnpm-lock.yaml` | same | `corepack enable && pnpm install --frozen-lockfile --store-dir node_modules/.pnpm-store` (the store stays inside `node_modules`, not in the repo) |
| `package.json` + `yarn.lock` | same | `corepack enable && yarn install` |
| `package.json` + `bun.lock` | `oven/bun:1-alpine` | `bun install` |
| `go.mod` | `golang:1-alpine` | — |
| `Cargo.toml` | `rust:1` | — |

If it fails, the task fails with `setup_failed` and the comment shows its output.

### `sandbox.verify`

How the agent checks its work before opening the PR, **with your repository's Docker setup**. It should be what your CI or pre-commit hook runs. The agent also runs the steps in the task's **How to verify** section.

```yaml
sandbox:
  verify: "docker compose run --rm test"
```

```yaml
sandbox:
  verify: 'docker run --rm -v "$PWD":/work -w /work node:24-alpine sh -c "npm run lint && npm test"'
```

If verification doesn't pass and the agent can't fix it, it opens the PR as a **draft**, and the task fails with `draft_pr`.

### `sandbox.image`

When the repo has no Docker setup of its own, an official image the agent uses with `docker run --rm -v "$PWD":/work -w /work <image> <command>`, for example `node:24-alpine`, `golang:1-alpine` or `python:3.13`. `verify` takes precedence over `image`.

Without `verify` or `image`, the agent runs the code with the official Docker Hub image for the project's language (from `.nvmrc`, `engines.node`, `go.mod`… or the latest stable version) and says in the PR which one it used: set it in `image` so every task uses the same one. It never installs languages inside the sandbox; if it still can't verify, it opens the PR as a draft.

### `sandbox.template`

A custom `sbx` template with your tools preinstalled. It's only an optimization: changing it recreates the sandbox. `doctor` checks that it exists.

## Language: `language`

`en` or `es`. It sets the language of everything the repo sees: the Issue Form, the orchestrator's comments and issues, `MANUAL.md`, the descriptions of labels and columns, the `TASK.md` the agent reads, and its PR title and description. The agent's commit messages are always in English.

To change it, edit the key and run `agent-runner init owner/repo` again: it opens a PR with the new Issue Form and `MANUAL.md`, and updates the label and column descriptions. Open tasks keep working: the orchestrator reads task headings in both languages.

The CLI on the Mac uses its own language: `AGENT_LANG` (`en` or `es`), or else the system language (`LC_ALL`, `LC_MESSAGES`, `LANG`), or English. Commands that write to a repo (`run`, `close`, `review`, `maintain`…) always use the repo language.

## The reusable workflows: `workflows.repo`

`edcilo/agent-runner` by default. To run the workflows from your own fork, use `init --workflows owner/name`: it saves `workflows.repo` and writes the callers with that repo. If the fork is private, GitHub only lets repos of the same account call it, and only with access enabled in the fork (*Settings → Actions → General → Access*). `doctor` checks both.

## The Mac: `~/.agent-runner/config.env`

One `KEY=VALUE` per line, only the documented `AGENT_*` keys, never tokens. Every runner reads it on each task, so a change applies from the next task without restarting anything.

```bash
# ~/.agent-runner/config.env
AGENT_MAX_CONCURRENT=1          # one agent at a time across all repos
AGENT_SLOT_WAIT_MINUTES=20      # fail with busy sooner (maintenance retries it)
AGENT_RETENTION_DAYS=14         # keep logs and TASK.md for two weeks
```

How to choose:

- **`AGENT_MAX_CONCURRENT`** (2): every agent is a microVM and shares your Claude usage limit. Lower it on a Mac with little memory, or if you hit usage limits often.
- **`AGENT_SLOT_WAIT_MINUTES`** (30): the workflow job has 90 minutes for the wait, the setup, the agent and the cleanup. If you raise it, lower `agent.timeoutMinutes` so they still fit.
- **`AGENT_USAGE_LIMIT_MAX_RETRIES`** (3): automatic retries after a usage limit, `busy` or an expired Docker session.
- **`AGENT_READY_EXPIRY_HOURS`** (24): GitHub drops a queued job after 24 h (for example with the Mac off); maintenance triggers the task again after this many hours.
- **`AGENT_TOKEN_EXPIRY_WARN_DAYS`** (14): when maintenance opens the token rotation issue.

An environment variable wins over `config.env`, for example in a runner's `.env` file. Use that only for one repo's exception, never for `AGENT_MAX_CONCURRENT` or `AGENT_SLOT_WAIT_MINUTES`: the limit is shared by all runners, and different values would break it. `doctor` warns about it.
