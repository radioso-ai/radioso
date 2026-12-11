---
title: "Agent Fix: Issues Into Draft Pull Requests"
description: "How a failing main branch or nightly eval becomes an issue, how the agent:fix label hands an issue to Claude Code, and how to set the loop up."
last_updated: 2026-12-09
---

# Agent Fix: Issues Into Draft Pull Requests

Two GitHub workflows turn problems into draft pull requests without anyone starting a session. **Failure Issues** files an issue when `main` breaks or a nightly eval suite regresses. **Agent Fix** gives an issue to Claude Code, which writes a test that reproduces the bug, fixes it, and opens a draft pull request. A maintainer still reviews and merges every change.

## How a failure becomes an issue

Failure Issues watches three workflows and files only the failures that matter on `main`:

| Workflow | Runs it reports | Before filing |
|---|---|---|
| CI | Pushes to `main` | Retries the failed jobs once and waits for the result. A job that passes on retry is a flake, and nothing is filed. |
| Conversation Quality Evals | The nightly scheduled run | Files at once. Each case is already sampled several times against the committed baseline, and a rerun spends model tokens. |
| Email Behaviour Evals | The nightly scheduled run | Files at once, for the same reason. |

Each workflow gets one open issue, titled `Failing on main: <workflow>`, labeled `bug`, `ci-failure` and `agent:fix`. The body links the run, the commit and each failed job with its failed step. A later failure of the same workflow adds a comment to that issue rather than opening another, and it does not start a second agent run. If a later run of the same workflow on `main` has already passed by the time a failure is ready to file, the failure is dropped: someone fixed it while the retry ran. Close the issue when the fix merges (a `Fixes #N` line in the pull request does it), and the next failure opens a fresh one.

A nightly eval run whose model provider is out of credit ends on a step named `Infrastructure failure: model provider quota exhausted`, because the eval runners exit with code 75 for that case. Failure Issues files such a run under its own title, `Infrastructure failure on main: <workflow>`, as `bug` and `ci-failure` without `agent:fix`, and starts no agent: the fix is adding credit, not a code change. A code failure on a later night still opens or joins `Failing on main: <workflow>` and starts the agent as usual. If the same run also failed a step of its own, it is filed as any other failure.

To report a run by hand, for example one that failed before these workflows existed, run **Failure Issues** from the Actions tab with the run's id. It files the run as it stands, without a retry and even if `main` has passed since, because you asked for it. The other rules still apply, so a pull request run or a manual eval run is ignored.

## How the agent works an issue

Add the `agent:fix` label to an issue, or run **Agent Fix** from the Actions tab with an issue number. Failure Issues starts it for each issue it opens.

The run first decides whether it may start. It explains on the issue and stops when:

- the label was added by someone without write access to the repository;
- the issue is closed, or is a pull request;
- the issue is labeled `in progress`, which means someone already has it;
- an open pull request already references the issue;
- three agent runs are already working;
- neither credential secret is set.

A skipped run removes `agent:fix`, so adding the label again starts a fresh attempt.

When it may start, the run labels the issue `in progress` and gives Claude Code the issue number. The agent reads `CLAUDE.md`, works on the branch `agent/issue-<number>`, writes a failing test, fixes the cause, runs the affected tests and typecheck, lints the files it changed, and opens a **draft** pull request ending in `Fixes #<number>`. CI runs on that pull request as it does on any other.

The agent stops with a comment instead of a pull request when the failure is infrastructure (credentials, quota, an outage), when the fix needs a design decision, a database migration, or changes under `infra/` or `.github/`, or when it cannot reproduce the problem in a test. If the run ends without a pull request, the workflow removes `in progress` and `agent:fix`, and links the run log when the run failed.

The runner has Postgres and Redis for unit and integration tests. It has no model API key and no browser, so live evals and Playwright e2e are left to the reviewer; the pull request says which of them the change needs.

## Set it up

1. Install the [Claude GitHub App](https://github.com/apps/claude) on the repository. The agent pushes and opens pull requests with the app's token, which is what makes CI run on them; pushes made with the workflow's own token start no workflows.
2. Add one repository secret under **Settings → Secrets and variables → Actions**:
   - `ANTHROPIC_API_KEY`: an Anthropic Console API key. Runs bill that account.
   - `CLAUDE_CODE_OAUTH_TOKEN`: the output of `claude setup-token`. Runs bill your Pro or Max plan and count against the same usage limits as your interactive sessions.
3. Keep the `agent:fix`, `ci-failure` and `in progress` labels. The workflows apply them by name; recreate any that gets deleted.

The agent runs `claude-sonnet-5-5`. To use another model, change `--model` in `.github/workflows/agent-fix.yml`.

## What keeps it safe

- **A person starts every run on a person's issue.** The agent starts only for a label added by someone with write access, and dispatching a workflow takes write access too, so an outsider cannot start it. A triager's label gets a comment saying so. The one bot the agent accepts is `github-actions`, the account Failure Issues dispatches as. Read an outsider's issue before you label it: the agent treats issue text as a bug report, but the text still reaches the model.
- **The run holds no deployment credentials.** The job reads no environment secrets and no `OPENAI_API_KEY`, and the web tools are switched off, so there is little to leak and no easy channel to leak it through.
- **`main` takes no direct pushes.** The repository ruleset requires a pull request and a passing **CI Gate**, so the agent's only way in is the draft it opens.
- **Security reports stay private.** A public issue or pull request discloses a vulnerability before the fix ships. Report and fix those as `SECURITY.md` describes, never through `agent:fix`.

## Common failure modes

- **The run comments that no credential is set.** Add one of the two secrets, then add `agent:fix` again.
- **The agent pushed a branch but CI never ran on the pull request.** The Claude GitHub App is not installed on the repository, so the push came from a token that starts no workflows.
- **A flaky CI job still produced an issue.** It failed on the first run and again on the retry, on the same commit. A flake that fails twice in a row is worth fixing, and the agent works from the retry's failed logs.
- **An eval issue keeps collecting comments.** Each nightly run that stays below the baseline adds one. The issue closes when a pull request carrying `Fixes #<number>` merges.

## Read next

- [Lint And Dead-Code Gates](./code-quality-gates.md): the gates the agent runs before it pushes.
- [Cutting A Release](./releases.md): why the pull request title the agent writes becomes a changelog line.
