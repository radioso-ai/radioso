# Agent Runtime

A shared, in-repo substrate for tool-calling LLM agents. Hosts the loop, the
typed tool contract, budget enforcement, and trace events. Knows nothing about
any product concept (retrieval, agent wizard, persona, documents).

Start here when adding a new agent surface, changing the tool-calling loop,
adjusting termination semantics, or adding new trace event kinds.

For the spec that defines this substrate and its first consumer, see
[`specs/065-agent-runtime-and-agentic-retrieval/spec.md`](../../../../specs/065-agent-runtime-and-agentic-retrieval/spec.md).

## Boundaries

The runtime knows about:

- A typed tool catalog (`AgentTool<TInput, TOutput>` with Zod schemas) supplied
  per call.
- An LLM tool-calling gateway port (`ModelToolCallingGateway`).
- Per-call budgets (`maxSteps`, `maxToolResultTokens`, `maxWallTimeMs`) with
  defaults and non-overridable hard ceilings.
- Trace events emitted to an optional sink and/or consumed as a stream.
- Termination reasons.

The runtime MUST NOT know about retrieval, chunks, documents, conversations,
persona, response identity, language policy, or any other product concept.
Concrete tools live in the domain module that owns them and are registered
into a per-call catalog.

## Public Surfaces

- `index.ts`: public exports. Domain modules MUST import only from here.
- `types.ts`: contracts (`AgentRuntime`, `AgentTool`, `AgentBudgets`,
  `AgentTraceEvent`, `ModelToolCallingGateway`, etc.).
- `defaultAgentRuntime.ts`: the default tool-calling loop implementation.
- `resultTokens.ts`: the currency `maxToolResultTokens` is kept in.
  `estimateAgentResultTokens` is what the runtime charges a tool result that
  does not declare `estimatedResultTokens`; `agentResultCharBudget` is the
  inverse, for a caller sizing a payload it is about to be charged for.

The default implementation is wired by `backend/src/app/composition/`. Domain
modules MUST depend on the port (`AgentRuntime`) and never construct the
default implementation directly.

## Termination Reasons

Every run terminates with exactly one reason:

- `completed` — model emitted a final message with no further tool calls.
- `step_budget_exhausted` — `maxSteps` reached.
- `token_budget_exhausted` — cumulative tool-result tokens exceeded
  `maxToolResultTokens`.
- `wall_time_exhausted` — elapsed time exceeded `maxWallTimeMs`.
- `tool_validation_failed` — two consecutive validation failures (unknown
  tool name or invalid arguments) for the same tool.
- `tool_invocation_failed` — the model retried the same tool with the same
  arguments after a thrown invocation error.
- `cancelled` — the supplied `AbortSignal` was triggered.

## Statelessness

The runtime is stateless across calls. Each invocation constructs its own
transcript, budget counters, and validation/invocation-failure trackers. No
global state, no shared memory across concurrent calls.

## Streaming

`runStreaming` returns `{ events: AsyncIterable<AgentTraceEvent>, result }`.
`run` is implemented in terms of the same internal loop and additionally
forwards events to an optional `traceSink`. Both share termination and
budget semantics.

## Ending tool use

A tool whose result is what the person sees, such as a card it shows, declares
`endsToolUse(output)`. Once a call completes with an output it returns true for,
the next model step is offered no tools and must answer in words; a call that
step still asks for is not invoked. The hook reads the output, so a call that
declined its work can return false and leave the model its tools to recover
with. A tool that ends tool use is the run's last call: its description tells
the model to make any read and record any answer before it, because nothing
runs after it.

A step offered no tools is told so by the text-routed protocol, and asked for a
reply that is not empty.

A reply that opens the protocol's object (`{`, or `{` then `"text"` or `"tool_calls"`) and does not
parse into one — cut off, or malformed — is not a reply. The gateway reads it as a blank message,
logs `agent_runtime.model_reply_withheld` with reason `broken_envelope` and no model text, and the
closing message below recovers it. Other text that starts with a brace is left as written.

## Closing message

A caller that shows `finalMessage` to a person sets `requireFinalMessage`. When the loop ends
without an answer — which it does whenever the model was calling tools rather than talking, since
`finalMessage` only ever holds the last assistant message — the runtime spends one more model call
with no tools offered and takes the wording from the model.

The call is **reserved from `maxSteps`**, not spent past it, so FR-003's ceiling still holds: the
tool loop stops one step early and the answer costs the step it left. An abort during it becomes
the run's outcome, and any other failure is suppressed but emitted as `model_call_failed` so a blank
turn is distinguishable from a failed recovery.

It is skipped when the run is out of wall time or cancelled — one more model call is the opposite of
what the caller asked for. Token exhaustion skips it only at
`AGENT_BUDGET_CEILINGS.maxToolResultTokens`, where resubmitting the transcript is guaranteed to be
the wrong shape. A caller that budgets below the ceiling is out of its own allowance, not out of
context, so it still buys the answer it asked for rather than handing back a blank turn.

Off by default. Agentic retrieval builds its result from a finalization tool payload and never reads
`finalMessage`, so a closing call there would be a provider request nobody consumes.

## Tests

Focused starting point:

- `cd backend && pnpm test -- tests/unit/agent-runtime.test.ts`
