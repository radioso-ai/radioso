# Test Execution Module

Test Execution owns operator-private conversations pinned to immutable agent
revisions. It validates selected context-variable sample values, creates single
or comparison executions, fences turns and retries, and keeps failed sides
independently retryable.

Only a running turn blocks the next message (`test_turn_in_progress`, 409). A
turn whose side failed is settled: the next message starts a new turn, and the
failed side is retryable only while it is still the latest turn on that side.
Retaining a comparison side copies its attempts and their turns into the new
execution, so a failed turn a later message superseded still reads as failed. A
runner failure is logged with its error type and code and the execution, side,
turn, and attempt ids, never its message text.

Claiming a new turn stores the operator's message on each side under an id of
its own (`messageId` on the history entry). The claim hands that id to the runner
(`userMessageId`), which replays the turn's message under it, so the turn's trace
names a message the transcript holds; `side_started` carries it to a client that
just sent the message. A retry keeps the stored id. A message stored before
messages had ids keeps none, and its turn replays under a fresh one.

Start at `testExecution.ts`. The HTTP routes are mounted under the agent routes
in `app/http/routes/testExecutionRoutes.ts`; the trusted runner adapter is
`chat/services/trustedTestExecutionRunnerAdapter.ts`. Revision selection belongs
to `modules/agents`; chat remains the runtime port.

