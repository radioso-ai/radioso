import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'
import {
  INFRASTRUCTURE_STEP_PREFIX,
  WATCHED_WORKFLOWS,
  decideFailureAction,
  reportWorkflowFailure,
} from '../../scripts/automation/failure-issues.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
const WORKFLOWS_DIR = join(ROOT, '.github/workflows')

const failedRun = (overrides = {}) => ({
  id: 101,
  name: 'CI',
  event: 'push',
  head_branch: 'main',
  status: 'completed',
  conclusion: 'failure',
  run_attempt: 1,
  run_number: 77,
  html_url: 'https://github.com/example/repo/actions/runs/101',
  head_sha: 'abcdef1234567890',
  head_commit: { message: 'fix(chat): keep the cause of a failed turn\n\nLonger body text.' },
  ...overrides,
})

const evalRun = (overrides = {}) =>
  failedRun({ id: 202, name: 'Conversation Quality Evals', event: 'schedule', ...overrides })

const failedJob = {
  name: 'Backend Unit Tests',
  html_url: 'https://github.com/example/repo/actions/runs/101/job/9',
  conclusion: 'failure',
  steps: [
    { name: 'Checkout', conclusion: 'success' },
    { name: 'Run unit tests', conclusion: 'failure' },
  ],
}

// Stands in for the Octokit client actions/github-script passes in. Each method records its
// call and answers with `data`; paginate unwraps it the way Octokit unwraps list endpoints.
const fakeGitHub = ({
  openIssues = [],
  comments = {},
  jobs = [],
  runAfterRetry,
  latestSuccess,
  retryRefused = false,
  createdConcurrently = [],
} = {}) => {
  const calls = []
  let nextIssueNumber = 500
  const created = []
  const method = (name, answer) => async (params) => {
    calls.push({ name, params })
    if (answer instanceof Error) throw answer
    return { data: typeof answer === 'function' ? answer(params) : answer }
  }
  const refused = Object.assign(new Error('Unable to re-run this workflow run'), { status: 403 })
  return {
    calls,
    paginate: async (list, params) => (await list(params)).data,
    rest: {
      actions: {
        reRunWorkflowFailedJobs: method('reRunWorkflowFailedJobs', retryRefused ? refused : {}),
        getWorkflowRun: method('getWorkflowRun', () => runAfterRetry),
        listWorkflowRuns: method('listWorkflowRuns', () => ({
          workflow_runs: latestSuccess ? [latestSuccess] : [],
        })),
        listJobsForWorkflowRunAttempt: method('listJobsForWorkflowRunAttempt', jobs),
        createWorkflowDispatch: method('createWorkflowDispatch', {}),
      },
      issues: {
        // Another reporter's issue appears only once this one has opened its own: the race.
        listForRepo: method('listForRepo', () => [
          ...openIssues,
          ...created,
          ...(created.length > 0 ? createdConcurrently : []),
        ]),
        listComments: method('listComments', (params) => comments[params.issue_number] ?? []),
        create: method('create', (params) => {
          const issue = { number: nextIssueNumber++, title: params.title, body: params.body }
          created.push(issue)
          return issue
        }),
        createComment: method('createComment', {}),
        update: method('update', {}),
      },
    },
  }
}

const silentCore = { info() {}, notice() {}, warning() {} }

const report = (github, run, { manual = false } = {}) =>
  reportWorkflowFailure({
    github,
    core: silentCore,
    owner: 'example',
    repo: 'repo',
    run,
    defaultBranch: 'main',
    manual,
    sleep: async () => {},
  })

const callsTo = (github, name) => github.calls.filter((call) => call.name === name)

