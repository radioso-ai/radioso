/**
 * Files a failed main-branch run of a watched workflow as one open issue per workflow, and hands
 * each issue it opens to the Agent Fix workflow.
 *
 * The Failure Issues workflow calls this through actions/github-script, which passes in its
 * Octokit client and core toolkit. docs/agent-fix.md describes the loop it belongs to.
 */
import { AGENT_LABEL, AGENT_WORKFLOW } from './agent-fix.mjs'

const FAILURE_LABEL = 'ci-failure'

// CI on main gets one retry of its failed jobs before anyone hears about it: the suite has known
// flakes, and a job that passes on retry is not worth an agent run. The eval suites already sample
// every case several times against a committed baseline, and a rerun spends model tokens, so their
// failures are filed at once. The Failure Issues trigger lists the same workflow names.
export const WATCHED_WORKFLOWS = Object.freeze({
  CI: { events: ['push'], retryFailedJobs: true },
  'Conversation Quality Evals': { events: ['schedule'], retryFailedJobs: false },
  'Email Behaviour Evals': { events: ['schedule'], retryFailedJobs: false },
})

// A nightly eval workflow ends a run whose model provider is out of credit with a step named with
// this prefix (the eval runners exit 75 and the workflow turns that into the step). Such a failure
// says nothing about the code, so it is filed for the people who can add credit and no agent is started.
export const INFRASTRUCTURE_STEP_PREFIX = 'Infrastructure failure:'

const FAILED_JOB_CONCLUSIONS = new Set(['failure', 'timed_out'])

/**
 * 'ignore', 'retry' (CI's first failed attempt), or 'report'. A run reported by hand is filed as it
 * stands: it is usually old, and a retry would rerun a commit main has long moved past.
 */
export function decideFailureAction(run, defaultBranch, { manual = false } = {}) {
  if (!Object.hasOwn(WATCHED_WORKFLOWS, run.name)) return 'ignore'
  const policy = WATCHED_WORKFLOWS[run.name]
  if (run.conclusion !== 'failure' || run.head_branch !== defaultBranch) return 'ignore'
  if (!policy.events.includes(run.event)) return 'ignore'
  return policy.retryFailedJobs && run.run_attempt === 1 && !manual ? 'retry' : 'report'
}

const failureIssueTitle = (workflowName, infrastructure) =>
  infrastructure ? `Infrastructure failure on main: ${workflowName}` : `Failing on main: ${workflowName}`

const failureRunMarker = (run) => `<!-- failure-run:${run.id}:${run.run_attempt} -->`

/** Whether every failed step of the run is an infrastructure step; a run with other failures is still the code's. */
export function isInfrastructureFailure(failedJobs) {
  const steps = failedJobs.flatMap((job) => job.failedSteps)
  return steps.length > 0 && failedJobs.every((job) => job.failedSteps.length > 0) && steps.every((step) => step.startsWith(INFRASTRUCTURE_STEP_PREFIX))
}

function failureReport(run, failedJobs, retryNote) {
  const subject = (run.head_commit?.message ?? '').split('\n')[0].trim()
  const lines = [
    failureRunMarker(run),
    `[${run.name} run ${run.run_number}, attempt ${run.run_attempt}](${run.html_url}) failed on ` +
      `\`${run.head_sha.slice(0, 10)}\`${subject ? ` (${subject})` : ''}.`,
  ]
  if (retryNote) lines.push('', retryNote)
  if (isInfrastructureFailure(failedJobs)) {
    lines.push('', 'The run ended on an infrastructure failure, not a product regression: the model provider reported its quota exhausted. Add credit and rerun the workflow. No agent run was started.')
  }
  lines.push('', 'Failed jobs:', '')
  if (failedJobs.length === 0) lines.push('- No job reported a failure of its own; open the run for details.')
  for (const job of failedJobs) {
    const steps = job.failedSteps.length > 0 ? ` (failed step: ${job.failedSteps.join(', ')})` : ''
    lines.push(`- [${job.name}](${job.url})${steps}`)
  }
  return lines.join('\n')
}

/** The retried run once it finishes, `{ refused }` when GitHub will not retry it, or undefined on timeout. */
async function retryFailedJobs({ github, owner, repo, run, sleep, pollIntervalMs, retryTimeoutMs }) {
  try {
    await github.rest.actions.reRunWorkflowFailedJobs({ owner, repo, run_id: run.id })
  } catch (error) {
    if (typeof error?.status !== 'number' || error.status >= 500) throw error
    return { refused: error.status }
  }
  const polls = Math.ceil(retryTimeoutMs / pollIntervalMs)
  for (let poll = 0; poll < polls; poll += 1) {
    await sleep(pollIntervalMs)
    const { data: latest } = await github.rest.actions.getWorkflowRun({ owner, repo, run_id: run.id })
    if (latest.run_attempt > run.run_attempt && latest.status === 'completed') return latest
  }
  return undefined
}

/** Whether a later run of the same workflow on the default branch has already passed. */
async function supersededByGreenRun({ github, owner, repo, run, defaultBranch }) {
  const { data } = await github.rest.actions.listWorkflowRuns({
    owner,
    repo,
    workflow_id: run.workflow_id,
    branch: defaultBranch,
    event: run.event,
    status: 'success',
    per_page: 1,
  })
  const latestSuccess = data.workflow_runs[0]
  return Boolean(latestSuccess && latestSuccess.run_number > run.run_number)
}