A turn streams. `TrustedTestExecutionRunnerPort.stream` yields the answer's text
as the runtime generates it and returns the settled result, and each side forwards
that text as `message_delta` events as it arrives. Every side runs as its own task
pushing into `liveEventQueue.ts`, so a comparison's sides interleave live, and a
side's result is stored, fenced, and charged even after the stream's reader has
gone. A completion sends only what the stored answer adds past the streamed text
(all of it on a delivery replay, where nothing streamed), and `side_completed`
carries the stored `answer`, which the client shows in place of the streamed text:
the runtime's final presentation can trim whitespace or citation anchors the stream
carried. A side that fails after streaming ends `side_failed` with no completion.
An answer that cites the workspace's documents carries its `citations` and
`answerSegments` on the result, on `side_completed` and on its stored history
entry, the same sources live chat stores with that reply; an answer that cites
none carries neither (`answerSources`). A seeded reply carries the sources its
source message stored, without the text runs when the message is withheld
(#1543), and a captured eval case keeps a test reply's sources. Test Chat shows
the sources a reply cites as the Inbox shows them, whatever the agent's citation
display setting.

A result's `facts` (`TestTurnFacts`, `shared/domain/testTurnFacts.ts`) are how the turn went as
typed enums: the coverage verdict, grounding, decline reason, the routine's position and the
citation count. The runner fills them, the assistant entry stores them in the history jsonb,
and a keyed turn reads them back (`KeyedTestTurn.facts`). No route presents them, and an entry
stored before they existed reads as `null`. This module stores them and never reads what they
mean.

A result's `messageMetadata` is the runner's own record of the answer's message
(the chat keeps the reply's stored cards there, with their origin). It is opaque
here: the stored assistant entry keeps it, the runner gets it back with the history
on the side's later turns, and no read presents it. A message may carry the card it
picks (`selection`, sent with the card's title as `message` and no photos); every
side's runner gets it as `itemSelection`, and a side whose answer showed the card
takes it as a pick while another side, such as the other version in a comparison,
runs the message as typed. A retry runs the stored text.

A single execution can start from an existing conversation (`seedConversationId`
on start). This module only knows the `TestExecutionSeedSource` port: it receives
an ordered user/assistant thread plus an opaque runner continuation, groups the
thread into turns, and skips the greeting bootstrap because the seed is the
opening. Reading conversations, messages, or routine state belongs to the chat
implementation (`chat/services/conversationTestExecutionSeedSource.ts`); a
missing, other-workspace, or other-agent conversation is one `null`, presented as
404. A comparison cannot be seeded.

`public.ts` exposes the narrow private-test evidence shape Eval may consume to
capture an immutable test-turn snapshot. That Eval shape must not carry
conversation ids, continuations, or turn traces.

`testExecutionTurns.ts` is the turn read model. It pairs each user message with
its answer, keeps a greeting as a turn with no user message, and takes an
unanswered turn's state and failure code from its highest-fenced attempt.
`TestExecutionService.transcript` reads an execution as those turns per side,
and `turn` reads one of them. `send` runs one turn without the stream and
returns the settled outcome of its own attempt. When that attempt went stale or
its outcome could not be saved, the turn reads `failed` with the event's code
(`stale_attempt`, `persistence_failed`), even though the store may still show
another attempt running it.
`keyedTestTurn.ts` (`createKeyedTestTurns`, exported from `public.ts`) is one
single test and one turn per key, for a caller that runs more than once, such
as a retried background job. The key derives the test's idempotency key, the
turn id and the first attempt id. Asking again reads a completed turn back
without sending, reports a running one `in_progress`, and retries a failed one
under a fresh attempt id, so the message is never sent twice. An `answerUsage`
on the ask prices the send and every retry, as `onboarding` does for a brief's
first answer.
`summaries` returns a list page with each execution's turn count and opening
message, read by `summarizeTurns` from what the seed copied in (recorded at
`start` as `seeded_turn_count` and `seeded_first_message`) plus the turns the
operator sent (`agent_test_execution_turns`), never from side histories; a
greeting is not a turn. The store returns the opening message cut to
`TEST_EXECUTION_LABEL_CHARS + 1` characters, and `summaries` finishes it with
`testExecutionLabel`, clipped on a character boundary with an ellipsis, so every
surface shows the same label. A detail (`TestExecutionService.detail`, the
`GET /agents/:agentId/test-executions/:executionId` read) carries the same
`seeded_turn_count` as `seededTurnCount`, read straight off `TestExecution`
rather than re-derived: Test Chat uses it to decide whether a reopened test is
a copy of a real conversation.
These reads leave out continuations, conversation ids, and frozen sample values.

`start` without `revisionIds` runs a single test on the agent's default
revision: a fresh candidate of the saved draft, or the published revision when
the draft matches it. The rule is `AgentRevisionService.resolveDefaultTestRevision`,
reached through `TestExecutionDefaultRevisionPort` and wired in composition. It
is a separate port from the revision reader because choosing can freeze a
candidate, which is a write.

A turn can be spoken: Test Chat's Talk runs each utterance of a call through
`streamSpokenMessage`, which mints the turn and attempt identity itself (a call
has no client that names or retries a turn), runs at the test's own generation,
marks both history entries `spoken`, and charges the turn as a `test_run` like a
typed one, unless the call's recorded minutes price its answer
(`answerUsage: "voice_call_turn"`). Only a single test takes one (`test_execution_not_single`, 409).
The onboarding brief's first answer runs as a typed turn charged as `onboarding`
(`answerUsage: "onboarding"`), so it takes nothing from the plan's test runs.
`spokenSessionOpening` says what such a call opens with: the test's greeting
while no message has been sent, else nothing. The voice module reaches both
through composition (`createTestChatVoiceTurns` in
`app/composition/voiceChannel.ts`) and the session-start route; this module
knows nothing of sessions, vendors or speech.

A typed message can carry photos (`photos` on `streamMessage`: the uploaded
ids and their uploader). A repeat of a turn the test already stored replays its
answer, or is refused when it differs, and claims nothing: a photo turn is
recognised by what was typed and which photos it named, never by the readings.
A new turn's photos are claimed through `TestExecutionPhotoTurnsPort`, which
chat implements over the chat door's own claim and composition wires: every
side runs on the turn text with the readings, the user entry keeps `content` as
that text and `imageInput` as what was typed and each photo's id and reading,
and the store binds the claim to the test in the transaction that stores the
turn. When no turn was stored (`test_turn_in_progress`, a failed write), the
photos are let go so the operator can send them again. A turn with photos, and
a seed's message with photos, is listed by what was typed, never the readings.
A retry reruns the stored turn text and claims nothing. A seed copies a
visitor's `imageInput` with its message, except on a withheld message.
`namesImage` says whether the test's history names a photo, decided in the
store, for the Test Chat image route. This module knows nothing about how
photos are stored or read.

Operator Copilot reads and drives Test Chat through `summaries`, `transcript`,
`turn`, `start`, and `send`, from
`operatorCopilot/services/testChatService.ts`, which adds its spend guard,
output bounds, and surface policy. `transcript`, `turn`, and `send` take an
optional `agentId`, since a caller can have a session id but no agent id yet
(an operator MCP client continuing a Test Chat session by `testExecutionId`):
`TestExecutionService` resolves and verifies it internally, through the
repository's `findAgentId` (workspace-scoped; an id this workspace does not
own answers `null`, so the call fails not-found). A supplied `agentId` is used
as-is and verified by the same per-field scope every read and write already
has, so a mismatched one fails not-found the same way. `findAgentId` is a
repository port, called only from inside this service; the copilot never
calls it directly. This module knows nothing about the copilot.

Test histories and sample values are never public channel inputs. A published
revision does not make a private test conversation resumable by a visitor.

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/test-execution-service.test.ts tests/unit/test-execution-spoken-turns.test.ts tests/unit/test-execution-photo-turns.test.ts tests/unit/trusted-test-execution-runner-adapter.test.ts tests/unit/conversation-test-execution-seed-source.test.ts tests/unit/test-execution-request-schema.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/test-execution-repository.integration.test.ts tests/integration/test-execution-routes.integration.test.ts tests/integration/conversation-test-execution-seed-source.integration.test.ts --no-file-parallelism`