test('reports only failed main-branch runs of a watched workflow, from its own trigger', () => {
  const cases = [
    [failedRun(), 'retry'],
    [failedRun({ run_attempt: 2 }), 'report'],
    [failedRun({ event: 'pull_request' }), 'ignore'],
    [failedRun({ head_branch: 'feature/x' }), 'ignore'],
    [failedRun({ conclusion: 'success' }), 'ignore'],
    [failedRun({ conclusion: 'cancelled' }), 'ignore'],
    [evalRun(), 'report'],
    [evalRun({ event: 'workflow_dispatch' }), 'ignore'],
    [failedRun({ name: 'Deploy Staging' }), 'ignore'],
    [failedRun({ name: 'constructor' }), 'ignore'],
  ]
  for (const [run, expected] of cases) {
    assert.equal(
      decideFailureAction(run, 'main'),
      expected,
      `${run.name} ${run.event} on ${run.head_branch}, ${run.conclusion}, attempt ${run.run_attempt}`,
    )
  }
})

test('a run reported by hand is filed as it stands, without rerunning an old commit', () => {
  assert.equal(decideFailureAction(failedRun(), 'main', { manual: true }), 'report')
  assert.equal(decideFailureAction(failedRun({ event: 'pull_request' }), 'main', { manual: true }), 'ignore')
})

test('a CI failure that passes when its failed jobs are retried files nothing', async () => {
  const github = fakeGitHub({
    runAfterRetry: failedRun({ run_attempt: 2, conclusion: 'success' }),
  })

  const result = await report(github, failedRun())

  assert.equal(result.outcome, 'passed-on-retry')
  assert.equal(callsTo(github, 'reRunWorkflowFailedJobs').length, 1)
  assert.equal(callsTo(github, 'create').length, 0)
  assert.equal(callsTo(github, 'createWorkflowDispatch').length, 0)
})

test('a CI failure that fails again on retry opens one issue and hands it to the agent', async () => {
  const github = fakeGitHub({
    runAfterRetry: failedRun({ run_attempt: 2 }),
    jobs: [failedJob, { ...failedJob, name: 'Lint', conclusion: 'success' }],
  })

  const result = await report(github, failedRun())

  assert.deepEqual(result, { outcome: 'opened', issue: 500 })
  const [created] = callsTo(github, 'create')
  assert.equal(created.params.title, 'Failing on main: CI')
  assert.deepEqual(created.params.labels, ['bug', 'ci-failure', 'agent:fix'])
  assert.match(created.params.body, /<!-- failure-run:101:2 -->/)
  assert.match(created.params.body, /\[Backend Unit Tests\]\(.+\/job\/9\) \(failed step: Run unit tests\)/)
  assert.match(created.params.body, /fix\(chat\): keep the cause of a failed turn/)
  assert.doesNotMatch(created.params.body, /Longer body text|Lint/)
  assert.match(created.params.body, /failed again when retried/)
  assert.equal(callsTo(github, 'listJobsForWorkflowRunAttempt')[0].params.attempt_number, 2)

  const [dispatch] = callsTo(github, 'createWorkflowDispatch')
  assert.deepEqual(dispatch.params, {
    owner: 'example',
    repo: 'repo',
    workflow_id: 'agent-fix.yml',
    ref: 'main',
    inputs: { issue_number: '500' },
  })
})

const infrastructureJob = (suiteConclusion) => ({
  ...failedJob,
  name: 'evals',
  steps: [
    { name: 'Run conversation-quality suite', conclusion: suiteConclusion },
    { name: `${INFRASTRUCTURE_STEP_PREFIX} model provider quota exhausted`, conclusion: 'failure' },
  ],
})

test('a nightly eval run that ended on a provider-quota infrastructure step is filed without starting the agent', async () => {
  const github = fakeGitHub({ jobs: [infrastructureJob('success')] })

  const result = await report(github, evalRun())

  assert.deepEqual(result, { outcome: 'opened', issue: 500 })
  const [created] = callsTo(github, 'create')
  assert.equal(created.params.title, 'Infrastructure failure on main: Conversation Quality Evals')
  assert.deepEqual(created.params.labels, ['bug', 'ci-failure'])
  assert.match(created.params.body, /infrastructure failure, not a product regression/)
  assert.equal(callsTo(github, 'createWorkflowDispatch').length, 0)
})

