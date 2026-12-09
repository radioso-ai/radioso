/**
 * Decides whether an Agent Fix run may work on an issue, claims the issue when it may, and
 * releases the claim when a run ends without a pull request.
 *
 * The Agent Fix workflow calls these through actions/github-script, which passes in its Octokit
 * client and core toolkit. docs/agent-fix.md describes the loop they belong to.
 */

export const AGENT_LABEL = 'agent:fix'
export const AGENT_WORKFLOW = 'agent-fix.yml'
export const CLAIM_LABEL = 'in progress'

// Each run holds a model session for up to an hour and a half, and every run shares one account's
// rate limit. Three at once leaves room for the people working in the repo on the same account.
export const MAX_CONCURRENT_AGENT_RUNS = 3

const agentBranch = (issueNumber) => `agent/issue-${issueNumber}`

const labelNames = (issue) => (issue.labels ?? []).map((label) => (typeof label === 'string' ? label : label.name))

const skipped = (reason, message) => ({ start: false, reason, message })

/** Numbers of the open pull requests whose text references the issue, from its timeline. */
export function openLinkedPullRequests(timeline) {
  const numbers = new Set()
  for (const event of timeline) {
    const source = event.event === 'cross-referenced' ? event.source?.issue : undefined
    if (source?.pull_request && source.state === 'open') numbers.add(source.number)
  }
  return [...numbers]
}

/**
 * `starterCanWrite` is whether the person who added the label has write access, or undefined for a
 * dispatched run, which GitHub only lets write access start.
 */
export function decideAgentStart({ issue, linkedPullRequests, otherActiveRuns, credentialConfigured, starterCanWrite }) {
  const retry = `Add the \`${AGENT_LABEL}\` label again to retry.`
  if (starterCanWrite === false) {
    return skipped(
      'no-write-access',
      `Agent Fix did not start: the \`${AGENT_LABEL}\` label was added by an account without write access to the repository, and only accounts with write access can start the agent.`,
    )
  }
  if (issue.pull_request) {
    return skipped('not-an-issue', `Agent Fix did not start: #${issue.number} is a pull request, and Agent Fix works from issues.`)
  }
  if (issue.state !== 'open') {
    return skipped('closed', `Agent Fix did not start: #${issue.number} is closed.`)
  }
  if (!credentialConfigured) {
    return skipped(
      'no-credential',
      'Agent Fix did not start: the repository has neither an `ANTHROPIC_API_KEY` nor a `CLAUDE_CODE_OAUTH_TOKEN` secret. ' +
        `Add one as described in docs/agent-fix.md. ${retry}`,
    )
  }
  if (labelNames(issue).includes(CLAIM_LABEL)) {
    return skipped(
      'claimed',
      `Agent Fix did not start: the issue is labeled \`${CLAIM_LABEL}\`, so someone is already on it. ` +
        `Remove that label first if the agent should take over. ${retry}`,
    )
  }
  if (linkedPullRequests.length > 0) {
    const list = linkedPullRequests.map((number) => `#${number}`).join(', ')
    return skipped('linked-pr', `Agent Fix did not start: open pull request ${list} already references this issue.`)
  }
  if (otherActiveRuns >= MAX_CONCURRENT_AGENT_RUNS) {
    return skipped(
      'queue-full',
      `Agent Fix did not start: ${otherActiveRuns} agent runs are already working, and at most ` +
        `${MAX_CONCURRENT_AGENT_RUNS} run at once. Add the \`${AGENT_LABEL}\` label again once one finishes.`,
    )
  }
  return { start: true }
}

async function removeLabelIfPresent(github, { owner, repo, issueNumber, name }) {
  try {
    await github.rest.issues.removeLabel({ owner, repo, issue_number: issueNumber, name })
  } catch (error) {
    if (error?.status !== 404) throw error
  }
}

// GitHub reports maintain as write and triage as read in this field.
const WRITE_PERMISSIONS = new Set(['admin', 'write'])

async function hasWriteAccess(github, { owner, repo, username }) {
  const { data } = await github.rest.repos.getCollaboratorPermissionLevel({ owner, repo, username })
  return WRITE_PERMISSIONS.has(data.permission)
}

/**
 * Claims the issue for this run when it may start, and otherwise explains on the issue why not.
 * `labeler` is the login that added the label, or undefined for a dispatched run. Sets the step
 * outputs `start` ("true"/"false") and `branch`.
 */
export async function claimIssueForAgent({ github, core, owner, repo, issueNumber, runId, credentialConfigured, labeler }) {
  // Triage access is enough to add a label, but claude-code-action only runs for write access.
  // Checking here explains the refusal on the issue instead of failing inside the action.
  const starterCanWrite = labeler ? await hasWriteAccess(github, { owner, repo, username: labeler }) : undefined
  const { data: issue } = await github.rest.issues.get({ owner, repo, issue_number: issueNumber })
  const timeline = await github.paginate(github.rest.issues.listEventsForTimeline, {
    owner,
    repo,
    issue_number: issueNumber,
    per_page: 100,
  })
  const activeRuns = await github.paginate(github.rest.actions.listWorkflowRuns, {
    owner,
    repo,
    workflow_id: AGENT_WORKFLOW,
    status: 'in_progress',
    per_page: 100,
  })

  const decision = decideAgentStart({
    issue,
    linkedPullRequests: openLinkedPullRequests(timeline),
    otherActiveRuns: activeRuns.filter((run) => run.id !== runId).length,
    credentialConfigured,
    starterCanWrite,
  })

  core.setOutput('start', String(decision.start))
  core.setOutput('branch', agentBranch(issueNumber))
  if (decision.start) {
    await github.rest.issues.addLabels({ owner, repo, issue_number: issueNumber, labels: [CLAIM_LABEL] })
    return decision
  }
  core.notice(decision.message)
  await github.rest.issues.createComment({ owner, repo, issue_number: issueNumber, body: decision.message })
  // Dropping the trigger label lets a maintainer start the agent again by adding it back.
  await removeLabelIfPresent(github, { owner, repo, issueNumber, name: AGENT_LABEL })
  return decision
}

/**
 * Keeps the claim when the run left an open pull request on its branch, and otherwise releases
 * the issue. A run that stopped on its own already explained why on the issue, so only a failed
 * or cancelled run gets a comment here.
 */
export async function finishAgentRun({ github, core, owner, repo, issueNumber, branch, agentOutcome, runUrl }) {
  const { data: pulls } = await github.rest.pulls.list({ owner, repo, state: 'open', head: `${owner}:${branch}` })
  if (pulls.length > 0) {
    core.info(`The agent opened #${pulls[0].number} for #${issueNumber}.`)
    return { outcome: 'pull-request', number: pulls[0].number }
  }

  await removeLabelIfPresent(github, { owner, repo, issueNumber, name: CLAIM_LABEL })
  await removeLabelIfPresent(github, { owner, repo, issueNumber, name: AGENT_LABEL })
  if (agentOutcome !== 'success') {
    await github.rest.issues.createComment({
      owner,
      repo,
      issue_number: issueNumber,
      body:
        `Agent Fix stopped before opening a pull request (${agentOutcome}). The run's log: ${runUrl}. ` +
        `Add the \`${AGENT_LABEL}\` label again to retry.`,
    })
  }
  return { outcome: 'no-pull-request' }
}
