import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_CONCURRENT_AGENT_RUNS,
  claimIssueForAgent,
  decideAgentStart,
  finishAgentRun,
  openLinkedPullRequests,
} from '../../scripts/automation/agent-fix.mjs'

const openIssue = (overrides = {}) => ({
  number: 7,
  state: 'open',
  labels: [{ name: 'bug' }, { name: 'agent:fix' }],
  ...overrides,
})

const crossReference = (number, { state = 'open', pullRequest = true } = {}) => ({
  event: 'cross-referenced',
  source: { issue: { number, state, ...(pullRequest ? { pull_request: {} } : {}) } },
})

const fakeGitHub = ({
  issue = openIssue(),
  timeline = [],
  activeRuns = [],
  pulls = [],
  permissions = { 'maintainer-example': 'admin', 'triager-example': 'read' },
} = {}) => {
  const calls = []
  const method = (name, answer) => async (params) => {
    calls.push({ name, params })
    if (answer instanceof Error) throw answer
    return { data: answer }
  }
  const missingLabel = Object.assign(new Error('Label does not exist'), { status: 404 })
  return {
    calls,
    paginate: async (list, params) => (await list(params)).data,
    rest: {
      issues: {
        get: method('get', issue),
        listEventsForTimeline: method('listEventsForTimeline', timeline),
        addLabels: method('addLabels', {}),
        removeLabel: async (params) => {
          calls.push({ name: 'removeLabel', params })
          const present = issue.labels.some((label) => label.name === params.name)
          if (!present) throw missingLabel
          return { data: {} }
        },
        createComment: method('createComment', {}),
      },
      actions: { listWorkflowRuns: method('listWorkflowRuns', activeRuns) },
      repos: {
        getCollaboratorPermissionLevel: async (params) => {
          calls.push({ name: 'getCollaboratorPermissionLevel', params })
          return { data: { permission: permissions[params.username] ?? 'none' } }
        },
      },
      pulls: { list: method('list', pulls) },
    },
  }
}

const recordingCore = () => {
  const outputs = {}
  return { outputs, setOutput: (key, value) => (outputs[key] = value), info() {}, notice() {} }
}

const callsTo = (github, name) => github.calls.filter((call) => call.name === name)

const claim = (github, core, overrides = {}) =>
  claimIssueForAgent({
    github,
    core,
    owner: 'example',
    repo: 'repo',
    issueNumber: 7,
    runId: 900,
    credentialConfigured: true,
    ...overrides,
  })

test('the agent starts only on an open, unclaimed issue with no open pull request, inside the run cap', () => {
  const ready = { issue: openIssue(), linkedPullRequests: [], otherActiveRuns: 0, credentialConfigured: true }
  const cases = [
    [ready, true, undefined],
    [{ ...ready, issue: openIssue({ pull_request: {} }) }, false, 'not-an-issue'],
    [{ ...ready, issue: openIssue({ state: 'closed' }) }, false, 'closed'],
    [{ ...ready, credentialConfigured: false }, false, 'no-credential'],
    [{ ...ready, issue: openIssue({ labels: [{ name: 'in progress' }] }) }, false, 'claimed'],
    [{ ...ready, linkedPullRequests: [12] }, false, 'linked-pr'],
    [{ ...ready, otherActiveRuns: MAX_CONCURRENT_AGENT_RUNS }, false, 'queue-full'],
    [{ ...ready, otherActiveRuns: MAX_CONCURRENT_AGENT_RUNS - 1 }, true, undefined],
    [{ ...ready, starterCanWrite: false }, false, 'no-write-access'],
    [{ ...ready, starterCanWrite: true }, true, undefined],
  ]
  for (const [input, start, reason] of cases) {
    const decision = decideAgentStart(input)
    assert.equal(decision.start, start, `expected start=${start} for ${reason ?? 'ready'}`)
    assert.equal(decision.reason, reason)
  }
})

test('only open pull requests that reference the issue count as work in flight', () => {
  const timeline = [
    crossReference(12),
    crossReference(12),
    crossReference(13, { state: 'closed' }),
    crossReference(14, { pullRequest: false }),
    { event: 'labeled', label: { name: 'bug' } },
  ]
  assert.deepEqual(openLinkedPullRequests(timeline), [12])
})

test('a startable issue is claimed and the agent gets its branch', async () => {
  const github = fakeGitHub({ activeRuns: [{ id: 900 }, { id: 901 }] })
  const core = recordingCore()

  const decision = await claim(github, core)

  assert.equal(decision.start, true)
  assert.deepEqual(core.outputs, { start: 'true', branch: 'agent/issue-7' })
  assert.deepEqual(callsTo(github, 'addLabels')[0].params.labels, ['in progress'])
  assert.equal(callsTo(github, 'createComment').length, 0)
})