test('a code failure the night after an infrastructure failure opens its own issue and starts the agent', async () => {
  const github = fakeGitHub({
    openIssues: [{ number: 40, title: 'Infrastructure failure on main: Conversation Quality Evals', body: '' }],
    jobs: [{ ...failedJob, name: 'evals' }],
  })

  const result = await report(github, evalRun())

  assert.deepEqual(result, { outcome: 'opened', issue: 500 })
  assert.equal(callsTo(github, 'create')[0].params.title, 'Failing on main: Conversation Quality Evals')
  assert.equal(callsTo(github, 'createWorkflowDispatch').length, 1)
})

test('a later infrastructure failure comments on the open infrastructure issue', async () => {
  const github = fakeGitHub({
    openIssues: [{ number: 40, title: 'Infrastructure failure on main: Conversation Quality Evals', body: '' }],
    jobs: [infrastructureJob('success')],
  })

  const result = await report(github, evalRun())

  assert.deepEqual(result, { outcome: 'commented', issue: 40 })
  assert.equal(callsTo(github, 'create').length, 0)
})

test('an infrastructure step next to a real failed step is still handed to the agent', async () => {
  const github = fakeGitHub({ jobs: [infrastructureJob('failure')] })

  await report(github, evalRun())

  assert.deepEqual(callsTo(github, 'create')[0].params.labels, ['bug', 'ci-failure', 'agent:fix'])
  assert.equal(callsTo(github, 'createWorkflowDispatch').length, 1)
})

test('a nightly eval failure is filed at once, without spending a retry', async () => {
  const github = fakeGitHub({ jobs: [{ ...failedJob, name: 'evals' }] })

  const result = await report(github, evalRun())

  assert.equal(result.outcome, 'opened')
  assert.equal(callsTo(github, 'reRunWorkflowFailedJobs').length, 0)
  assert.equal(callsTo(github, 'create')[0].params.title, 'Failing on main: Conversation Quality Evals')
})

test('a later failure of the same workflow comments on its open issue and starts no second agent', async () => {
  const github = fakeGitHub({
    openIssues: [
      { number: 41, title: 'Failing on main: CI', body: '' },
      { number: 42, title: 'Failing on main: Conversation Quality Evals', body: '' },
    ],
    jobs: [failedJob],
  })

  const result = await report(github, evalRun({ id: 303 }))

  assert.deepEqual(result, { outcome: 'commented', issue: 42 })
  const [comment] = callsTo(github, 'createComment')
  assert.equal(comment.params.issue_number, 42)
  assert.match(comment.params.body, /<!-- failure-run:303:1 -->/)
  assert.equal(callsTo(github, 'create').length, 0)
  assert.equal(callsTo(github, 'createWorkflowDispatch').length, 0)
})

test('a run attempt already on the issue is not reported twice', async () => {
  const github = fakeGitHub({
    openIssues: [{ number: 42, title: 'Failing on main: CI', body: '<!-- failure-run:101:1 -->' }],
    comments: { 42: [{ body: '<!-- failure-run:101:2 -->\nfailed again' }] },
    jobs: [failedJob],
  })

  assert.deepEqual(await report(github, failedRun({ run_attempt: 2 })), {
    outcome: 'already-reported',
    issue: 42,
  })
  assert.equal(callsTo(github, 'createComment').length, 0)
})

test('a pull request with the failure title does not absorb the report', async () => {
  const github = fakeGitHub({
    openIssues: [{ number: 43, title: 'Failing on main: CI', body: '', pull_request: {} }],
    jobs: [failedJob],
  })

  const result = await report(github, failedRun({ run_attempt: 2 }))

  assert.deepEqual(result, { outcome: 'opened', issue: 500 })
})

