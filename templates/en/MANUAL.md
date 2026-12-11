# Manual: how to create a task for the agent

Step by step to ask the agent (Claude Code) for a task from the [{{projectTitle}}]({{projectUrl}}) board and get it back as a pull request.

> **Requirements:** be an allowed user ({{allowlist}}). The Mac must be on with the user signed in, because the runner runs as a service of your user. If the Mac is off, the task waits in the queue and runs when it's back (see [If something goes wrong](#7-if-something-goes-wrong)).

## Quick summary

1. **New issue** → **"Agent task"** template → fill in the fields → **Create**.
2. Review the task (card in *Backlog*).
3. (Optional) `model:sonnet` label for a simple task.
4. **`agent:ready`** label → the agent works (*In progress*).
5. Comment with the PR (*In review*) → review → **Squash and merge** → *Done*.
6. Changes needed? Comment on the PR and add **`agent:ready` to the PR** → the agent addresses the review.

---

## 1. Create the issue

**From the web (recommended):**
1. Open the [`{{repo}}`](https://github.com/{{repo}}) repository → **Issues** tab → **New issue**.
2. Choose the **"Agent task"** template.
3. Fill in the fields (see section 2) and click **Create**.

The issue is added to the board automatically, in the **Backlog** column. Nothing runs yet.

> You can also create a *draft* from the board and then use **Convert to issue**, but then you don't get the template and you have to write the sections by hand (see [Without the template](#without-the-template)).

**From the terminal:**

```bash
gh issue create --repo {{repo}} --project "{{projectTitle}}" \
  --title "Add a function to generate slugs" --body-file task.md
```

With `gh` you have to pass `--project` explicitly, and `task.md` must use the same headings as the template (see [Without the template](#without-the-template)).

## 2. Fill in the fields

The agent **only knows what you write here** and what's in the repository's code. It can't ask you anything while it works.

| Field | Required | What to write |
|---|---|---|
| **Title** | Yes | A concrete action: "Add…", "Fix…", "Change…". |
| **Goal** | Yes | What must be achieved, in one or two sentences. |
| **Context** | Yes | Why it's needed, background, links or previous decisions. |
| **Acceptance criteria** | Yes | **Verifiable** conditions, one per line (`- [ ] …`). The agent uses them to decide whether it's done. |
| **Files or modules involved** | No | Paths or modules that will probably need changes. They save it exploration time. |
| **Constraints** | No | What it must **not** do: new dependencies, out-of-scope folders, etc. |
| **How to verify** | Yes | Commands that check the result (tests, scripts). The agent runs them before opening the PR, in addition to the repo's verification (`sandbox.verify` in `.github/agent-runner.yml`). |
| **Target branch** | No | Branch the PR will go to, if it isn't the configured one (`pullRequest.base`). It must exist. Changing it while the agent works queues the task again, and in the rerun the agent moves its branch and the PR to the new base. |

**Tips for a good task**
- **Criteria with concrete input and output examples:** "`slugify("Hello World")` returns `hello-world`" is better than "converts the text correctly".
- **Ask for tests in the criteria:** for example, "There are tests for the cases in the criteria and they pass".
- **One task, one PR.** If the task is large, split it into several issues: the agent has a limit of {{timeoutMinutes}} min per run.
- **Don't ask for changes in `.github/workflows/`:** the agent's token can't modify them and the push would fail. The paths in `agent.protectedPaths` (by default, `.github/` and `.claude/`) are only changed if the task explicitly asks for it, and you'd have to review those changes with special care.
- **Websites and MCP servers:** the agent only reaches the sites `sbx` allows and those in `sandbox.network`, and only uses the MCP servers in `sandbox.mcp` (in `.github/agent-runner.yml`). If the task needs another one, add it there before launching it. It treats what an MCP server returns as data, and doesn't use it to write outside the repository unless the task explicitly asks for it.
- **If "How to verify" doesn't pass,** the agent opens the PR **as a draft** and the task is marked as failed (*Blocked*).

### Full example

Adapt it to your repo: paths, language and verification commands.

```markdown
Title: Add a function to generate slugs

Goal
  Add a `slugify(text)` function that turns a title into a slug:
  lowercase, without accents and with spaces turned into hyphens.

Context
  File names and URLs are currently written by hand from the titles.
  The function will be used in the publishing form.

Acceptance criteria
  - [ ] `slugify("Hello World")` returns `hello-world`.
  - [ ] Accents are removed: `slugify("Café Déjà Vu")` returns `cafe-deja-vu`.
  - [ ] Repeated hyphens are collapsed and leading and trailing ones are removed.
  - [ ] An empty text returns an empty string.
  - [ ] There are tests for these cases and they pass.

Files or modules involved
  - src/utils/ (new module)

Constraints
  - Don't add new dependencies.
  - Don't change the publishing form (only the function and its tests).

How to verify
  npm test
```

### Without the template

If you create the issue from `gh` or from a *draft*, the orchestrator reads the sections `### Goal`, `### Context`, `### Acceptance criteria`, `### Files or modules involved`, `### Constraints` and `### How to verify`. If a required one is missing, the task goes to *Blocked* with a comment that says which one.

## 3. Review it before launching it

With the card in *Backlog*, reread the task: could someone without context do it with only what it says?

To see exactly what the agent will get (optional, on the Mac):

```bash
GH_TOKEN=$(gh auth token) AGENT_REPO={{repo}} agent-runner show --issue <n>
```

It shows the task summary, whether a required section is missing, and the `TASK.md` the agent will get.

## 4. (Optional) Choose the model

| Label | Model | When |
|---|---|---|
| *(none)* or `model:opus` | Claude Opus 5.5 | Default; tasks with design work or several files. |
| `model:sonnet` | Claude Sonnet 5.5 | Simple, well-scoped tasks; uses less of the usage limit. |

Add it **before** `agent:ready`.

## 5. Launch the task: `agent:ready`

In the issue, under **Labels**, add **`agent:ready`**. Within seconds the orchestrator takes it:

| Moment | Label | Column | What you see in the issue |
|---|---|---|---|
| Taken | `agent:working` | *In progress* | Comment "🤖 Task taken by the agent" with the link to the Actions run |
| Finished well | `agent:review` | *In review* | Comment with the **PR**, the agent's summary and the usage (turns, duration, equivalent cost) |
| Failed | `agent:failed` | *Blocked* | Comment with the **reason**, **what to do** and links to the branch or PR if it left them |

A simple task takes 1 to 3 minutes. You can follow it live in the **Actions** tab → *Agent run*.

**Want to change something while it works?** Edit the title or the description, or add a comment with instructions. When it finishes, the orchestrator detects the change, comments what changed and **launches a second pass** on the same branch and the same PR. No need to add `agent:ready` again.

## 6. Review and merge the PR

1. Open the PR from the comment (branch `agent/issue-<n>`, with `Closes #<n>`).
2. Review the code and the description. The agent explains what it did and how it verified it.
3. **Changes needed?** Ask the agent from the PR:
   1. Leave your comments: on the code lines (**Files changed**), when submitting the review (**Review changes** → *Comment*) or in the PR conversation. You can leave several before launching it.
   2. When you're done, add the **`agent:ready` label to the PR**. It's removed automatically and the issue goes back to *Ready for agent*.
   3. The agent picks up the same branch, addresses the comments and updates the PR. In the description it explains what it addressed and what it didn't (and why). When it finishes, it leaves a "✅ Review addressed" comment on the PR.

   Keep in mind:
   - The agent gets the **whole review history**. **Resolve** (*Resolve conversation*) the threads already addressed: that way it knows not to redo them.
   - When you submit the review, GitHub may mark **all its threads as resolved**. Before adding the label, check in **Files changed** that the ones you want addressed are still open (*Unresolve conversation*).
   - The agent **doesn't reply in the threads**; its answer is in the PR description and the final comment.
   - Only comments from allowed users count, and **not** those of a review you haven't submitted yet (*pending*).
   - Don't use *Request changes*: GitHub doesn't allow it on your own PR, and the agent's PRs are opened under the name of its token's owner.
   - If the agent is working when you add the label, the review is addressed as soon as it finishes. If that pass already saw all your comments, it isn't repeated: you'll see "ℹ️ No new comments" on the PR.
   - It also works from the **issue**: a comment with what's missing and `agent:ready` on the issue. The agent still sees the PR review.
4. **Is it good?** **Squash and merge**. Automatically:
   - the issue is closed and the card moves to *Done*, also if the PR goes to a branch other than the default one (e.g. `develop`): *Agent merged* closes it with the comment "Merged into `<branch>`";
   - the branch is deleted;
   - *Agent close* removes the `agent:*` labels.

## 7. If something goes wrong

The failure comment always includes the **reason** and **what to do**. The most common cases:

| Reason | What to do |
|---|---|
| **Missing sections** | Complete the listed sections and add `agent:ready` again. |
| **Environment setup failed** (`setup_failed`) | Check the output in the comment and `sandbox.setup`, `sandbox.network` or `sandbox.mcp` in `.github/agent-runner.yml` (the comment says which one failed). If the sandbox is in a bad state, run `agent-runner sandbox reset`. Add `agent:ready` again. |
| **The repository is public** | The agent only works on private repositories. Make the repo private and add `agent:ready` again. |
| **Target branch missing or invalid** | Fix the **Target branch** field (or leave it empty) and add `agent:ready` again. |
| **The PR targets another branch** (`wrong_base`) | Change the PR's base (`gh pr edit <n> --base <branch>`) or add `agent:ready` again so the agent fixes it. |
| **Draft PR** (verification didn't pass) | Check the PR. Fix or clarify the task and add `agent:ready` again (it picks up the branch). |
| **Timed out** (`timeout`) | The comment shows the **latest progress**. Split the task (or increase `agent.timeoutMinutes` in `.github/agent-runner.yml`) and add `agent:ready` again. |
| **Claude usage limit** | **Nothing:** maintenance retries it automatically when the limit resets (up to 3 times). |
| **⏳ Waiting for a free slot** | **Nothing:** the Mac already has the maximum number of agents working, across all repos (2 by default; change it in `~/.agent-runner/config.env`). The task starts as soon as one frees up. If the wait runs out (30 min by default), it fails with `busy` and maintenance retries it automatically (up to 3 times). `agent-runner status` shows who holds each slot. |
| **Docker session expired** (`docker_login`) | In a terminal on the runner's Mac, run `sbx login`. Meanwhile, maintenance keeps the **"Sign in to Docker (`sbx login`)"** issue open and its job fails every hour (you get GitHub's email). Once the session is back, it closes the issue and retries the task automatically (up to 3 times). |
| **Interrupted** (job cancelled or Mac restarted) | Add `agent:ready` again. |
| **No new comments** (comment on the PR) | The last pass already addressed everything published in the review. For another pass, leave a new comment (or edit one) and add `agent:ready` to the PR again; to repeat the task as is, add `agent:ready` to the issue. |
| **Couldn't address the review** (comment on the PR) | The reason and what to do are in the failure comment on the issue. Fix what it says and add `agent:ready` to the PR again. |
| **No PR** | Check the agent's summary in the comment and clarify the task. |
| ⚠️ **Push to a protected branch** (`main` or another one in `protectedBranches`) | Check the listed commits and revert the ones that don't belong. Nothing is reverted or retried automatically. |

**Mac turned off:** the task waits in the GitHub queue. If more than 24 h go by, the job expires, but maintenance (every hour) launches it again automatically when the Mac is back.

**What's happening right now?** On the Mac:

```bash
GH_TOKEN=$(gh auth token) AGENT_REPO={{repo}} agent-runner status
```

It shows the tasks by state, the sandboxes, the latest runs, the Claude Max usage and the tokens' expiration.

**What is the agent doing on a task?** On the Mac (no token needed):

```bash
agent-runner progress --issue <n> --repo {{repo}} --follow
```

It shows the state (preparing, running, finished or interrupted), how long it's been running, the turns and tokens, and one line per agent message (💬) or action (🔧), with ✗ if it failed. With `--follow` it keeps showing new output until it finishes and closes with the summary (cost and PR); Ctrl+C exits without affecting the task. Without `--follow` it shows the last 20 lines (`--all`, every line).

**Cancel a running task:** Actions → the *Agent run* run → **Cancel workflow**. The task goes to *Blocked* as interrupted.

---

More technical details: [`agent-runner`](https://github.com/{{workflowsRepo}}) README. This file is generated by `agent-runner init`.
