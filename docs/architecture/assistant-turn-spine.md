---
title: "Assistant Turn Spine"
description: "Core structure of the assistant conversation loop covering phases of gathering, selecting, dispatching skills, composing replies, routing, and the live, safe-test, and review execution modes."
last_updated: 2026-12-09
---

# Assistant Turn Spine

The assistant turn is a loop that gathers context, dispatches capabilities, and
composes a reply. Capabilities are **skills**. Retrieval is one of them, reached
through the same skill-invocation port as every other capability.

## The shape of a turn

A turn moves through four phases:

1. **Gather** — prepare the chat session and run turn routing after routines decline.
2. **Select** — decide which skill(s) the turn needs.
3. **Dispatch** — run the selected skill through the skill-invocation port.
4. **Compose** — build the reply from what the skills returned.

The loop holds the mechanism, skills hold the behavior. Adding a
capability means registering a skill, not editing the loop.

## Execution modes

A turn's `TurnExecutionMode` — `live`, `safe_test`, or `review`
(`backend/src/shared/domain/turnExecutionMode.ts`) — decides what the loop
may do beyond composing a reply. Every per-mode difference reads one pure
capability table, `turnExecutionCapabilities(mode)`, rather than a scattered
mode check. `live` is the default: skill effects run, routines activate, a
requested hand-off applies, and the reply persists as the conversation's
assistant message. `safe_test` keeps conversation-local state (routines,
the reply) so a multi-turn test stays representative, while dropping what a
customer or operator would act on: skill effects are suppressed unless a
caller opts in, a hand-off is skipped, and turn actions are dropped.

`review` is for a connector that needs a person to see a reply before it
reaches anywhere: skill effects are always suppressed regardless of what's
requested, routines don't activate, and a hand-off the turn would have
applied is only reported, ownership left as it is. Where `live` and
`safe_test` both complete by persisting the reply, `review` completes by
returning it as a draft instead — `chatTurnLifecycle.ts`'s
`CompletedAssistantTurn` is `{ kind: "persisted", response, assistantMessageId, ... }`
for the first two and `{ kind: "draft", draft, facts, correlation, ... }`
for `review`. No assistant-message id is fabricated for a draft: a caller
correlates on the customer message id and the turn id instead.

A review turn never goes through the public `ChatService.answer` or
`answerWithReceipt`. A connector calls the internal
`ChatService.review(input: ChatReviewInput): Promise<ChatReviewResult>`,
which answers an existing customer message (`existingUserMessageId`) rather
than creating one, and resolves to `draft`, `no_draft`, or `human_owned`.
The public chat API, `ChatResponse`, and the live HTTP and SSE responses are
unchanged by this mode — a review turn's draft reaches only the connector
that asked for it.

