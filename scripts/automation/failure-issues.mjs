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

const FAILED_JOB_CONCLUSIONS = new Set(['failure', 'timed_out'])

/** 'ignore', 'retry' (CI's first failed attempt), or 'report'. */
export function decideFailureAction(run, defaultBranch) {
  if (!Object.hasOwn(WATCHED_WORKFLOWS, run.name)) return 'ignore'
  const policy = WATCHED_WORKFLOWS[run.name]
  if (run.conclusion !== 'failure' || run.head_branch !== defaultBranch) return 'ignore'
  if (!policy.events.includes(run.event)) return 'ignore'
  return policy.retryFailedJobs && run.run_attempt === 1 ? 'retry' : 'report'
}

const failureIssueTitle = (workflowName) => `Failing on main: ${workflowName}`

const failureRunMarker = (run) => `<!-- failure-run:${run.id}:${run.run_attempt} -->`

function failureReport(run, failedJobs, retryNote) {
  const subject = (run.head_commit?.message ?? '').split('\n')[0].trim()
  const lines = [
    failureRunMarker(run),
    `[${run.name} run ${run.run_number}, attempt ${run.run_attempt}](${run.html_url}) failed on ` +
      `\`${run.head_sha.slice(0, 10)}\`${subject ? ` (${subject})` : ''}.`,
  ]
  if (retryNote) lines.push('', retryNote)
  lines.push('', 'Failed jobs:', '')
  if (failedJobs.length === 0) lines.push('- No job reported a failure of its own; open the run for details.')
  for (const job of failedJobs) {
    const steps = job.failedSteps.length > 0 ? ` (failed step: ${job.failedSteps.join(', ')})` : ''
    lines.push(`- [${job.name}](${job.url})${steps}`)
  }
  return lines.join('\n')
}

async function retryFailedJobs({ github, owner, repo, run, sleep, pollIntervalMs, retryTimeoutMs }) {
  await github.rest.actions.reRunWorkflowFailedJobs({ owner, repo, run_id: run.id })
  const polls = Math.ceil(retryTimeoutMs / pollIntervalMs)
  for (let poll = 0; poll < polls; poll += 1) {
    await sleep(pollIntervalMs)
    const { data: latest } = await github.rest.actions.getWorkflowRun({ owner, repo, run_id: run.id })
    if (latest.run_attempt > run.run_attempt && latest.status === 'completed') return latest
  }
  return undefined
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

const sleepFor = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Reports one finished workflow run. Returns `{ outcome }`, where outcome is 'ignored',
 * 'passed-on-retry', 'opened', 'commented' or 'already-reported', plus the issue number when
 * there is one.
 */
export async function reportWorkflowFailure({
  github,
  core,
  owner,
  repo,
  run,
  defaultBranch,
  sleep = sleepFor,
  pollIntervalMs = 60_000,
  retryTimeoutMs = 90 * 60_000,
}) {
  const action = decideFailureAction(run, defaultBranch)
  if (action === 'ignore') {
    core.info(`Not reporting ${run.name} run ${run.id} (${run.event} on ${run.head_branch}, ${run.conclusion}).`)
    return { outcome: 'ignored' }
  }

  let reported = run
  let retryNote
  if (action === 'retry') {
    const retried = await retryFailedJobs({ github, owner, repo, run, sleep, pollIntervalMs, retryTimeoutMs })
    if (retried?.conclusion === 'success') {
      core.notice(`${run.name} run ${run.id} passed when its failed jobs were retried, so no issue was filed.`)
      return { outcome: 'passed-on-retry' }
    }
    if (retried && retried.conclusion !== 'failure') {
      core.info(`${run.name} run ${run.id} ended ${retried.conclusion} on retry; not reporting it.`)
      return { outcome: 'ignored' }
    }
    reported = retried ?? run
    retryNote = retried
      ? 'Its failed jobs failed again when retried, so this is more than a one-off flake.'
      : `A retry of its failed jobs did not finish within ${Math.round(retryTimeoutMs / 60_000)} minutes; this reports the first attempt.`
  }

  const failedJobs = await listFailedJobs({ github, owner, repo, run: reported })
  const marker = failureRunMarker(reported)
  const body = failureReport(reported, failedJobs, retryNote)
  const title = failureIssueTitle(run.name)

  const openIssues = await github.paginate(github.rest.issues.listForRepo, {
    owner,
    repo,
    state: 'open',
    labels: FAILURE_LABEL,
    per_page: 100,
  })
  const existing = openIssues.find((issue) => issue.title === title && !issue.pull_request)
  if (existing) {
    if (await alreadyReported({ github, owner, repo, issue: existing, marker })) {
      return { outcome: 'already-reported', issue: existing.number }
    }
    // The open issue already has an agent or a person on it; a second agent would only race it.
    await github.rest.issues.createComment({ owner, repo, issue_number: existing.number, body })
    return { outcome: 'commented', issue: existing.number }
  }

  const { data: created } = await github.rest.issues.create({
    owner,
    repo,
    title,
    body,
    labels: ['bug', FAILURE_LABEL, AGENT_LABEL],
  })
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