test('a full queue says so on the issue and drops the label so adding it again retries', async () => {
  const github = fakeGitHub({ activeRuns: [{ id: 900 }, { id: 1 }, { id: 2 }, { id: 3 }] })
  const core = recordingCore()

  const decision = await claim(github, core)

  assert.equal(decision.reason, 'queue-full')
  assert.equal(core.outputs.start, 'false')
  assert.match(callsTo(github, 'createComment')[0].params.body, /3 agent runs are already working/)
  assert.equal(callsTo(github, 'removeLabel')[0].params.name, 'agent:fix')
  assert.equal(callsTo(github, 'addLabels').length, 0)
})

test('a missing credential names the secrets to add', async () => {
  const github = fakeGitHub()
  const core = recordingCore()

  await claim(github, core, { credentialConfigured: false })

  const body = callsTo(github, 'createComment')[0].params.body
  assert.match(body, /ANTHROPIC_API_KEY/)
  assert.match(body, /CLAUDE_CODE_OAUTH_TOKEN/)
})

test('an issue already referenced by an open pull request is left to that pull request', async () => {
  const github = fakeGitHub({ timeline: [crossReference(12)] })
  const core = recordingCore()

  const decision = await claim(github, core)

  assert.equal(decision.reason, 'linked-pr')
  assert.match(callsTo(github, 'createComment')[0].params.body, /#12/)
})

test('a dispatched run on an issue without the label still skips cleanly', async () => {
  const github = fakeGitHub({ issue: openIssue({ state: 'closed', labels: [] }) })
  const core = recordingCore()

  const decision = await claim(github, core)

  assert.equal(decision.reason, 'closed')
  assert.equal(core.outputs.start, 'false')
})

test('a label from someone without write access is refused before the issue is claimed', async () => {
  const github = fakeGitHub()
  const core = recordingCore()

  const decision = await claim(github, core, { labeler: 'triager-example' })

  assert.equal(decision.reason, 'no-write-access')
  assert.equal(core.outputs.start, 'false')
  assert.equal(callsTo(github, 'addLabels').length, 0)
  assert.match(callsTo(github, 'createComment')[0].params.body, /write access/)
})

test('a label from a maintainer starts the agent', async () => {
  const github = fakeGitHub()
  const core = recordingCore()

  const decision = await claim(github, core, { labeler: 'maintainer-example' })

  assert.equal(decision.start, true)
  assert.equal(callsTo(github, 'getCollaboratorPermissionLevel')[0].params.username, 'maintainer-example')
})

test('a run that opened a pull request keeps the issue claimed', async () => {
  const github = fakeGitHub({ pulls: [{ number: 31 }] })

  const result = await finishAgentRun({
    github,
    core: recordingCore(),
    owner: 'example',
    repo: 'repo',
    issueNumber: 7,
    branch: 'agent/issue-7',
    agentOutcome: 'success',
    runUrl: 'https://github.com/example/repo/actions/runs/900',
  })

  assert.deepEqual(result, { outcome: 'pull-request', number: 31 })
  assert.equal(callsTo(github, 'list')[0].params.head, 'example:agent/issue-7')
  assert.equal(callsTo(github, 'removeLabel').length, 0)
})

test('a run that failed without a pull request releases the issue and links its log', async () => {
  const github = fakeGitHub({ issue: openIssue({ labels: [{ name: 'agent:fix' }, { name: 'in progress' }] }) })

  const result = await finishAgentRun({
    github,
    core: recordingCore(),
    owner: 'example',
    repo: 'repo',
    issueNumber: 7,
    branch: 'agent/issue-7',
    agentOutcome: 'failure',
    runUrl: 'https://github.com/example/repo/actions/runs/900',
  })

  assert.deepEqual(result, { outcome: 'no-pull-request' })
  assert.deepEqual(
    callsTo(github, 'removeLabel').map((call) => call.params.name),
    ['in progress', 'agent:fix'],
  )
  assert.match(callsTo(github, 'createComment')[0].params.body, /actions\/runs\/900/)
})

test('a run that chose to stop leaves its own explanation as the only comment', async () => {
  const github = fakeGitHub({ issue: openIssue({ labels: [{ name: 'in progress' }] }) })

  await finishAgentRun({
    github,
    core: recordingCore(),
    owner: 'example',
    repo: 'repo',
    issueNumber: 7,
    branch: 'agent/issue-7',
    agentOutcome: 'success',
    runUrl: 'https://github.com/example/repo/actions/runs/900',
  })

  assert.equal(callsTo(github, 'createComment').length, 0)
  assert.deepEqual(
    callsTo(github, 'removeLabel').map((call) => call.params.name),
    ['in progress', 'agent:fix'],
  )
})