A pure mapper, `backend/src/modules/connectors/services/connectorTurnFacts.ts`,
turns a review's internal result into the same typed facts every connector
reasons about, `ReviewTurnFacts` from `@radioso/conversation-contract`: grounding (`grounded`, `ungrounded`, `not_applicable`,
`unknown`), coverage (`answered`, `partial`, `unanswered`, `unclear`,
`unavailable`, `not_assessed`), and whether a hand-off was requested and
why. The [email channel](../email-channel.md#draft-mode-review-before-it-sends)
is the first producer: its review runner calls `review()` once per
coalesced thread revision and hands the draft and facts to a held reply for
an operator to act on.

## Reusable contract boundary

The product-independent turn vocabulary lives in
`packages/conversation-contract/`. It defines the reusable shapes for agents,
input events, directives, steering, skills, staged context, selection decisions,
turn outcomes, traces, renderer outputs, and the `ConversationEngine` port.

The pure runtime loop lives in `packages/conversation-engine/`. Its default
engine loads history, matches directives, selects skills, dispatches selected
skills, merges directive and skill steering, composes the response, appends
events, and returns a trace. It works only through contract ports.

Radioso backend adapts its product records into those contracts. Workspace
auth, billing, document retrieval, dashboard settings, persistence, HTTP, and
streaming stay in Radioso-owned adapters. The contract package must not import
backend modules, retrieval internals, frontend code, or other product
implementation packages. The engine package follows the same rule, except it may
depend on `@radioso/conversation-contract`.

The current chat adapter entry points are
`backend/src/modules/chat/services/conversationContractMappers.ts` and
`backend/src/modules/chat/services/conversationProcessTurnInput.ts`. They project
a prepared chat session into reusable contract values without moving persistence,
billing, or rendering into the pure engine.

Backend application composition wires the reusable engine into chat in every
environment (`createConversationEngine()` in `dependencyBuilders.ts`). The engine
drives both the non-streaming turn (`processTurn`) and the streamed turn
(`processTurnStream`): its selector consults the existing `TurnSelectionStrategy`
and its dispatcher builds the `retrieval.answer` outcome from the prepared
session, instead of receiving an already-built outcome from `ChatService`. The
composer still renders through the Radioso `TurnOutcomeRendererRegistry`, and
`ChatService` continues to own session prep, the skill-intake path, lifecycle,
persistence, audit, and billing. The engine is `ChatService`'s only turn path — it
is a required dependency, with no engine-less fallback.

For streamed turns, the engine reports semantic progress immediately before
interpretation, retrieval, selection, dispatch, and compose work. The backend
adapter pumps the engine concurrently and maps those phases to the three public
chat stages. A small ordered queue is required here because a progress callback
cannot make an outer async iterator yield while the engine is awaiting work. The
pure engine knows nothing about SSE or display copy.

The renderer registry is also the incremental-delivery boundary. A renderer may
stream validated provider deltas; otherwise the registry renders once and replays
the committed presentation in bounded Unicode-safe chunks. This keeps citation,
guard, and durability policy with the renderer that understands it.

Retrieval holds candidate body text until a complete, in-range sourced assertion
appears. The private prefix is capped at 4,096 Unicode code points. Reaching the
cap aborts that provider request, discards the prefix, and returns the focused
grounded decline for committed replay. There is no time limit: a slow valid
candidate is not rejected because of provider pacing. The compose trace records
only the numeric gate wait duration, never the candidate text.

Turn routing is a chat-owned step above retrieval. `TurnRouter` classifies the
latest user turn as `retrieval` or `direct` from the raw query and recent history.
It does not receive response identity or answer instructions, and scope fields
returned by a model are ignored. Retrieval evidence determines whether the
assistant has support. Retrieval query rewrite runs only after a turn has been
routed to retrieval.

A question about the agent itself (its name, its role, or what it can do) is a
direct turn marked `isIdentityQuestion`. A question about the product or company
the agent represents is a retrieval turn even when the agent is named after it,
and so is a request phrased as whether the agent can do something; routine
ranking is independent of the route, so such a request still starts its routine.
A pronoun such as "it" means the product only when the message or an earlier turn
names it; otherwise a question about what "it" can do is about the agent.
The planner writes its plan in schema order with no hidden reasoning, so the schema
puts `intentTopic` and `isIdentityQuestion` before `route`: the plan says what the turn
is about, and whether that is the agent, before it commits the route. On an agent
called Acme Assistant, "Can Acme take actions?" then routes to retrieval.
The plan also says whether the latest message asks the agent to write or word the
visitor's own message to the organization, or takes up an earlier offer to
(`asksToWriteUserMessage`); asking what such a message must include is a question for
the documents, and stays unmarked. It never moves the route. A retrieval turn that
carries it gets the message-writing variant of the grounded answer prompt: the reply
declines, points to a contact path the conversation or the documents already give, and
offers nothing in its place. A routine step's reply, and the lead-back to a parked
routine, follow the routine instead.
The direct reply to an identity question reads what the agent can do through
`PreparedSession.agentCapabilities` (`chat/services/agentCapabilities.ts`), a handle
the turn assembly sets where it selects the turn's skills and that reads nothing
until that reply asks. It holds whether the agent answers from documents, each
routine the conversation could start, by authored name and trigger, and the
condition of each directive whose skill binding the turn could run. The routines
come from `ChatRoutineProvider.describeStartable`: the routines module takes the
effective registrations `forTurn` activates through (the release's, the workbench
preview's, and the built-in ones) and narrows them with
`startableRoutineRegistrations`, the eligibility and completed-routine filter the
routine registry ranks after, given the turn and the routines the conversation's
store has completed. A built-in routine whose name is an identifier carries a
capability label for this list (`withCapabilityLabel`): the contact routine reads
as "Contact a person" here, while activation ranks and offers it as
`contact.request`. The skills come from `runnableSkillDirectives`, which applies
the binding resolver's rules to the same skill availability the turn's selector
resolves bindings against, kept to the directives the directive runtime grants
(`grantedDirectives`, the required-capability check steering applies to every
match). A directive that applies on every turn carries no condition
and stays out, and so does every skill name. At most eight routines and eight
skills reach the reply, each cut to 160 characters, and the reply describes them
without quoting. When the routines cannot be read, the reply gets no capability
list and states no limit, and the turn logs `agent_capabilities_unavailable`.

Response language is detected once per turn from the latest user message and
recent history. Chat starts that detector as soon as the user message is
persisted, then uses the result for routine replies, direct replies, and grounded
chat replies. Retrieval pipelines only consume a language label when chat passes
one on the request; standalone retrieval, MCP, and eval retrieval surfaces do not
run response-language detection. Query rewrite does not own response-language
selection.

The detector judges the language from the user's own messages, including any
explicit "answer in X" request. The assistant's replies stay out of its context
once the user has written, because they carry whatever language a routine step,
a directive, or an earlier label produced. Before that, the opening greeting is
the only context, which is what lets a first message such as "ok" keep the
greeting's language. The prompt also states that its English instructions say
nothing about the user's language. This matters most for a routine handoff
ending, which renders the authored message in the turn's language and so repeats
it word for word whenever the label matches the language it was authored in.
When a turn has no label, every generator takes the language from the latest
user message instead, and a routine handoff ending renders from that message
directly. The turn span records where the language came from
(`chat.response.language.source` is `planner` or `detector`) and, when there is
no label from either, why (`chat.response.language.unresolved_reason`, which is
`no_label` when a valid plan or detection names no language). A detector call
that throws or returns malformed output also logs a
`response_language_unresolved` warning whose only fields are the workspace,
conversation, reason, and error type.

## Fused turn planning

The four fresh-turn classification calls — routine activation ranking, turn
interpretation (route + rewrite), response-language detection, and contextual
directive matching — can be fused into one chat-tier `turn_planning` call. The
engine and its ports do not change. `TurnPlanService`
(`backend/src/modules/chat/services/turnPlanService.ts`) owns the prompt
(`backend/prompts/chat/turn-planning.md`), strict parsing, and semantic
validation; `turnPlanCoordinator.ts` owns the eligibility bounds and the lazy,
memoized per-turn handle that rides on the prepared session. Each existing port
adapter consumes the shared plan instead of making its own call: the routine
activator applies the plan's rankings through `RoutineRegistry`'s prepare/apply
seams (including any activation variables extracted from the turn), the
interpreter takes route and rewrite framing using the same effective workspace/
agent rewrite instructions as staged interpretation, chat takes the response
language, and the directive matcher resolves precomputed classifications through
the same route-scoped runtime. Policy stays with the owning modules; the planner
only sees candidate summaries. Neither fused nor staged interpretation decides
scope before retrieval, and the only configured answer instruction the planner
sees is the agent's custom instruction, inside the quick-reply standing
instructions (below), which govern the planner's own reply and no decision.

Fallback is the staged path, all-or-nothing per turn. Fused planning is standard
behavior. A turn bypasses planning entirely
(no planner call) when a routine is active or parked, when a pending
clarification or decision resolves this turn, when a routine
explicitly claims the turn (including completed-routine correction or semantic
reentry), or when candidate counts or the turn's estimated content
exceed the `turnPlanning` bounds in `behaviorConfig.ts`. The content budget,
`maxEstimatedContentTokens` (2,000), counts the operator's, the agent's, and the
conversation's own words in the planner prompt: the latest question, each message of the
history tail, the summary, rewrite guidance the operator wrote, the routine and directive
candidates, the visitor context, and the quick reply's standing instructions
(`estimateTurnPlanningContentTokens` in `turnPlanService.ts`). It guards the fused
planner's accuracy, one call at reasoning effort `none` making every decision the staged
path splits across four, and sits at the largest eval turn plus margin. The planner's own
rules, frames, and default rewrite guidance are left out, so the room an agent and its
conversation get stays the same as those rules change. Their size is ratcheted instead:
`tests/unit/turn-plan-prompt-budget.test.ts` renders every section at the candidate
bounds and fails when the rules pass a committed ceiling, which a change that grows them
raises with a live eval run behind it. A planner timeout,
malformed output, or an unknown routine or directive id fails the whole plan,
and every consumer falls back to its staged call — planner failure never drops a
routine or directive behavior, and planner routing is never mixed with staged
directive results.

In practice a successful direct turn makes exactly two model calls (plan +
answer), or one when the planner's quick reply answers it (below); a retrieval
turn makes the plan, retrieval-internal calls, and the grounded answer. The planner call appears in the turn's model-call trace as
`turn_planning` with `pre_engine` attribution and records a usage event under
the same operation. Classification stages carry `source: "planned"` or
`source: "staged"` while the trace's stage shape stays unchanged; a rejected
planner attempt followed by fallback is reported as staged. The coordinator
also records a low-cardinality outcome counter and planner-latency histogram. The
workbench replay runner receives the same coordinator and gate through
composition. The shared `ChatTurnAssembly` consumes the plan's route, rewrite,
routine rankings, and directive classifications for both live chat and replay;
each host supplies the same plan-aware response-language fallback schedule.

### The quick-reply lane

Some turns are nothing but conversational mechanics: a greeting, thanks, a
farewell, or an acknowledgement. On those turns the planner writes the reply in
the same call, and the direct answer sends those words instead of making a second
model call. The plan's last three fields are `requestPresent`, `openQuestion`, and
`quickReply: { kind, text }`, where `kind` is `greeting`, `thanks`, `farewell`,
`acknowledgement`, or `none`. `requestPresent` is true when the message asks for, or
asks about, anything beyond the greeting, thanks, farewell, or acknowledgement
itself, so "Good morning! I'd like to cancel my subscription." is a request.
`openQuestion` is true when the agent's latest message asked the visitor to choose,
confirm, or provide something, offered options, or offered to do something specific for
them beyond a generic invitation to ask more, so a bare "ok" after "the Pro
plan or the Team plan?" is an answer to that question rather than the end of the
exchange. The prompt
(`backend/prompts/chat/turn-planning-quick-reply.md`) allows a kind other than
`none` only for a direct turn with no open question whose latest message is purely
one of those mechanics. Anything that asks about, or could be answered with, a fact
about the organisation, its products, prices, availability, people, documents, or
the agent's own capabilities is `none`, and so is anything that could answer,
accept, or choose something the conversation left open — a question the agent
asked, an offer, a list of options, a clarification. "Hi, are you open on Sunday?"
is `none` and routes to retrieval. A quick reply is one or two short sentences in
the turn's response language. It states no fact, link, or product or people name
unless a standing instruction supplies it word for word.

A quick reply is an answer, so it follows what every answer follows. The agent's
custom instruction (its persona and voice) and the direct route's global,
repeatable, always-on answer directives render, in that order, under "Standing
Instructions For Any Reply You Write" in the planner's stable system prefix. They
come from agent configuration, so the cached prefix stays the same turn to turn,
and the block says they govern only the quickReply text, never the route, rewrite,
response language, routine rankings, or directive classifications. A standing
instruction is operator-authored truth: when one names the languages the agent
answers in, a quick reply may say so, and nothing beyond it. When the standing
instructions alone would push the turn's content over `maxEstimatedContentTokens`
(below), the turn plans without them and the lane is off for that turn; the coordinator
logs `chat.turn_planning.quick_reply_lane_off` at info with the agent id, the
conversation id, and the turn's content estimate (`budgetEstimate`). Every turn that
reaches the budget also records the lane, `on`, `off_content_budget`, or `disabled`, as
`quickReplyLane` with `budgetEstimate` on the `chat.turn_planning.outcome` line and as
the `chat.turn_planning.quick_reply_lane` and `chat.turn_planning.budget_estimate` span
attributes.

`requestPresent`, `openQuestion`, and `quickReply` are the one part of the plan outside
all-or-nothing parsing. A missing or non-boolean `requestPresent` or `openQuestion`,
or a quick reply that is missing, malformed, of an unknown kind, blank, longer
than `maxQuickReplyCharacters` (320) after trimming, or without a BCP 47
`language` tag, reads as `none` with the unreadable signal set to the value that
keeps the lane closed; the rest
of the plan stays valid, and the plan records `quickReplyDiscarded` (on the
`chat.turn_planning.quick_reply_discarded` span attribute and the planning outcome
log).

The host decides whether to send the planner's words
(`backend/src/modules/chat/services/turnPlanQuickReply.ts`). The direct skill uses
the quick reply only when the turn ran on a resolved plan (active, parked, and
claiming routines, a pending clarification, and an over-budget prompt all bypass
the planner, and a human-owned conversation never reaches answer selection), both
the plan and the interpreted turn are direct, the kind is not `none`, the planner
marked no request and no open question, the turn is not an identity question, no
routine yielded the turn, and the turn's answer
steering is exactly the always-on directives the planner wrote under. A
conditional directive that applies to the answer, or an always-on one the runtime
held back this turn, sends the turn to the composer, which runs as on any other
direct turn. Because the route and the kind are the same planner's decision, the lane
also needs the planner's own derivation fields to agree: it stays closed when
`requestPresent` or `openQuestion` holds, or when the plan wrote a retrieval rewrite
whichever route it chose.

Then the words. An agent can author its mechanics replies word for word in
`mechanicsReplies`: lines per mechanic (`greeting`, `thanks`, `farewell`,
`acknowledgement`), keyed by language tag. The planner names the language of its
reply as a BCP 47 tag (`quickReply.language`). When the agent has a line for the kind
under that full tag, or else under its primary subtag (case-insensitive; the
lookup uses the planner's tag alone, so one configuration speaks the same line on
every channel whatever its page, browser, or default locale), the reply is an
authored line, rotated by how many replies the conversation already has, and the
planner's own words are dropped. That is the lane's guarantee: an authored line says exactly
what the operator wrote. Without one, the planner's text goes out only if it passes
a format gate, which sends the turn to the composer when the text holds any digit,
currency symbol, URL (`scheme://` or `www.`), or email address. The gate catches
prices, numbers, and links. It does not catch every invented fact, so an agent that
must never improvise authors its lines.

A quick-reply turn persists its reply through the same lifecycle as a composed
direct answer: coverage is `not_recorded`, the route is `direct`, and usage is the
`conversation_reply` reserved before routing. On a streamed turn the reply arrives
as committed text after the `composing` status. The trace shows one model call
(`turn_planning`) and a compose stage with no model call whose outputs carry
`source: "turn_planning"`, `quickReplyKind`, and `quickReplyWording` (`authored` or
`planner`). Each quick reply increments `chat_turn_quick_reply_total{kind, wording}`
and logs `chat.turn.quick_reply` at debug with the agent id, conversation id, kind,
wording, and text length; a quick reply the host declines logs
`chat.turn.quick_reply_skipped` with its reason (a format-gate rejection reads
`text_digit`, `text_currency`, `text_link`, or `text_email`). The words
themselves never reach a log or metric. The conversation-quality suite's
`quick-reply` cases cover both sides with the `turn_reply_source` assertion, and
`--judge-tag quick-reply` grades their "no factual claim" judge assertions, which
the baseline gate holds to zero tolerance (`judge-zero-tolerance`): one failed
verdict below the recorded rate fails the run.

`CHAT_QUICK_REPLY_LANE` is the lane's rollback lever (`on` by default). Set to
`off`, composition plans every turn without the lane: the planner prompt and
response schema carry no quick-reply wording or fields, the direct skill never
consults a plan's quick reply, and every direct turn is composed in two model
calls. The plan parser still accepts the quick-reply fields, so a planner that
sends them during a mixed deploy parses and its reply goes unused.

The engine's turn trace (its gather/directive/selection/clarification/dispatch/
compose stages) is the root of the versioned `metadata.turnTrace` envelope on
the `chat.answer` success audit event. Capability traces, including retrieval,
hang from their dispatch stage as typed leaves. The legacy retrieval-derived
`activityTrace` remains available during the history migration.

Real spine stages record wall-clock start and completion times. The envelope's
capability leaves remain operator-facing diagnostics. In particular, the
retrieval activity trace can include queries, answer previews, and tool outputs;
the persisted envelope as a whole is therefore not content-free.

The new turn-level model-call collection and performance rollup are content-free.
They contain only structural operation and stage labels, model names, token
counts, timestamps, and durations. They do not contain attempt keys, prompts,
completions, tool arguments or outputs, retrieved chunks, document content,
credentials, or provider request IDs. Each retained call has a stable ID and is
referenced from its enclosing spine stage. Calls made before the engine starts
use the `pre_engine` attribution. The collection retains at most 64 call records;
the rollup still counts all calls and reports how many records were dropped.
Suggestion enrichment runs after the answer pipeline and is deliberately outside
the turn rollup. This boundary is the same for streamed and non-streamed turns, so
the summary measures answer production rather than optional action-chip generation.

Each envelope also carries a turn summary with total LLM calls, serial LLM
depth, the longest stage, total model time, and total turn time. Concurrent
model calls contribute to total model time but count once at that point in the
serial-depth calculation. Synthesized legacy envelopes do not receive this
summary because they did not capture the required call data. The workbench and
activity turn inspector show the summary and the per-stage timing and usage
fields for current envelopes. A replayed turn (Test Chat, eval replay) collects
its model calls the same way a live turn does, so its summary counts and times
them too.

The summary's `answerCoverageAvailability` is the availability of the turn's
coverage verdict: the `answer_coverage_head` stage's when the turn reported one,
`not_recorded` when it measured none, as on a routine step or a direct reply.
A turn inspector with no stored assessment for the turn reads its coverage from
this field, and treats a summary without it as a turn recorded before the
summary carried it.

## Skills are dispatched, not called

A skill is reached through one port, `SkillExecutorPort.dispatch`. A dispatch
returns a **disposition**: `settled` (the outcome is ready now) or `deferred`
(the outcome will arrive later as a session event). The outcome is a control
envelope — status, optional answer and outputs, control bits, and model-invisible
metadata — not a bare string.

A skill executor is registered at composition under the adapter name its catalog
entry declares. The loop resolves the executor from the registry and dispatches;
it never imports a concrete skill.

## Retrieval is a skill

Grounded answering uses the `retrieval.answer` skill. The chat turn reaches it
through the same port as any other skill:

- The executor (`RetrievalAnswerSkillExecutor`) wraps the retrieval controller.
- The chat turn produces grounded-answer context by dispatching `retrieval.answer`
  through the registry, then composes the reply from the result.

The chat module depends on a narrow turn port (`RetrievalTurnPort`, defined in
`backend/src/modules/chat/services/retrievalTurnDispatch.ts`) for interpretation
and dispatch, and on the retrieval *result type* for composition. The headless
`retrieval.*` API, SDK, and MCP surfaces call the retrieval pipeline directly.

## Clarification resolves before routines

Clarification is a turn-level capability for cases where matching produced
several comparable candidates and the assistant should not guess. It is not a
routine, a retrieval rule, or a hard-coded keyword list.

At the start of a turn, before routine activation is attempted, chat checks
whether the conversation has a pending clarification. The reply is mapped to one
of three outcomes:

- a chosen candidate
- "none of these"
- an unrelated message

A blocking `ask` clarification numbers its options in the order shown to the
visitor; a reply that repeats an option's id or label exactly, or is that
option's plain number ("2"), resolves to a chosen candidate without a model
call. Anything else — a paraphrase, a positional phrase like "the second one",
or a reply after a lenient `offer` — goes to the reply-mapping model, since an
`offer`'s alternatives are woven into prose rather than rendered as a numbered
list the visitor can point a bare number at.

If the user chooses a routine-activation candidate, the stored candidate payload
is converted back into a forced routine activation. The routine starts as if it
had been activated directly, including activation variables captured from the
original ambiguous turn.

If the user chooses a retrieval-sense candidate, the stored payload becomes a
`documentScope` for the resolving turn. Retrieval uses the original question
from the turn that asked for clarification, scoped to the chosen document group.
The short reply that chose an option is only used for mapping the choice.

Retrieval-sense offers are lenient. If the visitor chooses an offered
alternative, retrieval answers the original question scoped to that alternative.
If the visitor ignores the offer, the pending offer is cleared silently and the
latest message proceeds as a normal turn. Blocking `ask` clarifications keep the
stricter rule: a turn that resolves one does not create a new clarification in
the same turn. The same candidate set is not asked or offered twice in a row. The
stored original question is nulled once a pending row is resolved; a declined or
expired row keeps its original question for the rest of the loop-guard window,
so a mapping failure stays debuggable and a later turn reading the same row can
still see what was asked.

## Routines run before selection

After pending clarification is resolved and before normal skill selection, the
turn checks for a **routine** — a stateful flow that runs across several turns. If
a routine is active for the session it resumes at its saved step; otherwise the
turn checks whether any of the agent's enabled routines should activate.

A routine does not add a new steering channel. Its current step is projected into a
directive, so it steers the reply through the same matched-directive set as any
standing rule. The routine advances along the first transition guard that holds;
most guards (`always`, `slot_filled`, `outcome`, `counter`, `fallback`) are
resolved without a model call, so the flow is predictable. Slots are filled from
the user's message, and one message that supplies several values can advance
through several steps in a single turn.

Routines are authored as data, not registered in code. The chat adapter loads the
turn agent's enabled routines, compiles each into the engine's `Routine` graph,
and runs them through the engine's routine runner. The authoring data model,
compiler, and validator live in `backend/src/modules/routines/`; the runtime lives
in `packages/conversation-engine/`. See
[Conversational routines](./conversational-routines.md).

Only enabled routines are activation candidates. If a session already has routine
state, composition also loads the pinned version for resume out of the agent
revision the conversation started on, so a visitor part-way through a routine
finishes on the version they began with.

## Clarification appears on the spine

The turn trace records clarification as a first-class `clarification` stage. The
stage can appear in three shapes:

- **Claimed ask turn** — routine activation or retrieval sense detection decides
  the candidates are too close to choose silently. The assistant asks one
  clarifying question, the pending clarification is saved with the turn, and no
  candidate executes on that turn.
- **Answer-with-offer turn** — retrieval sense detection soft-picks the strongest
  candidate, saves the remaining close candidates as an offer, answers from the
  winner's document scope, and records `decision: "offered"`.
- **Pass-through turn** — the system silently picks a candidate because there is
  a clear winner, a unique authored priority winner, loop-guard suppression, or
  active-routine suppression. Labeling failure also auto-picks the top
  retrieval-sense candidate and records `reason: "label_fallback"`. The trace
  records the candidate set and reason, then the turn continues to routine
  activation or retrieval dispatch.

Clarification asks are suppressed while routine state is active, including turns
where the routine yields as off-topic to normal answering. Detectors may still
run, but the Clarifier auto-picks the top candidate and records the decision as
suppressed. This keeps active routine state and pending clarification state from
competing to interpret the visitor's next message.

Conversational retrieval turns with one active retrieval subquery run the
retrieval-sense detector after candidate retrieval and before grounded answer
composition. Plans with several retrieval subqueries keep their combined results
as the evidence for one grounded answer.

The default retrieval-sense policy is answer-first: `askMargin = 0.01`, so a
no-clear-winner set that survives floor, loop guard, and priority checks becomes
an offer instead of a blocking question — except when the top two senses are
within the `0.01` tie band, where they are statistically indistinguishable and a
blocking ask is still used. Routine activation keeps `askMargin = clearMargin`,
preserving the blocking ask behavior for routine ambiguity.
Standalone retrieval answer, document search, and SDK retrieval surfaces do not
ask clarifying questions.

## Adding a skill

To make a new capability available to the assistant:

1. Add a catalog entry that declares the skill's intent, inputs, outcomes, and
   execution adapter.
2. Register an executor for that adapter at composition.

Nothing in the turn loop changes. The loop already knows how to gather, select,
dispatch, and compose; a new skill is new behavior plugged into that mechanism.

## What is not built yet

The port models `deferred` results so a skill can return later, but no shipped
skill defers today and there is no engine that resolves a deferred result. The
per-turn skill selection is a single default strategy. These are deliberate
limits, not gaps to work around.