async function listFailedJobs({ github, owner, repo, run }) {
  const jobs = await github.paginate(github.rest.actions.listJobsForWorkflowRunAttempt, {
    owner,
    repo,
    run_id: run.id,
    attempt_number: run.run_attempt,
    per_page: 100,
  })
  return jobs
    .filter((job) => FAILED_JOB_CONCLUSIONS.has(job.conclusion))
    .map((job) => ({
      name: job.name,
      url: job.html_url,
      failedSteps: (job.steps ?? []).filter((step) => FAILED_JOB_CONCLUSIONS.has(step.conclusion)).map((step) => step.name),
    }))
}

async function alreadyReported({ github, owner, repo, issue, marker }) {
  if (issue.body?.includes(marker)) return true
  const comments = await github.paginate(github.rest.issues.listComments, {
    owner,
    repo,
    issue_number: issue.number,
    per_page: 100,
  })
  return comments.some((comment) => comment.body?.includes(marker))
}

async function oldestOpenFailureIssue({ github, owner, repo, title }) {
  const openIssues = await github.paginate(github.rest.issues.listForRepo, {
    owner,
    repo,
    state: 'open',
    labels: FAILURE_LABEL,
    per_page: 100,
  })
  return openIssues
    .filter((issue) => issue.title === title && !issue.pull_request)
    .sort((a, b) => a.number - b.number)[0]
}

// The open issue already has an agent or a person on it; a second agent would only race it.
async function addToOpenIssue({ github, owner, repo, issue, marker, body }) {
  if (await alreadyReported({ github, owner, repo, issue, marker })) {
    return { outcome: 'already-reported', issue: issue.number }
  }
  await github.rest.issues.createComment({ owner, repo, issue_number: issue.number, body })
  return { outcome: 'commented', issue: issue.number }
}

const sleepFor = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Reports one finished workflow run. Returns `{ outcome }`, where outcome is 'ignored',
 * 'passed-on-retry', 'superseded', 'opened', 'commented' or 'already-reported', plus the issue
 * number when there is one. `manual` marks a run a maintainer asked to report by hand.
 */
export async function reportWorkflowFailure({
  github,
  core,
  owner,
  repo,
  run,
  defaultBranch,
  manual = false,
  sleep = sleepFor,
  pollIntervalMs = 60_000,
  retryTimeoutMs = 90 * 60_000,
}) {
  const action = decideFailureAction(run, defaultBranch, { manual })
  if (action === 'ignore') {
    core.info(`Not reporting ${run.name} run ${run.id} (${run.event} on ${run.head_branch}, ${run.conclusion}).`)
    return { outcome: 'ignored' }
  }

  let reported = run
  let retryNote
  if (action === 'retry') {
    const retried = await retryFailedJobs({ github, owner, repo, run, sleep, pollIntervalMs, retryTimeoutMs })
    if (retried?.refused) {
      retryNote = `Its failed jobs could not be retried (GitHub answered ${retried.refused}); this reports the first attempt.`
    } else if (!retried) {
      retryNote = `A retry of its failed jobs did not finish within ${Math.round(retryTimeoutMs / 60_000)} minutes; this reports the first attempt.`
    } else if (retried.conclusion === 'success') {
      core.notice(`${run.name} run ${run.id} passed when its failed jobs were retried, so no issue was filed.`)
      return { outcome: 'passed-on-retry' }
    } else if (retried.conclusion !== 'failure') {
      core.info(`${run.name} run ${run.id} ended ${retried.conclusion} on retry; not reporting it.`)
      return { outcome: 'ignored' }
    } else {
      reported = retried
      retryNote = 'Its failed jobs failed again when retried, so this is more than a one-off flake.'
    }
  }

  // A retry can take most of an hour, and a fix can merge meanwhile. A maintainer who reports a
  // run by hand has already decided it is worth an issue.
  if (!manual && (await supersededByGreenRun({ github, owner, repo, run, defaultBranch }))) {
    core.notice(`A later ${run.name} run on ${defaultBranch} has passed, so run ${run.id} was not filed.`)
    return { outcome: 'superseded' }
  }

  const failedJobs = await listFailedJobs({ github, owner, repo, run: reported })
  const marker = failureRunMarker(reported)
  const body = failureReport(reported, failedJobs, retryNote)
  const infrastructure = isInfrastructureFailure(failedJobs)
  const title = failureIssueTitle(run.name, infrastructure)

  const existing = await oldestOpenFailureIssue({ github, owner, repo, title })
  if (existing) return addToOpenIssue({ github, owner, repo, issue: existing, marker, body })

  const { data: created } = await github.rest.issues.create({
    owner,
    repo,
    title,
    body,
    labels: infrastructure ? ['bug', FAILURE_LABEL] : ['bug', FAILURE_LABEL, AGENT_LABEL],
  })

  // Reporters for different runs work in parallel, so two can each find no issue and open one.
  // The oldest open issue wins; a later one closes itself and hands its report over.
  const oldest = await oldestOpenFailureIssue({ github, owner, repo, title })
  if (oldest && oldest.number !== created.number) {
    await github.rest.issues.update({
      owner,
      repo,
      issue_number: created.number,
      state: 'closed',
      state_reason: 'duplicate',
    })
    await github.rest.issues.createComment({ owner, repo, issue_number: created.number, body: `Duplicate of #${oldest.number}.` })
    return addToOpenIssue({ github, owner, repo, issue: oldest, marker, body })
  }

  if (infrastructure) return { outcome: 'opened', issue: created.number }

  // A label added with the workflow's own token starts no workflow, so the agent is dispatched.
  await github.rest.actions.createWorkflowDispatch({
    owner,
    repo,
    workflow_id: AGENT_WORKFLOW,
    ref: defaultBranch,
    inputs: { issue_number: String(created.number) },
  })
  return { outcome: 'opened', issue: created.number }
}
