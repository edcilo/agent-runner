# Troubleshooting

[README](../README.md) · [Configuration](configuration.md) · [Security](security.md)

Start with these two commands. They answer most questions:

```bash
agent-runner doctor owner/repo     # what's missing in the repo, the runner and the Mac, and how to fix it
agent-runner status                # tasks by state, sandboxes, agent slots, latest runs and tokens
```

When a task fails, its **issue comment** says the reason and what to do. The [failure kinds](../README.md#failure-kinds) in the README list every reason.

## I added `agent:ready` and nothing happens

The card stays in *Ready for agent* and the issue gets no comment.

1. **Is there a run?** Open the repo's **Actions** tab and look for *Agent run*.
   - **No run at all:** GitHub didn't start the workflow.
     - The repo needs the `agent-*.yml` files on its **default branch**: merge the `init` PR.
     - The organization's Actions policy must allow the reusable workflows of `edcilo/agent-runner` (or of your `workflows.repo`).
     - With a private fork as `workflows.repo`, the fork must allow access from your repos (*Settings → Actions → General → Access*).
     - `doctor owner/repo` checks all three.
   - **A run that's *Queued*:** no runner picked it up. Check that the runner is online in *Settings → Actions → Runners*, and on the Mac: `./svc.sh status` in `~/.agent-runner/<owner>/<repo>/runner`. The Mac must be on and signed in. If the Mac was off for more than 24 h, GitHub dropped the job; maintenance triggers the task again when the Mac is back.
   - **A run that was *skipped*:** the label wasn't `agent:ready`, so the workflow's `if` skipped it.
2. **The run finished without touching the issue:** read its log. Usually the author of the issue or whoever added the label isn't in the `allowlist` (`… is not in the allowlist`). Only allowed users can start the agent.

## The task is in *Blocked*

Read the issue comment: it has the reason, what to do, and links to the branch and the PR if the agent left them. The most common ones:

| Comment | What to do |
|---|---|
| Required sections are missing | Fill in the listed sections (or create the issue with the template) and add `agent:ready` again |
| The repository is public | The agent only works on private repositories |
| The target branch doesn't exist | Fix the **Target branch** field, or leave it empty |
| The PR was left as a draft (`draft_pr`) | Verification didn't pass. Check the PR, then fix or clarify the task and add `agent:ready` again (the agent picks up the branch) |
| Timed out (`timeout`) | The comment shows the latest progress. Split the task, or raise `agent.timeoutMinutes` |
| Environment setup failed (`setup_failed`) | Check the output in the comment and `sandbox.setup`. If the sandbox is in a bad state: `agent-runner sandbox reset --repo owner/repo` |
| Interrupted | The job was cancelled or the Mac restarted. Add `agent:ready` again |

## Tasks fail with `docker_login`, or maintenance opens "Sign in to Docker (`sbx login`)"

The Docker session of `sbx` expired. In a terminal on the Mac:

```bash
sbx login
```

Maintenance closes the issue and retries the affected tasks on its next hourly run.

## Tasks fail with `api_error` and "this login reached its time limit"

The Claude login stored in `sbx` expired. Log in again:

```bash
mkdir -p /tmp/claude-login && sbx run claude /tmp/claude-login
# inside Claude Code: /login, then /exit
```

Then add `agent:ready` again to the failed tasks.

## Tasks fail with `usage_limit`

You reached your Claude usage limit. Nothing to do: maintenance retries the task when the limit resets, up to 3 times. To use less of it, run simple tasks with `model:sonnet`, or lower `AGENT_MAX_CONCURRENT`.

## "⏳ Waiting for a free slot", or tasks fail with `busy`

The Mac already has `AGENT_MAX_CONCURRENT` agents working, across all repos. The task starts as soon as a slot frees up; if the wait runs out (30 min), it fails with `busy` and maintenance retries it. `agent-runner status` shows who holds each slot.

## `sbx` can't find the Claude credential on the runner

It works from your terminal but not in the jobs: the runner service needs `SessionCreate=false` to read the keychain. `doctor owner/repo` checks it. If you reinstalled the service by hand, use the package's template:

```bash
cd ~/.agent-runner/<owner>/<repo>/runner
./svc.sh uninstall
GITHUB_ACTIONS_RUNNER_SERVICE_TEMPLATE="$PWD/.agent-runner.plist.template" ./svc.sh install
./svc.sh start
plutil -extract SessionCreate raw "$(cat .service)"   # false
```

## `agent-runner: command not found` in a job

The runner finds tools through the `.path` file in its directory, copied from the terminal where it was registered. After switching Node versions with nvm, install agent-runner again and add the new bin directory to `.path`, then restart the runner (`./svc.sh stop && ./svc.sh start`). `doctor owner/repo` shows which tools the runner can't find.

## The job fails with exit code 2 and "requires agent-runner X.Y.Z or later"

The reusable workflows were updated and need a newer CLI than the one on the Mac. Install the version the message shows:

```bash
npm i -g @edcilo/agent-runner@X.Y.Z
```

## Maintenance opens "Rotate the agent tokens"

A token is about to expire (14 days or less) or stopped working. Create a new one with the same permissions (see the README: [orchestration token](../README.md#4-orchestration-token-agent_gh_token) and [secrets](../README.md#4-secrets)) and set it on each repo that uses it:

```bash
gh secret set AGENT_GH_TOKEN --repo owner/repo
```

Maintenance closes the issue once the tokens work and none is about to expire.

## The agent pushed to a protected branch (`main_push`)

The comment lists the commits the agent wrote to the base branch or a `protectedBranches` branch. Nothing is reverted automatically: check them and revert the ones that don't belong. To prevent it, turn on branch protection if your plan allows it (see [Security](security.md#protecting-your-branches-the-layers)).

## `prettier --check` fails after `init`

The files `init` generates must match their templates. Add to `.prettierignore` the lines `init` printed:

```
.github/agent-runner.yml
.github/ISSUE_TEMPLATE/agent-task.yml
.github/workflows/agent-*.yml
MANUAL.md
```

## `doctor` says the workflow files are outdated

A new version changed the templates. Run `agent-runner init owner/repo` again: it opens a PR with only what changed, and doesn't touch your `.github/agent-runner.yml`.

## The maintenance cron doesn't run

GitHub may take hours to activate the schedule of a new workflow, and schedules only run on the default branch. You can run it by hand: `gh workflow run agent-maintenance.yml -f dry_run=false`.

## What is the agent doing right now?

On the Mac, no token needed:

```bash
agent-runner progress --issue <n> --repo owner/repo --follow
```

It shows each agent message (💬) and action (🔧) as they happen. The full logs of each run are in `~/.agent-runner/<owner>/<repo>/logs/`.

## Still stuck?

Search the [issues](https://github.com/edcilo/agent-runner/issues) or open one with the output of `agent-runner doctor owner/repo` and the failure comment. Remove tokens, private repo names and code you can't share. For security problems, follow [SECURITY.md](../SECURITY.md) instead.
