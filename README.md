# agent-runner

[Español](README.es.md)

Turn GitHub issues into pull requests with [Claude Code](https://claude.com/claude-code), running on your own Mac in an isolated [Docker Sandbox](https://docs.docker.com/ai/sandboxes/):

1. You create an issue with the **"Agent task"** template and add the `agent:ready` label.
2. GitHub Actions starts a job on the repo's **self-hosted runner**, on your Mac.
3. `agent-runner` (this package) prepares a sandbox, runs Claude Code with the task, checks the result and comments on the issue.
4. You review the pull request. If something is missing, you comment on the PR and add `agent:ready` to it: the agent addresses the review on the same branch. If it's good, **Squash and merge**: the issue closes and its card moves to *Done*.

The work is tracked on a GitHub Project board, and every step is a label and a comment on the issue.

## Scope

**Supported:**
- **macOS** (the runner is a launchd service of your user; agent slots use `lockf`; the Claude credential lives in the keychain).
- **Docker Sandboxes** (`sbx`), from Docker Desktop.
- **Claude Code** with a Claude subscription (Pro or Max) or an Anthropic API key.
- **Private repositories** of personal accounts and organizations on github.com.

**Not supported:** Linux and Windows, public repositories, GitHub Enterprise Server, and agents other than Claude Code.

**Private repositories only.** The runner executes code on your Mac, and GitHub recommends self-hosted runners only for private repositories: in a public one, anybody could open the issues and pull requests that trigger them. `init` and `run` refuse to work with a public repo.

This README covers how to **prepare the Mac** (once), **enable a repo**, **create tasks** and **update**, and works as a reference. How to write good tasks is in the manual `init` adds to each repo ([`templates/en/MANUAL.md`](templates/en/MANUAL.md)).

More documentation: [configuration guide](docs/configuration.md), [security model](docs/security.md), [troubleshooting](docs/troubleshooting.md), [contributing](CONTRIBUTING.md), [security policy](SECURITY.md) and [changelog](CHANGELOG.md).

## Prepare the Mac (once)

### Requirements

- macOS, signed in: the runner runs as a service of your user.
- [Node.js](https://nodejs.org) 24 or later, installed with [nvm](https://github.com/nvm-sh/nvm). Pin the exact version as the default (`nvm alias default 24.24.0`, for example): each runner keeps using the Node of the terminal it was installed from (see [Change the Node version](#change-the-node-version)).
- [GitHub CLI](https://cli.github.com) (`gh`) and `git`.
- [Docker Desktop](https://www.docker.com/products/docker-desktop/), **running**, with [Docker Sandboxes](https://docs.docker.com/ai/sandboxes/) (`sbx` on the `PATH`).
- A Claude subscription (Pro or Max), whose usage limits the agent consumes, or an Anthropic API key.

### 1. GitHub CLI

```bash
gh auth login                          # the account that owns the repos
gh auth refresh -s project,workflow    # init needs repo, project and workflow
gh auth status                         # Token scopes: … project, repo, workflow
```

`init` and `doctor` use this session (`gh auth token`) unless `GH_TOKEN` is set. Before starting, `init` checks the token scopes (`repo` and `read:project` with `--dry-run`; also `workflow` and `project` without it) and, if one is missing, says which `gh auth refresh` to run. Fine-grained and app tokens can't be checked.

### 2. Docker Sandboxes and the Claude credential

```bash
sbx login                              # Docker session; when it expires, sbx fails with "not signed in"
mkdir -p /tmp/claude-login && sbx run claude /tmp/claude-login
# inside Claude Code: /login (with your subscription), then leave with /exit
sbx secret ls                          # (global) service anthropic (oauth configured)
```

The Claude credential stays in the macOS keychain as the global `anthropic` secret, and `sbx` injects it into each sandbox: the agent can't read it. The sandbox used for the login isn't needed anymore (`sbx rm` with the name `sbx ls` shows). This login also expires: if tasks fail with `api_error` and "this login reached its time limit", repeat `sbx run claude` and `/login`. With an API key instead of a subscription: `sbx secret set anthropic` ([documentation](https://docs.docker.com/ai/sandboxes/agents/claude-code/)).

### 3. Install `agent-runner`

Always a pinned version (the latest one is on [npm](https://www.npmjs.com/package/@edcilo/agent-runner); `npm view @edcilo/agent-runner version` shows it):

```bash
npm i -g @edcilo/agent-runner@X.Y.Z
agent-runner --version                 # X.Y.Z
agent-runner doctor                    # checks the Mac: macOS, Node, gh and its scopes, Docker, sbx, the Claude credential
```

It goes to nvm's global npm bin, which the runner finds through its `PATH`. Every check that fails says how to fix it.

### 4. Orchestration token (`AGENT_GH_TOKEN`)

A **classic** personal access token shared by all your repos. The orchestrator uses it on the runner to read the task, change labels, move the card and comment:

1. Open <https://github.com/settings/tokens/new> (*Settings → Developer settings → Personal access tokens → Tokens (classic)*).
2. **Note:** `agent-runner orchestrator`. **Expiration:** 90 days, for example. Always set one: maintenance opens an issue to rotate it 14 days before it expires.
3. **Scopes:** all of `repo` and all of `project`. Nothing else.
4. **Generate token** and keep the value in your password manager: you need it to enable each repo and GitHub won't show it again.
5. **Organization repos with SAML SSO:** in the token list, **Configure SSO** → authorize it for the organization (see [Organization repos](#organization-repos)).

The agent uses a second token, a **fine-grained** one for each repo (`AGENT_SANDBOX_GH_TOKEN`). You create it when you enable each repo: see [Secrets](#4-secrets).

### 5. (Optional) Global settings

The defaults are fine to start with, for example up to 2 agents at a time on the Mac. To change them, use `~/.agent-runner/config.env` (see [Mac configuration](#mac-configuration-environment-variables-and-configenv)):

```bash
mkdir -p ~/.agent-runner && echo "AGENT_MAX_CONCURRENT=1" >> ~/.agent-runner/config.env
```

## Enable a repo

Requirement: the repo is **private**. The Project is created in the account or organization that owns it.

### 1. `init`

Besides the allowed users and the branches, `init` asks how the agent runs your code. The sandbox has Docker, but **no Node, Python or other languages**:

| Question | What it is | Example | If empty |
|---|---|---|---|
| `sandbox.setup` | Installs the dependencies before the agent starts, on the base branch | `docker run --rm -v "$PWD":/work -w /work node:24-alpine npm install` | Nothing is installed |
| `sandbox.verify` | How the agent checks its work, like your CI | `docker compose run --rm test` | The agent uses `sandbox.image` |
| `sandbox.image` | Docker image with your project's language | `node:24-alpine`, `python:3.13` | The agent picks an official image for the language and says which one in the PR |

`init` suggests them from your files (`package.json`, `go.mod`…). **In an empty repo or a new project there's nothing to detect: set only `sandbox.image`.** `sandbox.setup` runs on the base branch before the agent, so it fails until the dependency file (`package.json`…) exists there; add it once the project is merged. Without `sandbox.image`, the agent picks an official image for the project's language and says which one in the PR, so you can set it. You can change them later in `.github/agent-runner.yml`. How to choose them: [the sandbox environment](docs/configuration.md#the-sandbox-environment-setup-verify-and-image).

A complete example for a Node project, as it ends up in `.github/agent-runner.yml` (give the same values to `init`, or edit them in its PR):

```yaml
sandbox:
  image: "node:24-alpine"
  # In an empty repo, only image: setup and verify once package.json is on the base branch.
  setup: 'docker run --rm -v "$PWD":/work -w /work node:24-alpine npm install --no-audit --no-fund --no-save'
  verify: 'docker run --rm -v "$PWD":/work -w /work node:24-alpine sh -c "npm run lint && npm test"'
```

```bash
agent-runner init owner/repo --dry-run     # first, to see what it would do
agent-runner init owner/repo               # asks for the values; with --yes it takes the suggested ones
```

`init` asks for the allowed users (`allowlist`: only they can create tasks and add `agent:ready`), the PR target branch, the protected branches, the model, the sandbox environment and the repo **language** (`en` or `es`, `en` by default), with suggested values. It's idempotent and does everything that can be automated:
- **GitHub:** the `agent:*` and `model:*` labels, the "Agent – <repo>" Project with its columns, delete the branch on merge and squash merge.
- **Files**, in a PR from `agent-runner/init` (or a direct commit if the repo is empty). Both are on GitHub: `git pull` after merging to get them in your local copy:
  - `.github/agent-runner.yml`: the repo configuration (see [Repository configuration](#repository-configuration-githubagent-runneryml));
  - the `agent-*.yml` workflows, the "Agent task" Issue Form and `MANUAL.md`;
  - a `CLAUDE.md` that imports `@AGENTS.md`, if the repo has `AGENTS.md` and no `CLAUDE.md`.
- **Sandbox environment:** suggests `sandbox.setup` (dependencies) and `image` from the stack (`package.json` and its lockfile, `.nvmrc`, `go.mod`, `Cargo.toml`). If there's Docker Compose or a `Dockerfile`, it reminds you to set `sandbox.verify`.
- **Mac:** writes `~/.agent-runner/<owner>/<repo>/install-runner.sh` and lists the missing secrets. It doesn't change the Mac or handle tokens.

The repo language is what people see in the repo: the Issue Form, the orchestrator's comments, `MANUAL.md`, the task the agent gets and its PR description. The CLI on the Mac uses its own language (see `AGENT_LANG`).

**Set `sandbox.verify`** from the first `init` (with `--verify '<command>'`, or when asked), or later by editing `.github/agent-runner.yml` in the `init` PR. It's what the agent runs to check its work before opening the PR, usually the same checks as your CI or pre-commit hook, inside Docker. For example, for a Node project:

```bash
agent-runner init owner/repo --verify 'docker run --rm -v "$PWD":/work -w /work node:24-alpine sh -c "npm run lint && npm test"'
```

### 2. Review and merge the `init` PR

If the repo was empty, `init` made a direct commit: review it and go on to step 3.

Review the config and, above all, `sandbox.setup` and `sandbox.verify`. **If the repo uses Prettier**, `init` tells you which lines to add to `.prettierignore`: the generated files must match their templates (don't format them), and without those lines `prettier --check` fails. Add them in the same PR and merge.

### 3. Install the runner

From **your terminal** (not from an agent), review the script and run it:

```bash
sh ~/.agent-runner/<owner>/<repo>/install-runner.sh
```

It registers the `mac-agent` runner in `~/.agent-runner/<owner>/<repo>/runner` and installs it as a launchd service with `SessionCreate=false`, which `sbx` needs to find the Claude credential in the keychain.

### 4. Secrets

```bash
gh secret set AGENT_GH_TOKEN --repo owner/repo            # the classic token from step 4 of the Mac
gh secret set AGENT_SANDBOX_GH_TOKEN --repo owner/repo    # a new fine-grained token, for this repo only
```

`gh` asks for the value without showing it: never pass it as an argument. For `AGENT_SANDBOX_GH_TOKEN`, the token the agent works with:

1. Open <https://github.com/settings/personal-access-tokens/new> (*Fine-grained tokens*).
2. **Token name:** `agent-runner sandbox – <repo>`. **Resource owner:** your account, or the organization that owns the repo (see [Organization repos](#organization-repos)). **Expiration:** 30 to 90 days.
3. **Repository access:** *Only select repositories* → only this repo.
4. **Repository permissions:** **Contents** and **Pull requests** as *Read and write* (Metadata stays *Read-only*). **Workflows** and everything else: *No access*.

One token per repo: if one leaks, it only exposes that repo. The agent's commits are signed with the name `agent-runner` and the noreply email of the account that owns this token (`<id>+<login>@users.noreply.github.com`), so GitHub attributes them to that account.

### 5. Project workflows

GitHub's API can't configure them. In the Project (`init` shows its URL) → **⋯** → **Workflows**, edit each one, save it and leave it **On**:

| Workflow | Setting |
|---|---|
| Item added to project | Filter `is:issue` → Status **Backlog** |
| Item reopened | Filter `is:issue` → Status **Backlog** |
| Item closed | Issues and pull requests → Status **Done** |
| Pull request merged | Status **Done** |
| Auto-close issue | Closes the issue when it moves to **Done** (default) |

Leave *Auto-add to project* **off** (the Issue Form already adds the issues) and *Pull request linked to issue* **off** (the orchestrator moves the card to *In review*).

### 6. `doctor`

```bash
agent-runner doctor owner/repo
```

It checks everything above except the Project workflows (step 5), which the API doesn't expose: what `init` does, the config and files, the secrets, access to the workflows, the repo's Actions policy and the CLI version, the runner on the Mac and on GitHub, `sbx`, and finally it tests the agent token in a temporary sandbox on the runner. Every problem comes with how to fix it. When it says **"All set"**, the repo is enabled.

### 7. First task

Create an issue with the **"Agent task"** template (as a user in the `allowlist`) and add `agent:ready`. Within seconds the card moves to *In progress* and the issue gets the comment "🤖 Task taken by the agent" with the link to the run; when it finishes, another comment brings the PR (*In review*) or the reason it failed (*Blocked*). Start with a small task to check `setup` and `verify` end to end.

If the repo is empty or the task creates the project (for example, "create an Astro site"), set only `sandbox.image` (for example `node:24-alpine`). Without it the agent picks an official image for the language and says which one in the PR: set it in `sandbox.image` so every task uses the same one. Once the project's `package.json` is merged into the base branch, add `sandbox.setup` and `sandbox.verify`.

### Organization repos

The steps are the same; `init` creates the Project in the organization and lists at the end what the organization may require:

- **`AGENT_GH_TOKEN` (classic):** if the organization uses SAML SSO, authorize it for the organization (*Settings → Developer settings → Tokens → Configure SSO*).
- **`AGENT_SANDBOX_GH_TOKEN` (fine-grained):** when you create it, pick the organization as *Resource owner*. The organization may require an admin to approve it.
- **Project:** the organization must let its members create Projects. Otherwise `init` fails and says what to check; an admin can create it and you put its number in `project`.
- **Actions policies:** the organization must allow self-hosted runners in the repo and the reusable workflows of `edcilo/agent-runner` (pattern `edcilo/agent-runner/.github/workflows/*@*` if it only allows some). `doctor` checks the repo policy and that the runner is registered.

## Create tasks

Step by step, with an example, tips and what to do if something fails: each repo's `MANUAL.md` ([template](templates/en/MANUAL.md)).

1. Create an issue with the **"Agent task"** template.
2. Check that the description is complete (preview what the agent will get with `agent-runner show --issue <n>`).
3. (Optional) Choose the model with a label: `model:opus` (Claude Opus 5.5, the default) or `model:sonnet` (Claude Sonnet 5.5).
4. Add the `agent:ready` label. The agent implements the task and opens a PR with `Closes #<n>`.
5. Review the PR. **Changes needed?** Leave them as comments on the PR (on lines, when submitting the review, or in the conversation) and add **`agent:ready` to the PR** (see [PR review](#pr-review)).
6. When it's good, **Squash and merge**: the issue closes, the card moves to *Done* and the branch is deleted.
7. When the issue closes, *Agent close* removes its `agent:*` labels and deletes the `agent/issue-<n>` branch if no PR is open for it.

If something fails, the card moves to *Blocked* and the issue comment explains the **reason** and **what to do**, and links the **branch** and the **PR** if the agent got to leave them. To retry, add `agent:ready` again: the agent picks up the existing branch. After a Claude **usage limit** you don't need to: maintenance retries automatically when the limit resets (up to 3 times).

**Did the task change while the agent was working?** You can edit the title or the description, or add a comment with instructions, even while the agent works. When it finishes, the orchestrator compares the task with the one the agent got and, if it changed, **queues it again**: it comments what changed, and a second pass updates **the same branch and the same PR** without redoing what already meets the task. Exception: after an agent push to the base branch or a Claude usage limit it isn't queued again; the comment says the changes are pending.

**Several repos:** each repo processes its tasks one at a time (its runner runs one job at a time). Across repos, at most `AGENT_MAX_CONCURRENT` agents work at the same time (2 by default); the others comment "⏳ Waiting for a free slot" and start as soon as one frees up.

**Unattended operation:** every hour, *Agent maintenance*:
- stops the repo's sandbox (or removes it if it's too old) and deletes logs and `TASK.md` files older than 30 days;
- recovers tasks stuck in `agent:working`;
- triggers again the `agent:ready` tasks whose job expired in GitHub's queue (more than 24 h, for example with the Mac off);
- retries after a Claude usage limit or a slot wait that ran out (`busy`);
- opens a **"Rotate the agent tokens"** issue when a token has 14 days or less left;
- if the `sbx` Docker session expired, opens the **"Sign in to Docker (`sbx login`)"** issue and ends in red (you get GitHub's email), without skipping the rest. When `sbx` responds again, it closes the issue and retries the tasks that failed because of it.

To see the state of everything, use `agent-runner status`. To see what the agent is doing on a task, while it works or afterwards, use `agent-runner progress --issue <n> --repo owner/name --follow` on the Mac (no token needed; `status` suggests it for each busy slot).

### PR review

With the `agent:ready` label on an agent PR (branch `agent/issue-<n>`), *Agent review* **doesn't run the agent**: it checks that whoever added the label is in the `allowlist`, that the PR is open and from the same repo, and that the issue is open. Then it removes the label from the PR, comments "🔁 Review received" and adds `agent:ready` to the **issue**, so the task goes through the normal run (queue, agent limit and board).

In that run, the agent's `TASK.md` includes a **"PR review"** section with the **whole review history**, only from allowed users:
- the line comments grouped by thread, with file, line and state (`resolved`, `pending`, `outdated`);
- the text of each submitted review;
- the PR conversation.

**Pending** (unsubmitted) reviews and the orchestrator's comments are left out.

The agent addresses what's pending, doesn't redo resolved threads and **doesn't reply in the threads**. In the PR description it explains what this pass addressed and what it didn't; when it finishes, the orchestrator comments "✅ Review addressed" (or the failure) on the PR, in addition to the usual comment on the issue.

Keep in mind:
- **Resolve** the threads already addressed so the agent doesn't evaluate them again. When you submit a review, GitHub may mark all its threads as resolved: reopen the ones you want the agent to address.
- *Request changes* doesn't work: the agent's PRs are opened under the name of its token's owner, and GitHub doesn't allow requesting changes on your own PR.
- **There's only another pass if there's something new.** The "✅ Review addressed" comment keeps (hidden) the date of the latest review item the agent got. If you add the label and nothing was published or edited after that date, *Agent review* removes the label, comments "ℹ️ No new comments" on the PR and doesn't launch the agent. Reviews are dated when they're **submitted**, not when they're drafted. This is what usually happens if you add the label while the agent is working on that task: *Agent review* waits for the runner to be free (one job at a time) and, if the current pass already saw your comments, it doesn't repeat.
- It also works from the issue: `agent:ready` on the issue always runs the task again (with or without new comments), and the agent still gets the open PR's review.

### Lifecycle

| Label | Column | Meaning |
|---|---|---|
| — | Backlog | Task being written or reviewed |
| `agent:ready` | Ready for agent | Ready for the agent (you add it, or the orchestrator when it queues a task again or receives a PR review). On an agent PR, asks it to address the review |
| `agent:working` | In progress | The agent is working |
| `agent:review` | In review | Finished; review the PR |
| `agent:failed` | Blocked | Failed, sections are missing, the target branch doesn't exist, the PR was left as a draft or the run was interrupted; see the comment on the issue |
| `agent:changed` | — | (Optional, manual) Forces the task to be queued again when the current run finishes. Changes to the task are detected automatically |

## Update

1. Install the new version (the runners must be free; `agent-runner status` shows it):
   ```bash
   npm i -g @edcilo/agent-runner@X.Y.Z
   ```
   The runners use the new CLI from the next task, without restarting them.
2. Run `agent-runner doctor owner/repo` on each repo. If it says the workflow files are outdated (new templates), run `agent-runner init owner/repo` again: it opens a PR with only what changed. Your `.github/agent-runner.yml` isn't touched.

The reusable workflows (`@v1`) update by themselves when a version is published. If they need a newer CLI than the installed one, the job fails with exit code 2 and shows the command to update.

**Rotate a token:** create the new one with the same permissions and run the corresponding `gh secret set` again on each repo that uses it. `doctor` and maintenance show when each one expires.

### Change the Node version

Each runner runs the `node` and `agent-runner` of the terminal it was installed from (its `.path` file). After installing another Node version, move the runners to it:

```bash
nvm install 24.24.0 && nvm alias default 24.24.0    # the exact version
# open a new terminal, so the PATH has the new version
npm i -g @edcilo/agent-runner@X.Y.Z                  # the CLI, installed in that Node
agent-runner runner repath                          # every runner: this terminal's PATH, service restarted
agent-runner doctor                                 # "Runners' Node": same as this terminal
```

`runner repath` leaves runners that are already up to date alone, keeps the previous file in `.path.previous`, and skips a runner with a job in progress (run it again later, or use `--wait`). Run it as `agent-runner`, not with `npx`: it refuses if the `node` or `agent-runner` on the `PATH` isn't the one running it, or if the `PATH` has the directories npm adds. Until then, `doctor` warns about a runner on another Node, and fails if its Node is older than 24.

## Security model

- **Private repositories only**, as explained in [Scope](#scope).
- **The agent never sees a token.** `sbx` injects the agent's GitHub token through its proxy, only for that sandbox, and the Claude credential from the keychain. The orchestration token stays on the runner.
- **The agent works on a clone** inside the sandbox. Your mirror copy of the repo is mounted read-only.
- **Least privilege.** The agent's fine-grained token only has *Contents* and *Pull requests* on one repo, and no *Workflows*, so it can't change `.github/workflows/`. The agent's rules also keep it out of `agent.protectedPaths` unless the task asks.
- **Protected branches are checked afterwards.** After each run, the orchestrator compares the base branch and `protectedBranches` with their SHAs from just before the agent ran, and reports any commit the agent pushed there (`main_push`). Use GitHub branch protection as well.
- **Only allowed users.** The orchestrator checks that both the issue author and whoever added `agent:ready` are in the `allowlist` before changing anything.
- **Configuration from the default branch.** `.github/agent-runner.yml` is always read from the default branch through the API, never from the agent's branch.
- **The runner only runs published code.** It uses the package installed from npm, so code from an agent branch never reaches it.

The full model, the remaining risks of a self-hosted runner and a checklist: [docs/security.md](docs/security.md). To report a vulnerability: [SECURITY.md](SECURITY.md).

## Reference

### How the agent works

1. Syncs a **mirror copy** of the repository in `~/.agent-runner/<owner>/<repo>/repo` (HTTPS, identical to `origin/<target branch>`). The target branch is the task's **Target branch** field or, if it's empty, `pullRequest.base`; if the task names a branch that doesn't exist, it goes to *Blocked* without running the agent.
2. Takes a **slot of the global agent limit** (`AGENT_MAX_CONCURRENT`, 2 by default, shared by all the repos on the Mac). If there's none, it comments "⏳ Waiting for a free slot" and tries again every 15 s up to `AGENT_SLOT_WAIT_MINUTES`; if that runs out, the task fails with `busy` and maintenance retries it. The slot is a `lockf` lock held by the kernel: it's released when the sandbox stops and, if the process dies, it frees itself.
3. Prepares the repository's **Docker Sandbox**, `agent-<repo>`, in *clone mode* (`sbx create --clone`): the agent works on a private clone; the mirror copy is mounted read-only. The sandbox **is reused** across tasks, and keeps what git ignores (`node_modules`) and its Docker images:
   - if it already exists, it's **reset**: base branch identical to `origin`, without the previous task's changes, branches, hooks or containers, and without Claude's history or memory;
   - it's **recreated** if it has no metadata, is older than `AGENT_SANDBOX_MAX_AGE_DAYS`, `sandbox.template` changed, it was created with dynamic MCP (before 1.1.0), the reset fails or its disk is over 85 % full.
4. Registers the **agent token** only for that sandbox (`sbx secret set github --sandbox …`); the `sbx` proxy injects it and the agent can't read it. `sbx` also injects the Claude credential. It applies the repo's network rules (`sandbox.network`) and loads its MCP servers (`sandbox.mcp`) into the sandbox; if either fails, the task fails with `setup_failed` before the agent runs.
5. Runs `sandbox.setup`, if configured (dependencies). Copies `TASK.md` to `/home/agent/task/` and runs **Claude Code** non-interactively (`claude -p` with the agent's rules, model, turn limit and timeout). The output is `stream-json`: each event is written to the log **as it arrives**.
6. The agent works on `agent/issue-<n>`, verifies, commits as `agent-runner`, pushes and opens or updates the PR to the target branch. It updates an existing PR with `gh api` (inside the sandbox, `gh pr edit` fails because of a GitHub error about Projects classic). In a rerun where the target branch changed, it rebases its branch and changes the PR base. If the PR has a review, it addresses it following the "PR review" section of `TASK.md`.
7. The orchestrator finds the PR, checks that it targets the target branch, checks that the agent **didn't write to the base branch or any of the `protectedBranches`**, comments the result, saves the **full log** and the **event log** in `~/.agent-runner/<owner>/<repo>/logs/` and always **releases the sandbox**: it removes the containers, deletes the token and stops it (`sbx stop`), keeping its disk.

### Failure kinds

| Kind | When |
|---|---|
| `usage_limit` | Claude usage limit (with the reset time). Maintenance retries it |
| `busy` | The Mac had `AGENT_MAX_CONCURRENT` busy agents for `AGENT_SLOT_WAIT_MINUTES`. Maintenance retries it |
| `docker_login` | `sbx` has no Docker session (`not signed in to Docker`): run `sbx login` on the Mac. Maintenance retries the task when `sbx` responds again |
| `max_turns` · `prompt_too_long` | Turn or context limit |
| `api_error` · `execution_error` | Claude API or execution error. With "this login reached its time limit", the `sbx` Claude login expired: renew it (see [Docker Sandboxes and the Claude credential](#2-docker-sandboxes-and-the-claude-credential)) and add `agent:ready` again |
| `timeout` | The agent went over `agent.timeoutMinutes`. The comment shows the **latest progress** (its last message and its last action) |
| `invalid_output` · `no_pr` | Output that can't be interpreted, or the agent finished without opening a PR |
| `draft_pr` | The agent opened the PR as a draft: verification didn't pass |
| `wrong_base` | The PR targets a branch other than the task's target branch |
| `setup_failed` | `sandbox.setup` failed or took more than 20 min; the agent didn't run |
| `main_push` | ⚠️ The agent wrote directly to the base branch or a protected branch (nothing is reverted automatically) |
| `interrupted` | The job was cancelled or timed out, or the Mac restarted (marked by `recover`, in the job or in maintenance) |
| `agent_error` · `orchestrator_error` | Error preparing the sandbox, or in the orchestrator itself |

### Commands

```bash
# Enables the workflow in a private repo (idempotent). Needs a token with `repo`, `project` and `workflow`:
# GH_TOKEN or, if it isn't set, the `gh` session (`gh auth token`). Refuses public repos (exit code 1).
# --dry-run only shows what it would do.
#  1. GitHub: agent:* and model:* labels, the "Agent – <repo>" Project linked with the Status columns (if
#     .github/agent-runner.yml already has `project: N`, it uses that one), delete branch on merge, squash merge.
#  2. Files: .github/agent-runner.yml (if it doesn't exist; an existing one isn't touched), the agent-*.yml
#     files that call the reusable workflows, the Issue Form, MANUAL.md and, if there's AGENTS.md without
#     CLAUDE.md, a CLAUDE.md that imports it. In a PR from agent-runner/init, or a direct commit if the repo
#     is empty. Without a config it asks (if stdin is a terminal) for the allowed users, the target branch,
#     the protected branches, the model, setup/verify/image and the language, with values suggested from the
#     stack. Empty accepts the suggestion and `-` removes it. With --yes, or with the options, it doesn't ask.
#  3. Runner and secrets: writes ~/.agent-runner/<owner>/<repo>/install-runner.sh for you to run from your
#     terminal, and lists the missing `gh secret set` commands. init doesn't change the Mac or handle tokens.
# --workflows owner/name: repo of the reusable workflows (edcilo/agent-runner by default; for a fork). Saved in
# workflows.repo in the config; with an existing config, change it in that file.
agent-runner init <owner/name> [--dry-run] [--yes] [--allowlist a,b] [--base <branch>] [--protected a,b]
                  [--model <id>] [--setup <cmd>] [--verify <cmd>] [--image <image>] [--workflows <owner/name>]
                  [--language <en|es>]

# Without a repo: checks the Mac (macOS, Node 24+, gh session and scopes, Docker Desktop, sbx diagnose, the
# Claude credential in sbx, that the sbx skills folder is empty, config.env, the repos with a runner and the
# Node each runner uses).
agent-runner doctor

# Checks that a repo is ready and says what's missing and how to fix it (exit code 1 if something fails). Same
# token as init. Checks: the token scopes, what init does (simulated), the config, the target branch and that
# the workflow files are up to date, .claude/ in agent.protectedPaths, the repo's skills, the secrets, access to
# the workflows and the CLI version they require, the runner on the Mac (installation, service loaded,
# SessionCreate=false, tools on its .path, and its node and agent-runner compared with this terminal), the
# runner on GitHub (online, agent label), the custom sbx template if used, the sandbox's network rules against
# sandbox.network, and the sandbox.mcp servers. Finally it launches agent-diagnose.yml with
# check_token (tests the agent token in a temporary sandbox on the runner) and waits for the result; it's not
# launched if something failed before. --skip-sandbox skips it.
agent-runner doctor [<owner/name>] [--skip-sandbox]

# The token test doctor launches (agent-diagnose.yml runs it): a temporary doctor-<repo> sandbox with the agent
# token through the sbx proxy, gh auth status, git ls-remote and git push --dry-run; then it's removed.
# Needs AGENT_REPO, GH_TOKEN and AGENT_SANDBOX_GH_TOKEN.
agent-runner sandbox check-token

# Read-only: task summary and the TASK.md the agent would get
agent-runner show --issue <n>

# Processes an issue with agent:ready using the real agent. --timeout-minutes overrides agent.timeoutMinutes
# (for diagnostics)
agent-runner run --issue <n> [--sender <login>] [--timeout-minutes <m>]

# Same, simulating the agent's result (no sandbox, no Claude)
agent-runner run --issue <n> --simulate success|failure

# Closed issue: removes the agent:* labels and deletes the orphan branch (used by close.yml)
agent-runner close --issue <n>

# Agent PR merged into any branch: closes its issue with "Merged into `<branch>`" (used by merged.yml).
# Idempotent: if the issue is already closed, it does nothing
agent-runner merged --pr <n>

# agent:ready on an agent PR (used by review.yml): validates the request and relays it to the task's issue
# (agent:ready, or agent:changed if the agent is working). It doesn't run the agent, and if the last pass
# already addressed the whole review, it only comments that on the PR
agent-runner review --pr <n> --sender <login>

# After a cancelled or timed-out job: removes the sandbox and marks the task as interrupted (idempotent)
agent-runner recover --issue <n>

# Maintenance (used by maintenance.yml): cleanup, stuck or expired tasks, automatic retries, warnings about
# expiring tokens and an expired Docker session (ends with 1 if `sbx` has no session). --dry-run only shows
# what it would do
agent-runner maintain [--dry-run]

# Status: issues by label, sandboxes, agent slots (who holds each one), latest runs, Claude usage and token
# expiration
agent-runner status [--json]

# Progress of an issue's latest run on this Mac (no token needed; reads the local logs): state (preparing,
# running, finished or interrupted), time, turns, tokens, cost when finished, PR, and one line per agent
# message (💬) or action (🔧), with ✗ if it failed. The last 20 lines by default; --follow keeps showing new
# output until it finishes (Ctrl+C exits without affecting the task); --json can't be combined with --follow.
# Exits with 1 if there are no runs. A task that fails or is cancelled while preparing (mirror copy or
# sandbox) leaves no log; the reason is in the issue comment
agent-runner progress --issue <n> [--repo owner/name] [--all] [--follow | --json]

# Reusable sandbox: removes it (the next task creates it again). Refuses if a task is in agent:working,
# unless --force
agent-runner sandbox reset [--repo owner/name] [--force]

# The agent's sandboxes with their repository and age (no token needed)
agent-runner sandbox ls

# After changing Node versions (run it with the new Node, with agent-runner installed in it): writes this
# terminal's PATH to every runner's .path and restarts its service. Skips runners with a job in progress,
# unless --wait
agent-runner runner repath [--repo owner/name] [--wait]
```

Progress messages go to stderr (`[agent-runner] …`) and the result (JSON) to stdout.

| Exit code | When |
|---|---|
| `0` | Finished well (`succeeded`) or there was nothing to do (`skipped`) |
| `1` | The task failed (`failed`), is incomplete (`invalid`) or the repo is public (`run`, `init`) |
| `2` | Configuration, usage or unexpected error |

### Repository configuration (`.github/agent-runner.yml`)

Versioned with the code. The orchestrator **always reads it from the default branch** (API), never from the agent's branch. Unknown keys are an error, to catch typos.

| Key | Required | Default |
|---|---|---|
| `language` | No | `es` if the key is missing (configs from before it existed); `init` always writes it and asks with `en` as the default. Language of what the repo sees: Issue Form, comments, `MANUAL.md`, `TASK.md`, PR description |
| `allowlist` | Yes | — (users who can create tasks and add `agent:ready`) |
| `project` | Yes | — (number of the repository owner's Project) |
| `pullRequest.base` | No | `main` (PR target branch and base of the agent's branch; a task can name another one in the **Target branch** field) |
| `protectedBranches` | No | `[pullRequest.base]` |
| `agent.model` | No | `claude-opus-5-5` (a `model:*` label on the issue takes precedence) |
| `agent.timeoutMinutes` | No | `45` |
| `agent.protectedPaths` | No | `[".github/", ".claude/"]` (paths the agent doesn't modify unless the task asks; `.github/workflows/` never) |
| `sandbox.setup` | No | — (runs in the sandbox **before Claude**, on the base branch, after creating or resetting it, with a 20 min limit; if it fails, the task fails with `setup_failed`. Use a command that reuses what's installed: `npm install`, not `npm ci`) |
| `sandbox.verify` | No | — (how to verify with the repository's Docker, e.g. `docker compose run --rm test`; takes precedence over `image`) |
| `sandbox.image` | No | — (official image, e.g. `node:24`, that the agent uses with `docker run --rm -v "$PWD":/work -w /work <image> <command>` if the repo has no Docker setup) |
| `sandbox.template` | No | — (custom `sbx` template, only as an optimization) |
| `sandbox.network` | No | — (hosts the sandbox can reach besides the `sbx` global policy, e.g. `["docs.example.com", "*.example.org:8443"]`; applied on every task, so they survive the sandbox being recreated. `[]` removes them) |
| `sandbox.mcp` | No | — (remote MCP servers registered on the Mac with `sbx mcp add`, e.g. `["context7"]`, that the agent can use; local servers are refused) |
| `workflows.repo` | No | `edcilo/agent-runner` (`owner/name` repo of the reusable workflows the `agent-*.yml` files call, e.g. a fork; `init --workflows` writes it and `doctor` compares the files with it) |

Without `verify` or `image`, the agent runs the code with the official image for the project's language (`docker run`) and says in the PR which one it used, so you can set it in `sandbox.image`. It never installs languages inside the sandbox: if it can't verify, it opens the PR as a draft.

`sandbox.network` and `sandbox.mcp` need agent-runner 1.1.0 or later on the Mac: older versions reject unknown keys, and every task fails with a configuration error. The agent also uses the repo's own **skills** (`.claude/skills/<name>/SKILL.md`), with no configuration. How to choose all of these: [Configuration guide](docs/configuration.md).

### Mac configuration (environment variables and `config.env`)

| Variable | Required | Default |
|---|---|---|
| `GH_TOKEN` | Yes | — (`init` and `doctor` use the `gh` session if it isn't set) |
| `AGENT_LANG` | No | Language of the CLI on the Mac (`en` or `es`); without it, the system's (`LC_ALL`, `LC_MESSAGES`, `LANG`), and `en` if there's no translation |
| `AGENT_REPO` | Yes | — (`owner/name`; in the workflows, `github.repository`) |
| `AGENT_HOME` | No | `~/.agent-runner`. Per repository: `<owner>/<repo>/repo` (mirror copy), `work` (`TASK.md`) and `logs` (full logs, `0600` permissions) |
| `AGENT_SANDBOX_GH_TOKEN` | With the real agent | — |
| `AGENT_MAX_TURNS` | No | `150` |
| `AGENT_KEEP_SANDBOX` | No | `false` (`1` keeps the sandbox for debugging) |
| `AGENT_RETENTION_DAYS` | No | `30` (older logs and `TASK.md` files are deleted by maintenance) |
| `AGENT_SANDBOX_MAX_AGE_DAYS` | No | `7` (days after which the reusable sandbox is recreated) |
| `AGENT_READY_EXPIRY_HOURS` | No | `24` (decimals allowed; an older `agent:ready` is triggered again) |
| `AGENT_USAGE_LIMIT_MAX_RETRIES` | No | `3` (automatic retries per issue after a usage limit, and separately after `busy` and after `docker_login`) |
| `AGENT_MAX_CONCURRENT` | No | `2` (agents at the same time on the Mac, across all repos; slots in `<AGENT_HOME>/slots/`) |
| `AGENT_SLOT_WAIT_MINUTES` | No | `30` (maximum wait for a free slot before failing with `busy`) |
| `AGENT_TOKEN_EXPIRY_WARN_DAYS` | No | `14` (warning about expiring tokens) |

**Where they go:**
- The workflows set `GH_TOKEN`, `AGENT_SANDBOX_GH_TOKEN` and `AGENT_REPO` (secrets and `github.repository`).
- The operation settings (`AGENT_MAX_CONCURRENT` and the other `AGENT_*`, except `AGENT_HOME`) go in **`~/.agent-runner/config.env`** (`<AGENT_HOME>/config.env`), the Mac's global file, one `KEY=VALUE` line each:
  ```bash
  # ~/.agent-runner/config.env
  AGENT_MAX_CONCURRENT=1
  ```
  Every runner reads it on each task, so a change applies from the next one without restarting anything. It only accepts those keys: never tokens. An invalid value makes the command fail, naming the file and the line.
- An environment variable wins over `config.env`, for example a line in `~/.agent-runner/<owner>/<repo>/runner/.env` (requires restarting that runner with `./svc.sh stop && ./svc.sh start`). It's useful for one repo's exception, but not for the global settings (`AGENT_MAX_CONCURRENT`, `AGENT_SLOT_WAIT_MINUTES`): each runner applies its own value over the same slots, and with different values the limit stops being global. `doctor` shows `config.env` and warns if a runner's `.env` defines one of those settings.

Only `GH_TOKEN` is read, never `GITHUB_TOKEN`. Configuration errors never show the value received. Without `AGENT_SANDBOX_GH_TOKEN`, the real agent refuses to start before touching the issue.

To try it locally: `GH_TOKEN=$(gh auth token) AGENT_REPO=owner/repo agent-runner show --issue 1`.

### Runner operation

Each repo has its own `mac-agent` runner (label `agent`) in `~/.agent-runner/<owner>/<repo>/runner`, installed with the script `agent-runner init` generates (the binaries are downloaded once per version to `~/.agent-runner/runner-dist/` and cloned with `cp -c`). The launchd service is called `actions.runner.<owner>-<repo>.mac-agent`.

| Action | Command (from the runner directory) |
|---|---|
| Status | `./svc.sh status` |
| Stop / start | `./svc.sh stop` / `./svc.sh start` |
| Live logs | `tail -f ~/Library/Logs/actions.runner.<owner>-<repo>.mac-agent/stdout.log` |

- **`SessionCreate = false`** in the plist (`cat .service` gives its path): without it the runner can't access the keychain and `sbx` doesn't find the Claude credential. The `init` script installs the service with the package's template (`templates/runner/`), which already has it as `false`, and checks it. If you reinstall the service by hand with `./svc.sh install`, use the same template:
  ```bash
  GITHUB_ACTIONS_RUNNER_SERVICE_TEMPLATE="$PWD/.agent-runner.plist.template" ./svc.sh install
  plutil -extract SessionCreate raw "$(cat .service)"   # false
  ```
- If you switch Node versions with nvm, see [Change the Node version](#change-the-node-version).

### Workflows

The workflows live in this repo as **reusable** workflows (`on: workflow_call`, in [`.github/workflows/`](.github/workflows/)). Each repo has short `agent-*.yml` files that declare the trigger, the `if`, the `concurrency` and the `permissions`, and call the reusable workflow of the workflows repo (`workflows.repo`, this one by default) with the CLI's major version tag (`@v1`). The job runs on the calling repo's self-hosted runner.

| Reusable | Called by | What it does |
|---|---|---|
| `run.yml` | `agent-run.yml` (`issues: labeled`, `if` for `agent:ready`, `concurrency` per issue) | `run`, with a `recover` step if the job fails or is cancelled. The allowlist is in `.github/agent-runner.yml`: `run` checks the author and the `sender` before changing anything. The job has 90 min: up to 30 waiting for a free slot, the agent and the cleanup |
| `merged.yml` | `agent-merged.yml` (`pull_request: closed`, PR merged from `agent/issue-*` of the same repo) | `merged`: closes the issue for any target branch. It uses `pull_request`, so in a public repo a PR from a fork would trigger it on the Mac: private repos only |
| `review.yml` | `agent-review.yml` (`pull_request: labeled`, `if` for `agent:ready` on a PR from `agent/issue-*` of the same repo, `concurrency` per PR) | `review`: relays the PR review to the task's issue (see [PR review](#pr-review)). It uses `pull_request`, so private repos only, like `merged.yml` |
| `close.yml` | `agent-close.yml` (`issues: closed`, with some `agent:*` label) | `close` |
| `maintenance.yml` | `agent-maintenance.yml` (cron every hour at minute 23, and by hand: `gh workflow run agent-maintenance.yml`, `dry_run` by default; `-f dry_run=false` to apply) | `maintain`, and `status` in the run summary. It runs on the repo's runner, which runs one job at a time: while it runs, no agent of that repo is working. GitHub may take hours to activate the cron of a new workflow |
| `diagnose.yml` | `agent-diagnose.yml` (by hand: `gh workflow run agent-diagnose.yml`, or `doctor`) | Runner environment, `sbx` and keychain (read-only); with `check_token`, the agent token test in a temporary sandbox |

Example `agent-run.yml` in a repo:

```yaml
on:
  issues:
    types: [labeled]
permissions: {}
jobs:
  run:
    if: github.event.label.name == 'agent:ready'
    concurrency:
      group: agent-issue-${{ github.event.issue.number }}
      cancel-in-progress: false
    uses: edcilo/agent-runner/.github/workflows/run.yml@v1
    with:
      issue: ${{ github.event.issue.number }}
      sender: ${{ github.event.sender.login }}
    secrets:
      AGENT_GH_TOKEN: ${{ secrets.AGENT_GH_TOKEN }}
      AGENT_SANDBOX_GH_TOKEN: ${{ secrets.AGENT_SANDBOX_GH_TOKEN }}
```

- **Explicit secrets**, not `secrets: inherit`: each reusable workflow gets only the tokens it uses (`diagnose.yml`, both, and only for `check_token`).
- **Minimum CLI version:** each job declares `AGENT_RUNNER_REQUIRES` and calls `agent-runner --requires "$AGENT_RUNNER_REQUIRES" …`. The workflows and the CLI on the Mac update separately: when `v1` moves, the repos use the new workflow right away, but the Mac keeps its installed CLI. If it's older than required, the job fails with exit code 2 before doing anything and shows the command to update.
- **A fork as the workflows repo:** point `workflows.repo` to it (`init --workflows owner/name`). If the fork is private, GitHub only lets repos of the same account call it, with access enabled in the fork (*Settings → Actions → General → Access*); `doctor` checks it.

## Development

```bash
npm test                    # vitest
npm run test:watch
npm run typecheck           # tsc --noEmit
npm run dev -- show --issue 1   # runs src/cli.ts with tsx, without building
npm run build && npm link   # optional: use this copy as the global `agent-runner` (undo with npm i -g @edcilo/agent-runner@X.Y.Z)
```

The CI (`.github/workflows/ci.yml`) runs the typecheck, the tests and `npm pack` on every pull request and every push to `main`.

**Releases** (`.github/workflows/release.yml`, on GitHub-hosted runners):
1. bump `version` in `package.json` and `package-lock.json` (`npm version X.Y.Z --no-git-tag-version`);
2. check with `npm test` and `npm run typecheck`, commit (`chore: release X.Y.Z`) and push it to `main`;
3. create and push the tag: `git tag vX.Y.Z && git push origin vX.Y.Z`;
4. *Release* checks that the tag matches `package.json` and is on `main`, and runs the tests;
5. approve the publication in Actions (environment `npm`): it's published to npm with trusted publishing (no token) and provenance, and the major tag (`v1`) moves if it's the newest version of its series.

If a change to the reusable workflows needs a newer CLI, raise `AGENT_RUNNER_REQUIRES` in the same version. `tests/workflows.test.ts` checks that every call passes it and that it's not later than the `package.json` version.

## License

[MIT](LICENSE)
