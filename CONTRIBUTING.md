# Contributing

Thanks for your interest in agent-runner. Bug reports, documentation fixes and pull requests are welcome.

- **Bugs and questions:** open an [issue](https://github.com/edcilo/agent-runner/issues) with the output of `agent-runner doctor owner/repo` and the failure comment, without tokens or private code. Check [troubleshooting](docs/troubleshooting.md) first.
- **Security problems:** don't open an issue; follow [SECURITY.md](SECURITY.md).
- **Larger changes:** open an issue first to agree on the approach. The [scope](README.md#scope) is deliberately narrow (macOS, Docker Sandboxes, Claude Code, private repositories).

## Development setup

You need Node.js 24 or later. The tests don't need a Mac, Docker, `sbx` or network access: they use in-memory doubles.

```bash
git clone https://github.com/edcilo/agent-runner.git
cd agent-runner
npm ci
npm test                         # vitest
npm run typecheck                # tsc --noEmit
npm run dev -- show --issue 1    # runs src/cli.ts with tsx, without building
```

To try your copy as the global `agent-runner` on a Mac with a real repo: `npm run build && npm link` (undo it with `npm i -g @edcilo/agent-runner@X.Y.Z`). The runner of an enabled repo would then run your copy too: stop it or use a test repo.

## How we work

- **Tests first.** Write a failing test for the behavior, then the code. Every change needs tests; bug fixes need a test that reproduces the bug. Tests live in `tests/` with the same names as `src/`.
- **Both languages.** Every text a person reads (CLI output, comments on GitHub, the files `init` writes, the agent's rules) exists in English and Spanish:
  - texts live in catalogs built with `localized({ es, en })`, and `en` is typed as `typeof es`, so the typecheck fails if a translation is missing;
  - templates live in `templates/` (Spanish) and `templates/en/` (English);
  - Spanish tests run with `AGENT_LANG=es` (see `tests/setup.ts`); add an English test for new texts.
- **No secrets in arguments or logs.** Tokens reach `sbx` through stdin and other processes through the environment; error messages never include them. Read [docs/security.md](docs/security.md) before touching tokens, the sandbox or the workflows.
- **Reusable workflows** (`.github/workflows/`, except `ci.yml` and `release.yml`) run on users' self-hosted runners. If a change needs a newer CLI, raise `AGENT_RUNNER_REQUIRES` in the same release. Pass event data through `env:`, never interpolated into scripts.
- **Commits** follow [Conventional Commits](https://www.conventionalcommits.org), in English: `feat:`, `fix:`, `docs:`, `test:`, `ci:`, `chore:`.

## Pull requests

1. Fork the repository and create a branch from `main`.
2. Make the change with its tests, and update the documentation (README, `README.es.md`, `docs/`, the `MANUAL.md` templates) if behavior changes.
3. Check that `npm test` and `npm run typecheck` pass. The CI runs them, plus `npm pack`, on every pull request.
4. Open the pull request explaining what changes and why, and how you verified it.

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).

## Code structure

```
src/
  cli.ts                 # commands and exit codes
  services.ts            # composition: builds octokit and the modules from the configuration
  version.ts             # package version, --requires and the install command
  messages.ts            # CLI texts (es/en)
  i18n/index.ts          # languages, AGENT_LANG and localized catalogs
  config/
    config.ts            # environment variables, config.env, labels and columns
    repo-config.ts       # .github/agent-runner.yml
    paths.ts             # per-repository paths and sandbox name
    models.ts            # model:* labels → model
  github/
    task.ts              # parses the Issue Form sections (both languages)
    issues.ts            # reads the issue and its comments
    labels.ts            # agent:* labels (exclusive states and flags)
    board.ts             # Project columns (GraphQL)
    comments.ts          # comment templates
    pulls.ts             # finds the open PR of agent/issue-<n> and reads a PR
    pr-review.ts         # PR review: threads, reviews, conversation and addressed marks (GraphQL)
    branches.ts          # finds and deletes the agent branch
    main-guard.ts        # layer 3: agent commits on the protected branches
    meta.ts              # invisible metadata in comments (retries, addressed review)
    maintenance-gateway.ts # maintenance queries (issues by label, timeline)
    token-expiry.ts      # token expiration and the "Rotate the agent tokens" issue
    scopes.ts            # gh token scopes that init and doctor need
    docker-login.ts      # the "Sign in to Docker (`sbx login`)" issue
    dispatch.ts          # launches a workflow (doctor's token test)
    repo-files.ts        # repo files and visibility (API)
  orchestrator/
    run.ts               # state machine of a run
    changes.ts           # detects task changes during the run
    close.ts             # cleanup when an issue closes
    merged.ts            # closes the issue of a merged agent PR
    review.ts            # relays agent:ready from an agent PR to its issue
    previous-work.ts     # branch, PR and review of a previous run
    recover.ts           # recovery of an interrupted run
    maintain.ts          # periodic maintenance
    maintenance-actions.ts # maintenance retries (comment, board, label)
    usage-limit.ts       # when to retry after usage_limit, busy or docker_login
    status.ts            # output of `status`
    task-file.ts         # builds TASK.md
    show.ts              # output of `show`
    messages.ts          # what the repo sees: comments, issues, hints (es/en)
    task-messages.ts     # task headings, TASK.md and the agent's rules (es/en)
    agent.ts             # agent interface (+ simulated agent)
    workspace.ts         # writes TASK.md to disk
    sandbox-admin.ts     # sandbox reset and sandbox ls
  sandbox/
    agent-runner.ts      # real agent: mirror copy → sandbox → Claude → PR → cleanup
    sbx.ts               # sbx CLI adapter
    mirror.ts            # HTTPS mirror copy of the repository
    prompts.ts           # agent rules and Claude Code command
    claude-output.ts     # reads stream-json: result, usage, limits and progress
    failures.ts          # failure classification and hints
    run-log.ts           # full log and event log of each run
    progress.ts          # reads the event log: turns, tokens, one line per message or action
    run-progress.ts      # latest run of an issue, its state and the output of `progress`
    follow-progress.ts   # `progress --follow`
    lifecycle.ts         # reuse, reset or recreate the repo's sandbox
    slots.ts             # global agent limit (lockf locks)
  init/
    github.ts            # labels, Project, columns and settings
    files.ts             # stack detection, config, workflows, Issue Form, MANUAL and CLAUDE.md
    runner.ts            # install-runner.sh script
    messages.ts          # init texts and what it writes in the repo (es/en)
  doctor/
    doctor.ts            # order of the checks and the token test
    mac.ts               # doctor without a repo: the Mac
    checks.ts            # each check and how to fix it
    token-check.ts       # agent token test in a temporary sandbox
    messages.ts          # doctor texts (es/en)
  system/command.ts      # process execution (no shell, timeout, stdin, incremental output)
templates/               # files init writes in each repo (Spanish), the runner's plist template
  en/                    # the same files in English
tests/                   # same names as src/, with in-memory doubles (no network)
```
