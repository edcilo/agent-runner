# Security model

[README](../README.md) · [Configuration](configuration.md) · [Troubleshooting](troubleshooting.md)

agent-runner lets an AI agent write code in your repositories, from your Mac. This page explains what protects what, the risks that remain, and what you should do about them. To report a vulnerability, see [SECURITY.md](../SECURITY.md).

## What runs where

| Piece | Runs on | Has access to |
|---|---|---|
| GitHub Actions caller workflows (`agent-*.yml`) | GitHub, which assigns the job to your runner | The repo's secrets, passed explicitly to the reusable workflows |
| Self-hosted runner (`mac-agent`) | Your Mac, as a launchd service of your user | Your user account, including the keychain |
| `agent-runner` (orchestrator) | The runner | `AGENT_GH_TOKEN` and `AGENT_SANDBOX_GH_TOKEN` (from the job's secrets), `sbx` |
| Claude Code (the agent) | A Docker Sandbox (microVM) on your Mac | A clone of the repo, the network through the `sbx` proxy, and the credentials `sbx` injects |

## The tokens

| Token | Type and scope | Where it lives | Who uses it |
|---|---|---|---|
| `AGENT_GH_TOKEN` | **Classic** PAT with `repo` and `project` | A secret in each enabled repo | The orchestrator, **outside** the sandbox |
| `AGENT_SANDBOX_GH_TOKEN` | **Fine-grained** PAT, **one per repo**: *Contents* and *Pull requests* read and write, *Metadata* read; no *Workflows* | A secret in its repo; during a run, an `sbx` secret scoped to that sandbox | The agent, through the `sbx` proxy |
| Claude credential | Subscription login (OAuth) or API key | The global `anthropic` secret of `sbx`, in the macOS keychain | The agent, through the `sbx` proxy |
| `GITHUB_TOKEN` | Automatic | — | Not used: every workflow sets `permissions: {}` |

- **Why a classic token for the orchestrator:** fine-grained tokens don't offer Projects permissions for personal accounts, and the `GITHUB_TOKEN` can't change Projects of a personal account or trigger other workflows (adding `agent:ready` again must trigger one).
- **The accepted risk:** the classic token can reach every private repo of its owner. That's why it **never enters the sandbox**, is passed to each reusable workflow explicitly (no `secrets: inherit`), and should always have an expiration: maintenance opens a "Rotate the agent tokens" issue 14 days before a token expires, or as soon as one stops working.
- **The agent never sees a token.** `sbx` injects the GitHub token and the Claude credential through its network proxy; they're never written in plain text inside the sandbox. The orchestrator passes the token to `sbx` through stdin, never as an argument, and never writes it to logs.
- **Never import the job's environment into `sbx`.** Commands like `sbx setup` or `sbx secret import` would turn the orchestrator's `GH_TOKEN` into a global `sbx` secret, available to every sandbox. agent-runner never runs them; don't add them to `sandbox.setup` or to your runner.

## Who can start the agent

**The text of an issue is a prompt with write access to your repo.** So:

- Only issues whose **author** and whose **`agent:ready` sender** are both in the `allowlist` are processed. The orchestrator checks it before changing anything.
- Comments become part of the task (`TASK.md`) only if their authors are in the `allowlist`. The same applies to PR reviews.
- The `allowlist` and the rest of `.github/agent-runner.yml` are always read from the **default branch** through the API, never from the agent's branch, so the agent can't widen its own permissions.

## Why private repositories only

`init` and `run` refuse public repositories, and the reusable workflows are designed for private ones:

- In a public repository, anybody can open issues and pull requests. `agent-merged.yml` and `agent-review.yml` use `pull_request` events, which in a public repo a pull request from a fork could trigger, running a job on your Mac.
- GitHub itself recommends self-hosted runners only for private repositories.

If you make an enabled repo public, remove its runner first: `./svc.sh uninstall` in the runner's directory, and delete it in the repo's *Settings → Actions → Runners*.

## Protecting your branches: the layers

The agent pushes with its own token, so technically it could push to your base branch. agent-runner mitigates this in layers:

| Layer | What it does | Kind |
|---|---|---|
| 1. Dedicated token | One fine-grained token per repo, without *Workflows*: GitHub rejects any push that changes `.github/workflows/` | Limits the reach |
| 2. Agent rules | The agent's instructions: work only on `agent/issue-<n>`, never push to the base branch or `protectedBranches`, don't touch `agent.protectedPaths` unless the task asks | Preventive (soft) |
| 3. Check after each run | The orchestrator records the SHA of the base branch and every `protectedBranches` before the agent runs, and afterwards looks for commits by the agent (name `agent-runner` **and** its noreply email). If there are any, the task fails with `main_push` and the comment lists them. Nothing is reverted automatically | Detective |
| 4. Branch protection | A GitHub branch protection rule or ruleset that requires pull requests on the base branch | Preventive (hard) |

Layers 1 to 3 are always on. **Turn on layer 4 if your plan allows it**: on private repos, branch protection and rulesets need GitHub Pro, Team or Enterprise. Merges made by people with the agent as co-author don't count as agent commits.

## Isolation on the Mac

- The agent runs in a **Docker Sandbox** (a microVM), not on your Mac directly. It has no access to your home directory, your keychain or other secrets.
- It works on a **private clone** inside the sandbox; the orchestrator's mirror copy of the repo is mounted **read-only**.
- The sandbox **is reused** across tasks of the same repo (it keeps dependencies and Docker images), but it's reset before each task: the base branch identical to `origin`, without the previous task's changes, branches, hooks or containers, and without Claude's history or memory. It's recreated every 7 days by default.
- When a run ends, the orchestrator removes the containers, deletes the token from the sandbox and stops it.

## Risks of a self-hosted runner on your Mac

The runner runs jobs **as your user**, with access to your files and keychain. Keep in mind:

- **Only the workflows of the enabled repo run on it**, and only on the events its `agent-*.yml` files declare. Anybody with write access to that repo can change those files and run any code on your Mac. Give write access only to people you trust as much as yourself.
- **The runner only runs published code.** It uses the package installed from npm with a pinned version, so the code of an agent branch never reaches the runner. Review pull requests that touch `.github/` with special care before merging them.
- **The workflows pass event data through `env:`,** never interpolated into scripts, to avoid command injection.
- **The runner needs `SessionCreate=false`** to read the Claude credential from the keychain. `init`'s script installs it that way.
- **Logs** of each run (`~/.agent-runner/<owner>/<repo>/logs/`) contain the agent's output, never tokens, with `0600` permissions in a `0700` directory. They're deleted after 30 days by default.

## Your checklist

- [ ] Enable only **private** repos, and give write access only to people you trust.
- [ ] Keep the `allowlist` short.
- [ ] Create **one fine-grained token per repo** for the agent, without *Workflows*, with an expiration.
- [ ] Give the classic orchestration token an expiration, and rotate it when the issue asks.
- [ ] Turn on branch protection for the base branch if your plan allows it.
- [ ] Review every agent PR before merging it, especially changes to `.github/`, dependencies or build scripts.
- [ ] Never run `sbx setup` or `sbx secret import` with the job's environment.
- [ ] Keep agent-runner up to date (`npm i -g @edcilo/agent-runner@X.Y.Z`).
