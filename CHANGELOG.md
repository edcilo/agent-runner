# Changelog

All notable changes to this project are documented here. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project follows [Semantic Versioning](https://semver.org/): from 1.0.0 on, `.github/agent-runner.yml`, the labels, the task sections and the commands are the public API, and an incompatible change to them is a new major version.

Versions before 1.0.0 were installed from the repository's tags and were never published to npm.

## [Unreleased]

## [1.1.0] - 2026-12-11

### Added

- `sandbox.network` in `.github/agent-runner.yml`: hosts the repo's sandbox can reach besides the `sbx` global policy. They're applied on every task, so they survive the sandbox being recreated, and patterns that open too much (`*`, `**`, `*.com`) are rejected. `network: []` removes them.
- `sandbox.mcp`: remote MCP servers registered on the Mac with `sbx mcp add` that the agent can use. They're loaded into the sandbox on every task, and the agent's rules tell it to treat what they return as data and not to write or act outside the repo through them unless the task asks.
- `agent-runner runner repath`: after changing Node versions, writes the terminal's `PATH` to every runner's `.path` and restarts its service. It skips runners with a job in progress (or waits with `--wait`) and refuses when the `PATH` comes from `npx`.
- `doctor owner/repo` checks `sandbox.network` against the sandbox's rules (and warns about rules added by hand), each `sandbox.mcp` server, the repo's skills in `.claude/skills/`, `.claude/` in `agent.protectedPaths`, and the `node` and `agent-runner` the runner runs. `doctor` without a repo checks the Node of every runner and that the `sbx` skills folder is empty.
- Documentation: the configuration guide covers `sandbox.network`, `sandbox.mcp` and the repo's skills; the README has a "Change the Node version" section; the security model and troubleshooting cover the network, MCP servers, skills and Node changes.

### Changed

- `agent.protectedPaths` defaults to `[".github/", ".claude/"]`, and `init` writes both, so the agent leaves its own skills and settings alone unless the task asks. Existing configs keep their value; `doctor` warns and prints the line to paste.
- `MANUAL.md` explains `sandbox.network` and `sandbox.mcp` to task authors. `doctor` reports it as outdated: running `init` again opens a PR with the new version, which is optional.
- `sandbox.network` and `sandbox.mcp` need this version on the Mac: older CLIs reject the unknown keys.

### Security

- Sandboxes are created with a static MCP gateway. Before, the agent could add any MCP server registered on the Mac to its sandbox. Existing sandboxes are recreated on their next task or by maintenance.
- Local MCP servers, which would run on the Mac outside the sandbox, are refused.
- The agent no longer gets the claude.ai connectors of the Claude account (mail, drive, calendar…), and can't revoke the authorization of an MCP server.

## [1.0.2] - 2026-12-07

### Changed

- Without `sandbox.image` or `sandbox.verify`, the agent runs the code with the official Docker Hub image for the project's language instead of giving up, and says in the PR which image it used so it can be set in `sandbox.image`. It still never installs languages inside the sandbox.
- `init` explains its `sandbox.setup`, `sandbox.verify` and `sandbox.image` questions, with an example and what happens if they're left empty, and when there's no `image` or `verify` (as in an empty repo), says the agent will pick an image and that `sandbox.setup` runs on the base branch, so an empty repo needs only `image`.
- `init` says its direct commit is on GitHub (`git pull` to get it), and links to the README section on creating the tokens when secrets are missing.
- The `draft_pr` hint suggests `sandbox.image` or `sandbox.verify` when the agent lacked the project's language.
- README: what `init` asks about the sandbox and how to choose it, the per-repo fine-grained token from the Mac setup, the first task in an empty repo, and the organization as *Resource owner* and SSO in the token steps.

## [1.0.1] - 2026-12-05

### Fixed

- `doctor` waits when GitHub doesn't find the diagnose run it just dispatched yet, instead of failing with `Not Found`.

## [1.0.0] - 2026-12-04

The first public release, published to npm as `@edcilo/agent-runner`.

### Added

- English and Spanish. A repo's `language` (`en` or `es`; `init` asks, `en` by default) sets the language of the Issue Form, the orchestrator's comments and issues, `MANUAL.md`, label and column descriptions, `TASK.md`, the agent's rules and its PR description. The CLI uses `AGENT_LANG` or the system language. Task headings are read in both languages.
- `agent-runner doctor` without a repo checks the Mac: macOS, Node, the `gh` session and its scopes, Docker Desktop, `sbx`, the Claude credential, `config.env` and the repos with a runner.
- `init` and `doctor` check the `gh` token scopes before starting and say which `gh auth refresh` to run.
- Repos owned by organizations: `init` creates the Project in the organization and lists what it may require (SSO, token approval, Actions policies).
- A configurable workflows repo (`workflows.repo`, `init --workflows owner/name`) for forks.
- The token rotation issue also opens when a token stops working, and closes once the tokens work again.
- Dependabot version updates for the package's dependencies and actions.
- CI on every pull request, and releases to npm with trusted publishing and provenance.
- Documentation for third parties: README in English (Spanish in `README.es.md`), `docs/` (configuration, security, troubleshooting), `CONTRIBUTING.md` and `SECURITY.md`.

### Changed

- **Install and update from npm:** `npm i -g @edcilo/agent-runner@X.Y.Z`. The `--requires` error and `doctor` show that command.
- The repos call the reusable workflows with the major tag `@v1`.
- `doctor` accepts repos from any account when the workflows repo is public.
- License: MIT.

### Removed

- `scripts/install.sh`, which installed a version from the repository's tags.

### Fixed

- `doctor` dispatches the diagnose workflow with the current GitHub API version.

### Security

- `zod` 4.6.6, which fixes memory exhaustion when validating oversized constrained collections.

## [0.4.1] - 2026-11-13

### Fixed

- `progress --follow` explains a run that fails or is cancelled while preparing (mirror copy or sandbox), instead of waiting.

## [0.4.0] - 2026-11-13

### Added

- `agent-runner progress --issue <n>` shows the latest run of an issue on the Mac: state, time, turns, tokens, cost and one line per agent message or action. `--follow` keeps showing new output until it finishes.
- `status` suggests `progress --follow` for each busy agent slot.

## [0.3.5] - 2026-10-29

### Fixed

- The `docker_login` reason fits on one line, and the maintenance summary is clearer.

## [0.3.4] - 2026-10-29

### Added

- Expired `sbx` Docker sessions are classified as `docker_login`. Maintenance keeps running, opens a "Sign in to Docker (`sbx login`)" issue and fails its job so GitHub sends an email; once `sbx` responds again, it closes the issue and retries the affected tasks.

## [0.3.3] - 2026-10-28

### Added

- A PR review pass is skipped when nothing was published or edited since the last addressed pass ("No new comments"). The "Review addressed" comment keeps the date of the latest review activity the agent received.

## [0.3.2] - 2026-10-23

### Changed

- Documentation for PR review iteration.

## [0.3.1] - 2026-10-23

### Fixed

- The agent updates existing PRs with `gh api` instead of `gh pr edit`, which fails inside the sandbox because of a GitHub error about Projects (classic).

## [0.3.0] - 2026-10-23

### Added

- PR review iteration: `agent:ready` on an agent PR relays the request to the task's issue (`agent-review.yml` and `agent-runner review`), the agent gets the whole review history (threads, reviews, conversation) in `TASK.md`, and the orchestrator reports the outcome on the PR.

## [0.2.7] - 2026-10-22

### Changed

- The package README, a generic `MANUAL.md`, and a repo owner check in `doctor`.

## [0.2.6] - 2026-10-22

### Added

- Global Mac settings in `~/.agent-runner/config.env`.

## [0.2.5] - 2026-10-22

### Added

- `init` warns about Prettier and the lines `.prettierignore` needs, and its npm setup doesn't rewrite the lockfile.

## [0.2.4] - 2026-10-19

### Fixed

- The suggested pnpm setup keeps the store inside `node_modules`.

## [0.2.3] - 2026-10-19

### Fixed

- The agent's commits are signed with the noreply email of the token's owner, so GitHub attributes them to that account.

## [0.2.2] - 2026-10-19

### Added

- The Issue Form's target branch placeholder comes from the config, and `init` and `doctor` fall back to the `gh` session token.

## [0.2.1] - 2026-10-19

### Fixed

- Tokens are kept out of request parameters, the installer is safer, and `doctor` checks the `sbx` login.

## [0.2.0] - 2026-10-18

### Added

- `agent-runner init`: labels, the Project and its columns, repo settings, the workflow files, the Issue Form, `MANUAL.md` and a runner install script.
- `agent-runner doctor`: checks that a repo is ready, and tests the agent token in a temporary sandbox.

## [0.1.2] - 2026-10-17

### Added

- Reusable workflows (`workflow_call`) that each repo calls.

## [0.1.1] - 2026-10-17

### Fixed

- Install from a packed tarball instead of `npm i -g git+ssh://…`.

## [0.1.0] - 2026-10-17

### Added

- The first version of the orchestrator: an issue with `agent:ready` runs Claude Code in a Docker Sandbox on the Mac and delivers a pull request.
- Failure classification with reasons and next steps, the branch and PR in failure comments, full run logs, and detection of agent commits on protected branches.
- Task changes during a run are detected and the task is queued again; reruns tell the agent about previous work.
- `close`, `recover` and `maintain`: label cleanup, interrupted runs, stuck and expired tasks, automatic retries after usage limits, and token expiration warnings.
- `status` with runs, Claude usage and token expiration.
- One reusable sandbox per repo, a global limit of agents on the Mac, protected paths and the sandbox environment from `.github/agent-runner.yml`, a target branch per task, and closing issues when their PR merges into any branch.
- The version check (`--requires`) between the workflows and the CLI.

[Unreleased]: https://github.com/edcilo/agent-runner/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/edcilo/agent-runner/compare/v1.0.2...v1.1.0
[1.0.2]: https://github.com/edcilo/agent-runner/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/edcilo/agent-runner/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/edcilo/agent-runner/compare/v0.4.1...v1.0.0
[0.4.1]: https://github.com/edcilo/agent-runner/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/edcilo/agent-runner/compare/v0.3.5...v0.4.0
[0.3.5]: https://github.com/edcilo/agent-runner/compare/v0.3.4...v0.3.5
[0.3.4]: https://github.com/edcilo/agent-runner/compare/v0.3.3...v0.3.4
[0.3.3]: https://github.com/edcilo/agent-runner/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/edcilo/agent-runner/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/edcilo/agent-runner/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/edcilo/agent-runner/compare/v0.2.7...v0.3.0
[0.2.7]: https://github.com/edcilo/agent-runner/compare/v0.2.6...v0.2.7
[0.2.6]: https://github.com/edcilo/agent-runner/compare/v0.2.5...v0.2.6
[0.2.5]: https://github.com/edcilo/agent-runner/compare/v0.2.4...v0.2.5
[0.2.4]: https://github.com/edcilo/agent-runner/compare/v0.2.3...v0.2.4
[0.2.3]: https://github.com/edcilo/agent-runner/compare/v0.2.2...v0.2.3
[0.2.2]: https://github.com/edcilo/agent-runner/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/edcilo/agent-runner/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/edcilo/agent-runner/compare/v0.1.2...v0.2.0
[0.1.2]: https://github.com/edcilo/agent-runner/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/edcilo/agent-runner/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/edcilo/agent-runner/releases/tag/v0.1.0
