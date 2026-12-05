# Security policy

## Reporting a vulnerability

Please **don't open a public issue** for a security problem. Report it privately through GitHub: [**Report a vulnerability**](https://github.com/edcilo/agent-runner/security/advisories/new) (the *Security* tab of this repository).

Include what you found, how to reproduce it, the agent-runner version (`agent-runner --version`) and what an attacker could do with it. Leave out real tokens and private code.

You'll get an answer within 7 days. Once a fix is published, the advisory will credit you, unless you prefer otherwise.

## Supported versions

Only the latest `1.x` release gets security fixes. Update with `npm i -g @edcilo/agent-runner@X.Y.Z`.

## Scope

In scope: the `agent-runner` CLI, the reusable workflows in [`.github/workflows/`](.github/workflows/), the files `init` generates ([`templates/`](templates/)) and the runner install script it writes.

Out of scope: vulnerabilities in GitHub, Docker Sandboxes (`sbx`), Claude Code or the GitHub Actions runner themselves (report them to their vendors), and setups the documentation advises against, such as public repositories or running `sbx secret import` with the job's environment.

## Security model in short

- **Private repositories only.** The self-hosted runner executes code on your Mac; `init` and `run` refuse public repositories.
- **The agent never sees a token.** It works in a Docker Sandbox; `sbx` injects the agent's GitHub token and the Claude credential through its proxy.
- **Least privilege.** The agent's token is fine-grained, one per repository, without the *Workflows* permission. The orchestration token never enters the sandbox.
- **Only allowed users** can start the agent, and only their comments reach it.
- **Protected branches are checked after every run** for agent commits.
- **The runner only runs published code**, installed from npm with a pinned version.

The full model, the remaining risks of a self-hosted runner and a checklist are in [docs/security.md](docs/security.md).