test('a retry that never finishes reports the failure it already has', async () => {
  const github = fakeGitHub({
    runAfterRetry: failedRun({ run_attempt: 2, status: 'in_progress', conclusion: null }),
    jobs: [failedJob],
  })

  const result = await report(github, failedRun())

  assert.equal(result.outcome, 'opened')
  assert.match(callsTo(github, 'create')[0].params.body, /<!-- failure-run:101:1 -->/)
  assert.match(callsTo(github, 'create')[0].params.body, /retry of its failed jobs did not finish within 90 minutes/)
})

test('a failure that main has already moved past files nothing', async () => {
  const github = fakeGitHub({
    runAfterRetry: failedRun({ run_attempt: 2 }),
    latestSuccess: failedRun({ id: 150, run_number: 78, conclusion: 'success' }),
    jobs: [failedJob],
  })

  const result = await report(github, failedRun())

  assert.equal(result.outcome, 'superseded')
  assert.equal(callsTo(github, 'create').length, 0)
  assert.equal(callsTo(github, 'createWorkflowDispatch').length, 0)
})

test('a run reported by hand is filed even after main has gone green', async () => {
  const github = fakeGitHub({
    latestSuccess: failedRun({ id: 150, run_number: 78, conclusion: 'success' }),
    jobs: [failedJob],
  })

  const result = await report(github, failedRun(), { manual: true })

  assert.equal(result.outcome, 'opened')
  assert.equal(callsTo(github, 'reRunWorkflowFailedJobs').length, 0)
})

test('an older green run does not hide a new failure', async () => {
  const github = fakeGitHub({
    latestSuccess: failedRun({ id: 90, run_number: 76, conclusion: 'success' }),
    jobs: [failedJob],
  })

  assert.equal((await report(github, failedRun({ run_attempt: 2 }))).outcome, 'opened')
})

test('a retry GitHub refuses still files the failure it has', async () => {
  const github = fakeGitHub({ retryRefused: true, jobs: [failedJob] })

  const result = await report(github, failedRun())

  assert.equal(result.outcome, 'opened')
  const body = callsTo(github, 'create')[0].params.body
  assert.match(body, /<!-- failure-run:101:1 -->/)
  assert.match(body, /could not be retried/)
})

test('when two reporters open the same issue at once, the later one folds into the earlier', async () => {
  const github = fakeGitHub({
    createdConcurrently: [{ number: 499, title: 'Failing on main: CI', body: '<!-- failure-run:88:2 -->' }],
    jobs: [failedJob],
  })

  const result = await report(github, failedRun({ run_attempt: 2 }))

  assert.deepEqual(result, { outcome: 'commented', issue: 499 })
  const [closed] = callsTo(github, 'update')
  assert.equal(closed.params.issue_number, 500)
  assert.equal(closed.params.state, 'closed')
  assert.equal(closed.params.state_reason, 'duplicate')
  assert.ok(callsTo(github, 'createComment').some((call) => call.params.issue_number === 499))
  assert.equal(callsTo(github, 'createWorkflowDispatch').length, 0)
})

test('every watched workflow names a real workflow and the Failure Issues trigger', () => {
  const workflowNames = readdirSync(WORKFLOWS_DIR)
    .filter((file) => file.endsWith('.yml'))
    .map((file) => readFileSync(join(WORKFLOWS_DIR, file), 'utf8').match(/^name:\s*(.+)$/m)?.[1].trim())
  const trigger = readFileSync(join(WORKFLOWS_DIR, 'failure-issues.yml'), 'utf8')
  const triggerNames = trigger
    .match(/^ {4}workflows:\n((?: {6}- .+\n)+)/m)?.[1]
    .split('\n')
    .filter(Boolean)
    .map((line) => line.replace(/^ {6}- /, '').trim())

  assert.deepEqual(triggerNames, Object.keys(WATCHED_WORKFLOWS))
  for (const name of Object.keys(WATCHED_WORKFLOWS)) {
    assert.ok(workflowNames.includes(name), `no workflow file is named "${name}"`)
  }
})
