# Chat Module

Chat owns assistant-facing conversation behavior. Start here when a feature
changes chat turns, streaming, citations, suggestions, conversation history,
assistant bootstrap, or public chat actions.

For the broader repository map, see
[`docs/architecture/code-map.md`](../../../../docs/architecture/code-map.md).

## Boundaries

Chat knows about chat sessions, assistant instructions, turn lifecycle,
streaming events, answer presentation, history presentation, citations, and
clickable suggestion behavior.

Chat should not own retrieval ranking, document persistence, provider registry
details, or hard-coded user-facing assistant responses. Runtime prompt templates
belong under `backend/prompts/`.

Revision-pinned private Test Chat is hosted by `modules/test-execution`. Chat
provides the safe runtime ports and historical conversation behavior it needs;
it must not resolve a mutable draft or silently fall back to current authoring
rows. Start at `test-execution/README.md` and
`services/trustedTestExecutionRunnerAdapter.ts` when changing that flow. The
adapter drives `WorkbenchReplayRunner.stream`, which is `run` with the answer's
text yielded as `ChatTurnAssembly.streamPreparedByEngine` produces it. Both share
the turn's preparation (`prepareTurn`) and settlement (`settleRoutineTurn`,
`settleRenderedTurn`), so the result, continuation, and state commits match.
The result's `citations` and `answerSegments` come from the same presentation
live chat stores with the reply, routine replies included; the adapter carries
them into the test's stored answer.
A routine-claimed turn's reply follows the identical rule live chat applies
(`services/routines/routineReplyFor.ts`, consulting
`services/routines/routineReplyDelivery.ts`): a turn with no durable effect
streams its reply as the model writes it and settles once the stream ends; a
turn that does something durable — an action, a decision gate, a hand-off,
any routine ending, or a skill step that already acted outside the
conversation — is rendered and settled before any of its text reaches the
caller, same as the non-streaming `run()` entry (eval replay, and
`WorkbenchReplayRunner.run` more broadly) always does through
`attemptRoutineTurn`. When a coverage routine takes over a grounded turn
(#1260), `settleRenderedTurn` commits the state it saved, so the exported
continuation carries the routine into the next Test Chat turn, and the result
carries its hand-off and operator-notice preview. The first chunk's latency
lands on `chat_replay_stream_first_answer_chunk_latency_ms` (`route`,
`delivery_mode`), a series apart from live chat's. Both entries run the turn
inside its own model-call collector, as `ChatService` does, so the replayed
trace's summary counts and times its model calls. The answer goes out under an
id of its own (`WorkbenchReplayResult.messageId`, also the id a consent prompt
it shows is kept under); the trace's `message` stage names the visitor
message's id, which is `WorkbenchReplayInput.userMessageId` when the caller
stores the message under one (Test Chat does), and a fresh id otherwise.

## Public Surfaces

- `contracts/`: chat response types, stream events, gateway contracts, and
  extension provider ports.
  `contracts/routineProvider.ts` is the `ChatRoutineProvider` port the routines
  module implements (`modules/routines/turnProvider.ts`); chat never names a routine.
  `contracts/routineTurnState.ts` re-exports the routines module's
  `RoutineTurnReporter` (returned beside the activator, or alone from the provider's
  `reporterFor` for a turn a suspended routine keeps), the `RoutineTurnState` it
  yields (`name`, `status`, `pendingInput`), and the `RoutineInvocationReport`
  (`toolName`, `outcome`) under chat-side names; routines owns those shapes in
  `modules/routines/turnReport.ts`.
- Stored messages are shared, not chat-owned: `MessageRecord`, the schemas of the
  markers a reply carries (`replyInterruptionSchema`, `operatorReplySpeechSchema`) and
  the message store port `MessageRepositoryPort`, which
  `db/repositories/messageRepository.ts` implements, are in
  `shared/domain/messageRecord.ts`. Retrieval, handoff (operator replies), eval and the
  shared language and handoff-wait services read or write messages too.
- `services/agentReplyEnvelope.ts` (exported through `contracts/`): the agent reply
  envelope core — `conversationId`, `answerCoverage`, `ownership`, `routine?`,
  `invocation?`, `traceId?` — that the MCP converse `ask` route and the REST agent
  chat route return beside their own answer layouts. `chatTurnLifecycle.ts` always
  records `answerCoverage` (`not_recorded` when no assessment ran), marks `ownership`
  human-owned on a handoff turn, asks the reporter to describe the routine state the
  turn saved (falling back to `PreparedSession.declinedRoutine` / `suspendedRoutine`
  when it saved none), forwards `PreparedSession.routineInvocationReport` as
  `invocation`, and counts it as `routine_invocations_total{outcome}` — the one place
  turn-time outcomes (`started`, `reentered`, `declined`, `not_started`,
  `unknown_tool`) are counted. `presentChatPayload` strips `routine` and `invocation`
  from the human-facing routes; only `sendChatSse(..., { agentEnvelope: true })` and
  the agent channel route publish them. A handoff turn's response and `done` event
  also carry `handoff` (`ChatTurnHandoff`: the reason, and `collectedSlotCount`, how
  many declared slots the ending routine held a value for, 0 on a retrieval miss)
  for a channel that delivers the reply in-process; the voice channel derives its
  outcome from it. It is not part of the envelope core, and `presentChatPayload`
  and `stripPublicChatCitationArtifacts` drop it from every HTTP response. A turn
  that reports a routine also carries `routineExecutionId`, the run `routine`
  describes (the saved state's, or the suspended one's; none for a declined call),
  worked out by `services/routines/routineTurnDescription.ts`. Every turn also carries
  `requestMessageId`, the caller message it stored. Both follow the same rule as
  `handoff`: off the envelope, dropped by both presenters.
- `services/agentConverseService.ts` (exported through `contracts/`): the converse
  turn behind every door that holds a converse principal (MCP `ask`, A2A). It runs on
  the principal's `sourceChannel`, and `askAgent` returns `AgentConverseTurnResult`:
  the `reply` a door serialises, plus facts a door keeps in-process:
  `conversationId` (the conversation's row id, where `reply.conversationId` is the
  caller's public session id), `routineExecutionId` (the run the reply's routine
  names), and `requestMessageId` / `replyMessageId` (the turn's own stored messages;
  no reply when a person owns the thread). Every fact comes from the turn itself; a
  door that needs more after the turn reads it through its own port. Composition
  builds it once per door with `app/composition/agentConverse.ts`.
  `services/agentConverseAudit.ts` records each turn as `mcp_converse.ask` or
  `a2a.ask` by channel, with `sourceChannel` in the metadata.
- `services/agentTurnInput.ts` (exported through `contracts/`): `resolveAgentTurnInput`
  turns an agent-facing body into `{ kind: "message" }` or `{ kind: "routine_invocation" }`
  once, before any turn state exists, and counts it as
  `converse_turns_total{channel, input_kind}`. The REST agent chat route calls it with the
  revision the named conversation is pinned to; `agentConverseService.ts` calls it after
  binding the session's conversation, with that conversation's pinned revision — so
  neither transport validates a tool call on its own and both check the release the
  turn will run on. It loads that release's catalog (`AgentToolCatalogPort`, composed
  in `app/composition/agentToolCatalog.ts`), validates the input with the routines
  module's validator, and throws `routine_tool_unknown` (404) or
  `routine_invocation_invalid` (400, field-level `details.errors`); both ride
  `error.details.code`, with `error.code` staying `not_found` / `bad_request`. The
  validated `RoutineInvocation` (`contracts/routineInvocation.ts`) rides
  `AssistantChatRequest` → `ChatService` → `PrepareChatSessionInput` →
  `PreparedSession` → the routine provider unread; `assistantChatService.ts` renders
  it as the turn's query text and the preparer records the user message with
  `inputMetadata.method = "routine_invocation"`. On an invocation turn `ChatService`
  skips pending-clarification resolution (the call is not a reply to the question, and
  a mapped answer would substitute the question's activator). When the provider's
  activator declines the call (the routine completed under `once_per_conversation`),
  `chatTurnAssembly.ts` sets `PreparedSession.declinedRoutine`; when a suspended routine
  bypasses the attempt, `describeSuspendedRoutineTurn` sets `suspendedRoutine` and an
  `invocation` of `not_started`. When the active routine yields the turn as off-topic,
  the routine yield sink `createAttemptRoutineInput` wires records the engine's report
  on `PreparedSession.routineYield`. `createChatProcessTurnInput` hands it back to
  `processTurn`, which records the `routine_yield` stage without asking the routine
  again when the yield's session and input event match the turn;
  `conversationEngineChatTurn.ts` drops it from the session once `processTurn` answers.
  When activation starts nothing because the message only asked about a routine's
  subject, the same sink records the decline on `PreparedSession.routineDecline`, and
  `processTurn` records it as the `routine_activation` clarification stage (`none`,
  `information_ask`) on the answer's trace.
  The grounded, grounded-miss, direct, and skill-result composers end their prompt with
  `appendRoutineLeadBack` (`shared/infra/prompts/steeringPromptRenderer.ts`) so the reply
  closes by asking for what the pending step still needs. On an agent that hands
  retrieval misses to a person, `retrievalTurnSkill.ts` gives a composed decline no
  lead-back, and the grounded prompt adds `chat/routine-lead-back-decline-handoff.md`
  so a `no_support` answer leaves it out.
- `contracts/interruption.ts`: `ReplyInterruptionMarker`, the port a channel calls
  when its caller spoke over a stored assistant reply, with the reply's id and
  `heardCharacterCount` / `spokenCharacterCount` in spoken characters.
  `MessageRepository.markReplyInterrupted` implements it: it merges
  `interruption: { heardCharacterCount, spokenCharacterCount, recordedAt }` into
  the message's `metadata_json`, keeps the first marker on a reply whole (a
  later mark changes neither the counts nor `recordedAt`), and resolves false,
  leaving the message alone, when it is not an assistant reply of that
  conversation. `MessageRecord.interruption` reads it back on assistant rows,
  and `chatHistoryService.ts` puts it on the reply as `interruption` (the counts
  only) on detail, turn and tail reads, public reads included. The dashboard
  tail (`redeliverMarkedReplies`) also returns a reply at or before its
  cursor once it is marked, by an interruption or by `speech.spokenAt` or
  `speech.skippedAt` below:
  the cursor carries the newest delivered marker's time as `markedAt`, so each
  marker arrives once, and the pane merges by id. The public tail and the
  calling-agent update reader never re-deliver. The voice channel's
  composition is the caller.
- `contracts/voiceTurnFacts.ts`: `VoiceTurnFactsRecorder`, the port the voice
  channel calls once a turn has ended, with the stored reply's id and the turn's
  facts (`firstSpeechMs`, `bridged`, `turnLimitReached`, `outcome`), timings and
  closed values only. `MessageRepository.recordVoiceTurnFacts` implements it: it
  merges the contract's fields with `recordedAt` into `metadata_json.voice`
  (`VOICE_TURN_FACTS_METADATA_KEY`), keeps the first facts on a reply whole, and
  resolves false, leaving the message alone, when it is not an assistant reply of
  that conversation. Chat reads none of it back; the quality stats count it, and
  the block moves no tail cursor.
- `contracts/operatorReplySpeech.ts`: a teammate's reply on a conversation
  whose caller hears replies (`repliesAreSpoken`: the voice channel
  context) waits for the caller's next turn. `OperatorReplyService.write`
  (handoff) stores it with `speech: { state: "pending" }`
  (`MessageRepository.create`'s `pendingSpeech`). One port serves the voice
  channel, on `MessageRepository`: `OperatorReplySpeechClaims`.
  `ChatSessionPreparer` reads the same predicate into the retrieval request's
  `spokenReply`, so the grounded answer prompt takes the spoken layout
  (`retrieval/answer-layout-spoken.md`) whatever the question's shape. It
  reads the turn's `clientContextCapabilities["reply.markdown"]` into the
  request's `markdownTables` the same way: a channel that shows a table's pipes
  as text declares `{ tables: false }`, and a procedure then gives its table
  rows as lines. Only connectors declare it (`ConnectorChatPort.answer` and
  `respond` take `replyMarkdown`; Slack, WhatsApp, and email declare no
  tables), and `ChatService.review` carries it into the review turn; a turn
  that declares nothing draws tables.
  `claimPendingOperatorReplies` claims and reads the conversation's pending
  teammate replies, oldest first, in one UPDATE ... RETURNING (`claimed`,
  with `claimedAt` and `claimTurnId`); `markOperatorRepliesSpoken`,
  `skipOperatorReplies` and `releaseOperatorReplies` turn the replies the
  turn still holds into `{ state: "spoken", spokenAt }`, `skipped` or back to
  `pending`. Each is one conditional UPDATE that resolves the ids it changed,
  so two turns never hold one reply; a claim older than
  `VOICE_BEHAVIOR.operatorReplyClaimExpiryMs` counts as pending. Times are the database clock at
  millisecond precision (the tail cursor's `markedAt` watermark shares this format; the cursor's
  own `createdAt` key carries the database's full microsecond precision instead, so a quiet poll
  never re-matches the row it came from — #1518). `MessageRecord.speech` reads it back on human-authored replies as
  readers see it (a claim is still `pending`), and history puts it on the
  reply as `speech` beside `interruption`; the dashboard tail re-delivers a
  reply once it is spoken or skipped. Ray's `conversation_transcript` carries
  the state as one word. Tests:
  `tests/integration/message-repository.integration.test.ts` and
  `tests/integration/message-repository-tail.test.ts` (both need the
  disposable integration database), `tests/unit/message-source.test.ts`,
  `tests/unit/chat-history-service.test.ts`,
  `tests/unit/message-repository-tail-cursor.test.ts`.
- `contracts/replyBlocks.ts` and `services/replyBlocks/`: reply blocks, the
  structured parts of a reply a client renders beside its text (the types are
  `ReplyBlock` in `@radioso/conversation-contract`). A client declares the kinds it
  renders in `clientContextCapabilities["reply.blocks"]`; the preparer keeps that
  on the session as `replyBlocks`. On a grounded answer of an agent with
  `replyCardsEnabled` on, whose evidence carries a stored image (never a site
  banner: retrieval's `evidenceImages.ts` leaves out a primary more than five
  documents share), `ReplyBlockTurnFactory.forTurn` gives the turn a ledger of the
  images under per-turn handles (`turnImageLedger.ts`), the Result images section
  of the prompt, and the `present` field (`presentHead.ts`), which the composer
  merges ahead of `answer` with `mergeAnswerSchemaExtensions`, so the model picks
  the pictures before it writes the answer: a short lead when they show several
  items it would otherwise list, the answer it would write anyway when they
  illustrate it. It picks any picture that shows what the answer is about,
  asked for or not. Without the setting,
  the capability, or a stored image, nothing is read and the prompt and schema
  are what they would be without reply blocks (`tests/fixtures/reply-blocks/`
  holds the golden). `replyBlockBuilder.ts` builds the block from the handles the
  model picked and nothing else it wrote: an unknown handle, a picture from a
  Result the envelope's `claims` do not cite, and a main picture when the head's
  `subject` says the request is about a policy or a procedure, are dropped, titles and
  links come from the content, and the layout follows from the images' roles. The
  block is stored on the assistant message (`metadata.blocks`) with image ids;
  `ReplyImageUrls`, which composition builds on the public backend address, turns
  them into `src` and `srcSet` whenever the block is presented: the reply, the
  `block` SSE events before `done`, and history (`historyMessageFields.ts`).
- Cards from a skill's result (`services/replyBlocks/toolRecords.ts`,
  `recordPresentHead.ts`, `recordBlockBuilder.ts`, `skillResultReplyBlocks.ts`,
  `presentReplyEnvelope.ts`): the skill-result renderer
  (`skillResultTurnRenderer.ts`) asks `SkillResultReplyBlocks.offerFor` for an
  offer, which opens only where `skillResultCardsFor` (`skillResultCardsGate.ts`,
  the one gate for skill-result cards: the agent's `replyCardsEnabled` switch and
  the client's declared capability) does and the outputs hold records
  (`ToolRecordLedger`: every array of objects, or the outputs themselves). The
  offer carries the records as findings under handles `r1..rN`, a `present` head
  of handles and JSON Pointers, and the composer asks for the `{present, answer}`
  envelope, streaming `answer` alone. The block builder reads every card value
  from the record the model named, cuts text by UTF-16 length, drops an address
  whose normalized form outgrows the stored limit, checks the block against the
  stored schema, keeps a server-only `origin`, and lists the pictures to copy as
  `toolImages`, which the turn's persistence hands to the `toolImages` module.
  When the model named cards none of which could be built, a non-streamed reply
  is written again from the records without handles or cards; a streamed one
  logs `chat.skill_result.cards_lost`. Without the gate, or without records, the
  prompt and options are what they would be without cards
  (`tests/fixtures/reply-blocks/skill-result-without-present.json`), and
  `hasRenderableResult` (`agentSkillTurnSkillProvider.ts`) leaves a records-only
  result as `empty_answer`, as it always was.
  A routine step that answers from evidence crosses the engine as a
  `RenderableTurn`: `routineGroundedAnswerRenderer.ts` sends the presented blocks
  as `blocks` and the stored form as `metadata.storedReplyBlocks`, and
  `presentRoutineRenderableAnswer` restores both: the stored form reads back
  through `storedReplyBlockSchema` and pairs with `blocks` by position, and a
  mismatch drops both forms with a warning that carries ids only. The cards'
  pictures ride as `metadata.storedToolImages`, kept only for images the stored
  cards show.
- A routine step that shows a skill step's results (#1763,
  `services/routines/routinePresentingStepRenderer.ts`): a `chat` step with
  `present: {from, selection, slot?}` is written host-side, ahead of the grounded
  renderer, on the turn the source step staged a completed result with records
  (the staged `skill_result` whose `metadata.stepId` is `from`). It runs the
  skill-result renderer (`RoutinePresentingSteps`, wired from the turn
  runtime into the assembly and the approval resume) with
  `TurnRenderContext.presentBinding`: the offer opens through the same gate, the
  block takes the step's `selection` and the `routine_step` origin (`{skillName,
  routineId, stepId, executionId?, slot?}`), and a card a pick fills a slot with
  keeps the record's top-level scalars as server-only `fields`. With the gate shut,
  the offer is a listing (`chat/skill-result-list-records.md`): the reply lists the
  records it presents as a numbered list, and the head's block is kept, unpresented,
  as `metadata.listedItems` (`selection: "none"`). Otherwise it returns null and the
  step's own reply is written. Each turn counts `routine_present_total{outcome}`
  (`cards`, `text`, `no_stage`, `source_failed`, `empty`), reported once the reply
  is known, and the span attribute `chat.routine.present_outcome`.
- What a routine step showed (`services/replyBlocks/routinePresentation.ts`): the
  newest assistant message with a routine-step block, cards or listed records, is
  the step's latest presentation; `conversationProcessTurnInput.ts` hands it to the
  engine as `inputEvent.shownItems`, which picks and typed answers resolve against.
- A visitor picking a card (`services/replyBlocks/itemSelection.ts`,
  `itemSelectionTurn.ts`, `selectedItemText.ts`): the evidence `present` head
  carries a `selection` enum (`none` unless the model says `single`), and a
  `single` block gives each item a `select` action. A skill's cards outside a
  routine are always `none`: a pick in conversation reaches retrieval, never the
  skill, so picking records belongs to routines. A pick arrives as
  `inputMetadata.method = "item_select"` with `selection: {messageId, blockId,
  itemKey}`. `AssistantChatService` hands it to `ItemSelectionTurns.claim` before
  anything else: it reaches the conversation as the turn would
  (`turnConversation.ts`, shared with the preparer), reads the item from the
  block stored on that assistant message (an evidence item keeps its server-only
  `document`; a block with an `origin` is picked only when it is a routine
  step's that binds a slot), refuses anything else
  with `400 item_selection_invalid` and another card from a message already
  picked from with `409 item_already_selected`
  (`MessageRepository.hasOtherItemSelectionFrom`; the same card again is a
  retry), and runs the turn on the card's title, else its picture's alt, else
  its key, as the chat sends. The item rides the session as `itemSelection`, and
  `ChatAnswerSupport.buildContextBlock` renders it as one `<selected_item>` block
  (`prompts/chat/selected-item.md`). A pick turn bypasses the fused planner
  (`item_selection`), and `responseLanguageEvidence.ts` judges its reply language
  on the visitor's last written message, never the title. A routine step's pick
  also reaches the engine as `inputEvent.itemSelection` (`routineItemSelectionOf`,
  added in `conversationProcessTurnInput.ts`), which fills the step's `item` slot
  while the run waits on it. Metrics:
  `reply_item_selection_total{outcome}`; analytics: `chat.item_selected` with ids
  only, once the visitor's message is stored. Tests:
  `tests/unit/chat/replyBlocks/item-selection.test.ts`,
  `tests/unit/chat/response-language-evidence.test.ts`,
  `tests/contract/chat-item-selection.contract.test.ts`,
  `tests/integration/item-selection.integration.test.ts`. A channel adapter
  reaches the same claim through `ChatDoorPickTurnPort` (contracts), which
  `AssistantChatService` implements; the connector host runs a WhatsApp tap
  through it and reads `ITEM_SELECTION_REFUSAL_CODES` to refuse a pick the claim
  refuses, as the web chat does, so no turn runs on it. Test Chat keeps no message
  rows: `TrustedTestExecutionRunnerAdapter` returns what the reply's message would
  store of its blocks (`replyBlocks/messageReplyBlocks.ts`, shared with
  `chatTurnLifecycle.ts`) as the result's `messageMetadata`, reads it back as each
  answer's `metadata` in the replayed history, so `shownItems` reaches the engine as
  in live chat, and reads a Test Chat pick with `readItemSelection` from the answer
  on that side that showed the card, handing the item to the replay as
  `itemSelection`; a side that never showed it runs the card's title as typed.
- Reply picture readiness (`services/replyBlocks/replyPictureReadiness.ts`): for a
  channel whose provider fetches a card's picture by its address when the cards
  are sent, it reads the picture ids from the reply's stored blocks and asks the
  reply image lookup for each until all are stored or the time runs out; asking
  copies a waiting skill picture on demand. Wired in
  `app/composition/connectorChat.ts` as the connector port's
  `awaitReplyPictures`. Tests:
  `tests/unit/chat/replyBlocks/reply-picture-readiness.test.ts`.
- Button labels (`services/replyBlocks/presentButtonLabels.ts`): a client with no
  copy of its own for buttons declares `reply.blocks.item_list.buttonLabels`, in
  process only (the request schemas drop it; the WhatsApp connector declares it).
  Both `present` heads then also ask for `selectLabel` and `openLabel` (1 to 20
  characters, `prompts/chat/present-button-labels.md` appended to the head's
  prompt section), and the presented block carries the usable ones as
  `buttonLabels`; the stored block never does. Without the declaration the heads,
  their prompts and the presented blocks are unchanged. Tests:
  `tests/unit/chat/replyBlocks/present-button-labels.test.ts`.
- `composition.ts`: chat module wiring used by application composition.
- `services/conversationIngestService.ts` (`ConversationIngestPort` in `contracts/`):
  records a customer message without running a turn, for a channel that decides
  later whether one runs. The caller allocates the conversation and message ids,
  so a retry records nothing twice; the conversation, the message, and a handoff
  through `ConversationOwnershipService.requestHumanOwnership` commit in one
  `ConversationIngestUnitOfWork` (bound in `app/composition/conversationIngest.ts`).
  It reserves no usage. `ConnectorChatPort.ingest` delegates to it.
- `ChatService.review` (`types/chatReview.ts`, `services/reviewDraft.ts`): runs a
  `review` turn on a recorded customer message and returns `draft`, `no_draft`, or
  `human_owned` with the turn's facts, instead of persisting a reply. The preparer
  loads the message scoped to its conversation and workspace and reads only
  `historyWindow.maxMessages` earlier messages. The turn starts and resumes no
  routine, suppresses every skill effect, drops actions, and reports a hand-off
  without applying it; the lifecycle's `draft` completion commits only a
  `chat.answer` audit event keyed on `requestMessageId` and `turnId`. Review
  audits, successful or failed, keep to the allowlist in
  `services/reviewTurnAudit.ts` (ids, outcome codes, counts, an error code) and
  never carry the draft, the customer's words, queries, or traces (FR-045). The
  directive firing memory advance the turn would have committed rides with the
  draft (`deferredDirectiveTransitionOf`); `reviewedDraftWriter` writes an
  unchanged publication's reply row and applies that advance once, so edited,
  discarded, and superseded drafts never consume it. The draft's
  `presentation.metadata.responseLanguageTag` carries the language the turn
  answered in; `replyLanguageTagOf` (exported from `composition.ts`) reads it back
  so the email channel picks the privacy notice in the reply's language. The preparer applies the
  answered message's `(created_at, id)` boundary in the history query, before the
  window's limit. Usage is reserved as a reply on the conversation's channel.
  The draft is `@radioso/conversation-contract`'s `ReplyDraft`, which a
  connector and a held reply receive as the turn wrote it;
  `ConnectorChatPort.respond` maps the turn's facts to the contract's
  `ReviewTurnFacts` through `connectors/services/connectorTurnFacts.ts`.
- `llmAdapters.ts`: LLM-provider registration for chat.
- `retrievalSupport.ts`: narrow helpers used by retrieval answer assembly.

Production code outside this module should prefer these entry points over direct
imports from `services/`.

## Read First

- `services/assistantChatService.ts`: assistant chat orchestration. A send with
  `imageIds` goes through `services/visitorImageTurn.ts`: the door claims the
  photos for `imageOwner` through the `visitorImages` module's
  `VisitorImageTurnInput` port, runs the turn on the typed text followed by one
  `<attached_photo>` block per reading, and records `inputMetadata.imageInput`.
  It passes `onUserMessageStored` with the turn; `services/turnUserMessage.ts`
  calls it right after the preparer stores the user message, and the door binds
  the claim to that message id then. A turn that ends without storing one
  releases the claim. Chat never touches image storage or the reading call.
- `services/chatService.ts`: core chat service behavior.
- `services/chatSessionPreparer.ts`: session setup for chat turns.
- `services/chatTurnLifecycle.ts`: turn lifecycle and persistence flow.
- `services/conversationTurnRegistry.ts`: the per-conversation turn lease
  contract, a turn's interruption state and latches (`ConversationTurnState`),
  and the in-memory registry tests use.
- `services/crossInstanceConversationTurnRegistry.ts`: the registry production
  runs, coordinating a conversation's turns across instances through a lease
  store and notices; `infra/postgresConversationTurnLeases.ts` implements both on
  Postgres (migration 262).
- `services/publicConversationEventBus.ts`: the port visitor event streams and
  the converse update waiter subscribe through (`message.created` with ids only,
  plus `onEventsMissed`), and the in-process fan-out.
  `services/crossInstancePublicConversationEventBus.ts` is the bus production
  runs (`app/composition/publicConversationEvents.ts`): it delivers to this
  process's subscribers as it publishes, relays to the other instances through
  `infra/postgresPublicConversationEventRelay.ts` (`pg_notify` on
  `radioso_public_conversation_events`), drops its own events coming back, and
  subscribes to the relay while it has subscribers of its own; the process's
  listener stays on the channel until its session closes. `onEventsMissed` runs
  only after a real gap, which the listener reports as `mayHaveMissed`: for the
  subscribers that subscribed before the session's `LISTEN` on the channel took
  effect, and for every subscriber after a reconnect. Joining a session that
  already listens runs nothing, so a converse caller that reads and waits again
  stays parked until an event or its poll tick. The reports after a gap are
  spread over 2 ms per subscriber, up to five seconds, so the re-reads reach the
  database a few at a time. The visitor stream answers with another `ready`,
  which sends the client back to the tail (the client retries a failed tail read
  with backoff), and a parked converse caller re-queries.
  `tests/integration/public-conversation-events.integration.test.ts` runs two
  instances on one database.
- `services/conversationContractMappers.ts` and
  `services/conversationProcessTurnInput.ts`: adapters from prepared chat turns
  into the reusable conversation-engine contracts.
- `services/groundedAnswerPromptComposer.ts`: grounded answer prompt assembly.
- `services/attachedPhotoRules.ts`: the photo rules. `turnCarriesPhotos` reads one
  flag per turn from the user message: its `inputMetadata.imageInput`, or, for a
  message that comes as text alone (an eval case, a replay), the structural
  `turnTextCarriesPhotos` from `visitorImages`. `attachedPhotoRules` renders
  `prompts/chat/attached-photos.md` with the second part of the reply each path
  writes (`attached-photos-grounded.md`, `-decline.md`, `-reply.md`). Only a photo
  turn gets them: the grounded answer after its standing blocks and before
  steering, outside the reusable prefix; the focused decline
  (`fallbackReplyComposer.ts`, `photosAttached` on `FallbackReplyInput`) after its
  rules; the direct and skill-result replies (`assistantReplyPromptBuilder.ts`)
  after the question. Every other turn's prompt is unchanged. A grounded photo miss
  that names a Result commits `answer`; one that names none commits an uncited
  `no_support` decline, so the hand-off on a miss applies. A decline whose body cites
  a Result anyway is still that decline, shown without the citation (see Grounded
  retrieval answers). Tests:
  `tests/unit/chat/attached-photo-rules.test.ts`,
  `tests/unit/grounded-answer-prompt-contract.test.ts`,
  `tests/unit/eval-suite/photo-turn-cases.test.ts`.

## Common Change Paths

- Streaming: `services/chatService.ts`, `contracts/streamEvents.ts`, frontend
  chat stream adapters. The engine reports semantic progress through a neutral
  port; `conversationEngineChatTurn.ts` queues those reports with deltas and maps
  them to the public `interpreting | searching | composing` stages. A renderer's
  optional `stream` method owns live, validated delivery and returns a
  `TurnStreamResult` (`turnOutcome.ts`) carrying the final presentation plus how
  the host should source question suggestions. Renderers without a live stream
  are rendered once and replayed through the shared Unicode-safe chunk iterator.
  The conversation engine is the only
  turn path (`ChatService` requires it), so `processTurnStream` drives terminal
  selection, dispatch, streaming composition, final event append, and trace
  assembly. Chat still owns Radioso presentation, suggestions, persistence, billing,
  and HTTP stream events, and never pushes retrieval-specific policy into the
  reusable engine. A request that sets `reportResponseLanguage` (the voice
  channel's) also gets one `language` event once the turn has read its response
  language, ahead of the answer's first chunk: `services/turnLanguageReport.ts`
  observes the lazy response-language promise without starting it and reports
  the plan's `responseLanguageTag` as soon as the first consumer reads it; the
  HTTP presenters drop the event.
- Grounded retrieval answers: `groundedAnswerEnvelope.ts` defines the v2 JSON
  schema and retains the older sentinel parser for compatibility. First-party
  OpenAI and Gemini use native JSON-schema output; Claude uses an equivalent forced
  schema tool. OpenAI-compatible endpoints keep the schema-oriented prompt but do
  not receive an API-level strict-format parameter because arbitrary compatible
  backends do not share that capability. The incremental envelope reader emits
  only the decoded `answer` field, so claims and follow-up suggestions never enter
  visible streaming text. The envelope stays capability-neutral: a caller may merge
  a strict schema extension into the response format and the reader buffers any
  fields it does not interpret as opaque `extras` (like suggestions, never in
  visible text). An extension's `beforeAnswer` fields land between the verdict
  head and `answer`, so the model writes them first. Directive adherence rides
  that seam — the shared `shared/domain/directiveAdherence.ts` probe owns the
  schema fragment (an `adherencePlan` commitment per rule before `answer`, an
  `adherence` grade per rule after it) and resolves the raw `extras` back to
  directive display names, so the envelope never learns directive vocabulary and
  any composer can carry it. Resolved commitments and grades, and the rules left
  ungraded, appear on the operator-facing compose trace output; the
  `chat_directive_adherence_verdicts_total` counter counts rules per verdict.
  `chatTurnLifecycle.ts` writes the directives graded applicable and unsatisfied
  to the assistant message's `unmetDirectives` metadata, which Quality's
  `unmet_directives` signal reads.
  A side channel may also ask for a review of the finished answer
  (`reviewFor` on `shared/domain/answerSideChannel.ts`). Directive adherence asks
  for one when one of the agent's own directives types its commitment
  `withhold` or `withhold_and_include` (#1959); application directives never
  do.
  `answerReviewGate.ts` decides once per answer from the fields before `answer`:
  with no review, the answer streams and ships with no further model call; with
  one, nothing streams, the finished answer is checked under the `answer_review`
  usage operation, and a broken commitment regenerates it once with the same
  prompt plus the review's instruction. The regeneration keeps the first
  draft's `coverage`, `requestFocus`, and `outcome`, so a rewrite cannot turn an
  answered turn into a decline; it is checked and ships, delivered whole. A
  regeneration that errors or comes back empty ships the first draft as
  `regeneration_failed`. `offeredText` on the gate reports whether any answer
  text reached the client, which the citation hold and the unsupported-draft
  check read. The outcome (`kept`, `regenerated_kept`, `regenerated_broken`,
  `regeneration_failed`, `check_failed`, `regenerated_check_failed`) rides the
  assistant metadata and compose trace output as `withholdCheck`, the
  `chat_directive_withhold_checks_total` counter and
  `chat_directive_withhold_check_duration_ms` histogram by outcome, and the
  `directive.withhold_check.outcome` span attribute; a shipped withholding the
  check found broken joins `unmetDirectives`.
  `groundingAssertions.ts` structurally computes
  `grounded | degraded | no_support`, and `retrievalTurnSkill.ts` performs one
  semantic answer generation on compliant paths, plus the check and at most one
  regeneration when the answer would state something an agent directive withholds. The body's assertions earn
  `grounded`; `no_support` is the decline the head committed
  (`committedDeclineOutcome`, the head reading `blankDeclineCommitment` and the
  coverage report share), whatever the body adds after it. A decline is presented as
  one: `ChatAnswerPresenter.presentRetrievalDeclineAnswer` strips its anchors and
  gives it no citations or suggestions, so a decline that cites a Result anyway keeps
  its decline reason and the hand-off on a miss. Nothing is re-asked: a committed
  decline streams live, past the citation gate. On the streamed path the head the turn
  acted on stands even when the tail after it does not parse (a reply cut off at the
  token limit): `GroundedAnswerHeadReader.completedWithHead` gives the finished
  envelope that head. A decline whose text cites a Result in range is counted as
  `chat_grounding_assertion_outcomes_total{verdict="no_support",reason="cited_decline"}`
  ahead of any protocol fault (`protocol` still says how the envelope parsed), and one
  that planned suggestions as `reason="invalid_no_support"`. The eval replay
  runner (`modules/eval/services/retrievalPipelineEvalRunner.ts`) presents a decline
  the same way.
- Decline classification: a declined turn also carries *why* it declined
  (`TurnDeclineReason` in `assistantTurnOutcomeTypes.ts`). `content_gap` keeps the
  turn on `retrieval.answer:no_context`; `out_of_scope` moves it to
  `retrieval.answer:out_of_scope`, an outcome the catalog leaves without a
  `groundedAnswer` flag so it scores on neither side of the grounded rate.
  `generation_unavailable` records missing model configuration, provider failure,
  or an unusable generated decline as `retrieval.answer:unavailable` with failed
  status, also outside the grounding-gap population. The
  content-vs-scope classification is only ever a model-returned enum, never a
  keyword test: the grounded envelope adds an `out_of_scope` outcome value, and
  `fallbackReplyComposer.composeNoContext` returns `{text, declineReason}` from a
  strict JSON schema. Bare model prose without a classification stays the
  conservative `content_gap`; paths where no usable model judgement exists use
  `generation_unavailable`. Direct-answer fallbacks preserve the direct skill
  identity instead of borrowing a retrieval outcome. Every `no_support`
  presentation must supply a typed decline reason, either directly on the verdict
  or through its grounding summary; `ChatAnswerPresenter` rejects the call when
  neither is present. A grounded envelope whose valid v2 head commits `no_support`
  or `out_of_scope` but leaves `answer` empty or whitespace-only is answered with the
  focused decline that commitment promised (usage attempt `blank_decline` /
  `stream_blank_decline`, counted as
  `chat_grounding_assertion_outcomes_total{reason="blank_decline"}`, whose `photo_turn`
  label, like every count of that counter, says whether the turn carried a photo); on the
  page-context paths the no-page decline words it (usage attempt `grounded_miss` /
  `stream_grounded_miss`, counted the same way). Either decline keeps the reason the
  head committed (`out_of_scope` stays out of scope; `no_support` is a content gap):
  the grounded-miss composer only words it, unless it cannot generate at all
  (`generation_unavailable`). The streamed paths hold leading
  whitespace until text follows it, so a blank decline streams nothing ahead of the
  composed one. The head is valid when its three fields are
  (`headOfCompletedEnvelope`), whatever became of `claims` or `suggestions` after
  it, and the non-streamed coverage report reads it the same way. A blank
  commitment relies on those fields preceding `answer`, as the prompt instructs:
  the streamed coverage report reads the head only from fields that come before
  it. An empty `answer` commitment, or a decline outcome on a head that did not
  parse, still fails the turn with `BlankChatAnswerError`. `chatService`'s
  retrieval-miss handoff and the Slack gap escalation both key off the outcome and
  therefore escalate only content gaps, leaving out-of-scope and unavailable
  declines alone. A valid in-range `[[n]]`
  assertion opens the stream gate; `[[?]]`, malformed, and anchor-free output
  stays held until the computed final presentation is available. The gate retains
  at most 4,096 Unicode code points. Reaching that cap aborts the candidate and
  returns the focused decline; elapsed time never closes the gate. When retrieved
  contexts exist, a valid `outcome=answer` result without a valid sourced assertion
  is discarded and rewritten through the focused decline path. Lexical overlap
  never satisfies this delivery guard. A turn whose page read admits the page as
  evidence (`admitsPageEvidence` in `services/pageRead/pageReadSessionOutcome.ts`)
  is exempt because that page is an admitted source outside the citation index: any
  captured read but a routine's `context` request downgraded to `metadata`. That read
  admits nothing, so its grounded replies keep the guard and the citation hold, and it
  stages the identity alone (`capturedPageContext`); a read that names `metadata` stages
  what the request carried. The preparer, the composer, and
  retrieval-sense suppression all read these two helpers. Malformed results remain
  visible with a computed `degraded` verdict, while partial answers with at least one
  valid assertion remain visible and degraded.
  Raw envelope JSON is never emitted or persisted.
- Recorded action results (#2045): what a skill returned and the turn's reply told
  the visitor, such as a ticket number, is evidence for later answers; the agent's
  earlier replies are not. `shared/domain/recordedActionResult.ts` owns the rule: a
  string or number the reply states whole and verbatim, 4 to 200 characters, not a
  plain word, five per reply. A value is matched by structure alone, so the rule
  reads no language. The routine turn's dispatcher is wrapped by
  `modules/routines/routineActionResults.ts`, which leaves out echoes (a value that
  already stands in a slot or in the step's arguments) and whatever carries a
  sensitive slot's value, in the output's value or in a name on the path to it. It
  hands the rest to chat through `ChatRoutineTurnReporter.actionResults`; a bound
  skill's come with its presentation (`skillResultTurnRenderer.ts`), less echoes of
  the turn input it ran on. A result carries its output's name when that is a name a
  schema gives. One with a space or a dot, one that reads as data, such as an account
  number an object is keyed by, and one that is itself a value the skill was given are
  left out, and the result keeps its value.
  `services/actionResults/turnActionResults.ts` keeps the stated ones and
  `completeAssistantTurn` commits them with the reply in `messages.action_results`,
  so deletion, consent withholding and the data subject export reach them there.
  `MessageRecord` does not carry the column, so no history read or public API
  returns it. `services/actionResults/earlierActionResults.ts` gives the grounded
  answer the ten newest through the `EarlierActionResultStore` port; Test Chat and
  eval replay, which store no message row, keep them in the message's metadata under
  `recordedActionResults`. `services/actionResults/answerEvidence.ts` numbers them on
  from the documents, so with N documents they are Results N+1 onwards
  (`prompts/chat/recorded-action-results.md`), cited with the same anchors, and the
  gate and the grounding summary count them in. They have no source to show:
  `documentAnchorsOnly` takes their anchors out before presentation, so no citation,
  segment, or suggestion reads one as a document. A turn that retrieved nothing asks
  the model when there are recorded results. With page or visitor context it streams
  as a page answer does, and the model's verdict decides its coverage, where the same
  turn without a recorded result reports the deterministic `unanswered`. Without that
  context `services/actionResults/recordedResultsAnswer.ts` runs the turn on either
  transport: the draft is written whole, and only a `valid_v2` answer that cites a
  recorded result and states its value ships. Coverage is reported once that is
  decided: the model's verdict for an answer that ships, the deterministic
  `unanswered` for any other draft, so a routine that starts on an unanswered question
  is offered the turn before a decline is written. A failed read logs
  `chat.earlier_action_results.read_failed` and answers without them; the span
  attribute `chat.earlier_action_results.count` says how many a turn had.
  Focused tests: `tests/unit/recorded-action-results`,
  `tests/integration/earlier-action-results.integration.test.ts`,
  `tests/integration/earlier-action-result-chat.integration.test.ts`.
- Coverage verdict head (#1260): the grounded envelope's `coverage`,
  `requestFocus`, and `outcome` fields precede `answer` in schema order, so the
  model commits to its coverage verdict before writing any answer text.
  `groundedAnswerHeadReader.ts` resolves that head from partial JSON chunks —
  `pending` while streaming, `parsed` once all three fields are complete and
  valid, `invalid` the moment `answer` opens without them or the response is
  not a JSON object at all (the free-text sentinel-parser path).
  `retrievalTurnSkill.ts` calls the engine's coverage verdict sink exactly
  once, with either the parsed head or the zero-evidence branch's
  deterministic `unanswered / insufficient_evidence` verdict, and waits for
  `proceed` or `yield_turn` before releasing any text; on `yield_turn` the
  stream aborts through the same mechanism the grounding gate's `bound`
  decision uses, with nothing released. `answerCoverageFromHead.ts` maps a
  parsed head, an invalid head, or the deterministic branch to the assessment
  shape `llmAnswerCoverageProducer.ts` also produces, tagged with a `producer`
  (`answer_head`, `deterministic`, or `assessor`). `answerCoverageHeadRecorder.ts`
  persists that assessment and its reaction trace with the same
  `findByRequestMessageId` idempotency; draft test chat and eval replay get
  the unwrapped sink, so the head still gates directive and routine behavior
  but nothing is written. `answerCoverageShadowAssessor.ts` runs
  `llmAnswerCoverageProducer.ts` concurrently with compose, off the critical
  path, for a measurement window
  (`ANSWER_COVERAGE_SHADOW_ASSESSOR_ENABLED`, default off); it never
  influences the turn and only records agreement between the head and shadow
  classifications. The engine side of the port — directive applicability from
  the head, coverage routine candidate evaluation and ranked activation,
  reaction recording — lives in
  `packages/conversation-engine/src/coverageVerdictSink.ts`, invoked from
  inside the skill's stream rather than before it. The citation gate
  (`requiresIndexedSourceGate`) reads the resolved `citationHoldEnabled`
  setting: off, an `answer` commitment releases as soon as the head parses
  instead of waiting for a citation, while a `no_support` or `out_of_scope`
  commitment always bypasses the gate regardless of the setting. Tests:
  `tests/unit/grounded-answer-head-reader.test.ts`,
  `tests/unit/retrieval-answer-coverage-verdict.test.ts`,
  `tests/unit/chat/answerCoverageHeadRecorder.test.ts`,
  `tests/unit/chat/answerCoverageShadowAssessor.test.ts`. See
  `specs/1260-coverage-verdict-in-answer-head/`.
- Citations: `citationAnchorParser.ts`, `citationAnchorSanitizer.ts`,
  `answerPresentationService.ts`, and `chatAnswerPresenter.ts`. Citations come
  only from explicit valid `[[n]]` assertions. The model sometimes writes the
  unsupported-claim marker with single brackets; `[?]` is read as `[[?]]` where
  model answer text enters each consumer, through
  `canonicalizeUnsourcedMarkers` (`unsourcedMarkerCanonicalization.ts`):
  `parseInlineAssertionGroups` for grounding, `AnswerPresentationService.normalize`
  before anchor grouping, the streaming `CitationAnchorSanitizer`, and the decline
  composer in `fallbackReplyComposer.ts`. From there the `[[?]]` handling applies
  unchanged. `[?]` inside an inline code span on the same line stays, and a
  single-bracket number (`[n]`) is never touched. `citationAnchorSyntax.ts` is
  the one grammar for what counts as anchor syntax: a `[[…]]` span up to
  `CITATION_ANCHOR_MAX_LENGTH` (64 characters, with no bracket, line break, or
  backtick inside), an under-closed `[[?]`/`[[12]`, and an anchor the answer ends
  inside (`[[`, `[[12`). Anything else, a longer span, a `[[` that never closes,
  a stray `]]`, is literal text and stays. Anchor grouping and
  `stripResidualCitationSyntax` (`citationAnchorParser.ts`), the decline composer,
  and the streaming `CitationAnchorSanitizer` all read through it, so the
  streamed text, joined, equals `done.answer` however the provider chunks it
  (`tests/unit/citation-anchor-sanitizer.test.ts` checks every split of a
  corpus). The sanitizer holds a trailing `[[` only while it can still become
  anchor syntax within the bound, then releases it as text, `[[` included; at
  the end of the stream `flush()` returns what it still holds, and every caller
  emits it. `implicitCitationDiagnostics.ts`
  records aggregate rollout diagnostics and never attaches citation artifacts or
  changes verdicts and suggestions.
  `citationTextNormalization.ts` owns the punctuation classes for the anchor
  seam. Both are Unicode properties, never script or keyword lists:
  `Terminal_Punctuation` for the spacing rule that runs over arbitrary answer
  text, plus `Pe`/`Pf` for the narrower line-leading strand check. The strand
  check decides whether anchors detached onto their own line (`claim\n\n[[1]].`)
  take their line break with them, in the presentation and in both of the
  sanitizer's cases: anchors and punctuation in one chunk, or split across two.
  Segment boundaries are markdown-safe. Each `AnswerSegment` is rendered through
  its own markdown pass downstream, so `normalizeAnchoredAnswer` runs every
  anchor offset through `shared/text/markdownSplitBoundary.ts` and cuts at the
  nearest offset that divides no construct (fenced code, code spans, emphasis,
  links, images, autolinks, and whole GFM table blocks). The citation marker
  therefore attaches *after* a closing delimiter, and anchors sharing one
  indivisible construct merge into a single boundary. That resolver is pure
  markdown knowledge and never learns what a citation anchor is — the caller
  declares anchor spans through its `ignoredRanges` port. Relocations increment
  the content-free `chat_citation_anchor_split_relocations_total` counter,
  labelled by construct.
  Tests: `tests/unit/answer-presentation.test.ts`,
  `tests/unit/markdown-split-boundary.test.ts`,
  `tests/unit/citation-text-normalization.test.ts`.
- Answer links (#1751): a grounded answer links only to addresses its models were
  sent. `RetrievalAnswerComposer` keeps one `AnswerLinkGuard`
  (`services/answerLinkGuard.ts`) per turn and records each model call's input at
  its call site: a gateway call's system prompt, prompt, and every history message
  (`sendsAnswer`), and a focused decline's prompt (`sendsDecline`, built by the same
  `groundedMissPrompt` the decline composer sends). The Results with their
  `Source:` lines and text, the admitted page, instructions, directives, and the
  conversation reach a model only that way. The guard covers the grounded answer,
  the page-context answer, the focused decline, and a routine step that answers
  from documents through this composer. A link to any
  other address (a made-up site, `#`, a relative path, a page title, the website of
  an email address's domain) becomes its text. An address a renderer links on its
  own is removed outright, because showing an address nobody gave is misinformation
  too: a bare `https://…` or `www.…`, an `<autolink>`, and a `[ref]: url`
  definition (its `[name][ref]` uses stay literal text). The guard reads link text
  that continues over a soft line break, destinations decoded as a renderer reads
  them (backslash escapes, `&#43;`), and the `](destination)` that closes link text
  longer than the 1,000 character bound, whose text stays and whose rejected
  destination is dropped. Both entry points read the answer as
  the visitor does, citation markers already removed, so they apply one grammar to
  the same text and the joined stream equals the finished answer: the stream after
  the `CitationAnchorSanitizer` in `services/streamedAnswerText.ts`, where
  `MarkdownLinkGuardStream` holds a link from its `[` until its destination is
  checked, so an unwrapped link never reaches the client, not even in part; the
  finished answer after `ChatAnswerPresenter`, its text and each of its segments,
  so the stored message, the `done` event, the REST and MCP replies, and the email
  channel carry the guarded text. The pure halves live in `shared/text/`:
  `markdownLinkGuard.ts` knows Markdown link syntax, with every hold bounded, and
  asks a policy about each destination; `givenLinkTargets.ts` builds that policy
  (`givenLinkPolicy`), matching an address in the prompt text across scheme,
  `www.`, host case, trailing slash and punctuation, fragment, percent-encoding,
  and internationalised host forms, and keeping a home page or parent path of a
  given address; `mailto:` and `tel:` count when the address is in the prompt.
  `shared/text/givenPhoneNumbers.ts` reads phone numbers from the prompt as digit
  groups, never joining a date or time to its neighbours, and matches a `tel:`
  that adds or drops a country code (one to three digits, any country) or a trunk
  `0`, only on a number long enough to have a national part. A held link, bare
  address, or backtick resumes where the last chunk ended, so a stream is read
  once, not once per token. The
  standalone retrieval answer (`modules/retrieval/services/retrievalAnswerService.ts`,
  behind `POST /api/v1/retrieval/answer` and its `mcp_grounded_answer` path)
  applies the same two helpers to its presented answer, against its call's system
  prompt, prompt, and history. Each unwrapped link counts
  on `chat_answer_links_unwrapped_total{reason, stream, path}` (`fragment`, `relative`,
  `malformed`, `not_given`), or `retrieval_answer_links_unwrapped_total{reason,
  surface}` for the standalone answer, and a streamed turn's compose stage records
  `unwrappedLinkCount` as a trace metric; no address or answer text is recorded.
  Every other visitor answer runs the same two helpers at the place its text
  leaves a model, against what that call was sent. `AssistantReplyComposer` guards
  the direct reply, the reply written from a skill's result, and their declines,
  whole and streamed, counted with `path` `direct` or `skill_result`. A quick
  reply is not guarded: its planner wording is rejected when it holds an address
  (`plannerQuickReplyTextRejection`), and its authored wording is the operator's
  own text. Every other model text a visitor reads passes
  `LinkGuardedChatGateway` (`services/linkGuardedChatGateway.ts`), which
  composition puts around the chat gateway: a request that sets
  `writesVisitorText` has its completion guarded, whole or streamed, against its
  own input, counted with `path` `visitor_reply`; every other call, such as a
  selector's JSON, passes through. The field is typed on
  `ChatGatewayInput` and on the engine's `ConversationModelRequest`, and is set
  by the routine step reply, the handoff message, the consent re-ask, the slot
  correction replies, the clarifying question's lead-in, and the automatic
  greeting (guarded before it is cached). A new producer of visitor text sets it.
  Text an operator authored (a consent's wording shown as written) never passes
  a model and is never guarded. The operator eval
  runner (`modules/eval/services/retrievalPipelineEvalRunner.ts`) guards its
  generated answer with `AnswerLinkGuard`, so an eval scores the answer a visitor
  reads. `chat_answer_links_unwrapped_total` carries `reason`, `stream`, and
  `path` (`grounded`, `direct`, `skill_result`, `visitor_reply`). A bare email
  address is read as `mailto:` by GFM's rule (not inside a longer word or after a `/`, and not when its last label is only digits, so `react@19.0.0` stays text); a bare address is checked as far as its first
  non-ASCII character when the whole run is rejected and that prefix does not end in `/` (only the address is then removed, not the prose glued to it); the last word of a chunk
  is held until the next, as an `@` may follow it. Tests:
  `tests/unit/shared/markdownLinkGuard.test.ts`,
  `tests/unit/shared/givenLinkTargets.test.ts`,
  `tests/unit/chat/answerLinkGuard.test.ts` (with the stream-equals-answer
  property over random chunkings),
  `tests/unit/chat/visitorAnswerLinkGuard.test.ts`,
  `tests/unit/routine-chat-model-gateway.test.ts`,
  `tests/unit/chat-bootstrap-service.test.ts`,
  `tests/unit/retrieval-answer-link-guard.test.ts`,
  `tests/unit/retrieval/retrievalAnswerLinks.test.ts`.
- Turn interruption: `services/conversationTurnRegistry.ts` coordinates one
  in-flight turn per conversation. `ChatService` cancels a pre-emission turn,
  waits for its cleanup, and latches immediately before assistant persistence or
  the first assistant chunk. The turn's signal reaches the skill renderer on the
  whole (non-streamed) path as on the streamed one, so a superseded turn's pending
  model calls, a composed decline included, are cancelled rather than waited out.
  Production wires `CrossInstanceConversationTurnRegistry`
  (`app/composition/conversationTurnCoordination.ts`), so this holds whichever
  instance runs each turn. Starting a turn is one statement that locks only the
  conversation's `conversation_turn_heads` row, draws the turn id under that lock
  (so a conversation's ids grow in placement order), records its lease in
  `conversation_turn_leases`, and `NOTIFY`s `radioso_conversation_turns`. A turn
  runs once every older turn of its conversation has finished: this process's
  own by completion, other processes' by their lease ending or expiring
  (`aheadOf`, rechecked on each `ended` notice and every second). A newer turn
  supersedes this process's own turn of the conversation inside `start`, before
  any I/O, as the in-memory registry does; a turn another process runs is
  superseded by that process when the announcement arrives, against the turn's
  own latches, so `beginCommit` stays synchronous and wins or loses atomically. A
  latch set before the announcement arrives (about one round trip) stands, and
  the newer turn waits for it. Only the turn right behind a turn decides whether
  it is cut off. Leases are renewed every 10 seconds while live and expire after
  30; expiry is final. A watchdog aborts a turn
  (`ChatTurnLeaseLostError`) two seconds before its lease would expire unless a
  renewal landed, and every checkpoint and latch checks that deadline
  synchronously. Long-expired leases are pruned outside the start statement:
  a bounded `SKIP LOCKED` batch rides on renewals, and a conversation's own after
  a start that saw them. A turn is placed from the id its caller sent, before the
  conversation is read, so no foreign key holds these rows; erasing a conversation
  removes them through `ConversationTurnLeaseEraser` (owner `chat-turns`), and a
  turn still running there loses its lease and aborts. The `LISTEN` connection
  (`shared/infra/postgresNotificationListener.ts`, built in
  `app/server/builders/infra.ts`) is one per process, shared with the public
  conversation event bus, opened with the first subscription and closed after
  the pool's idle timeout. It reconnects after a jittered backoff, and checks the
  idle session with `SELECT 1` every 30 seconds, treating no answer within 10 as
  a drop; TCP keepalive probes start after 10 seconds. Announcements missed
  while it was down are read back
  from `conversation_turn_leases` when it reconnects, retried with backoff while
  turns remain in flight.
  `chat_turn_cancellations_total` carries `scope` (`local`, `cross_instance`) and
  the `lease_lost` reason; `chat_turn_lease_expiry_takeovers_total` counts turns
  that ran past an expired lease. Every registry runs the shared contract in
  `tests/support/conversationTurnRegistryContract.ts`
  (`tests/unit/conversation-turn-registry.test.ts`,
  `tests/integration/conversation-turn-registry.integration.test.ts`, which also
  runs two and three processes on one database). A superseded turn
  is still accountable: `chatTurnLifecycle.recordSupersession` records a
  `chat.answer` audit event with `eventStatus: "cancelled"` (never `"failure"` —
  a user typing a follow-up is not an assistant error) keyed to the turn's
  `userMessageId`, since no assistant message exists yet for it. A
  `latest_input_wins` turn (the voice channel's) can be cancelled even after it
  began emitting, so it carries a commit fence (`latestInputCommitFence`): a
  lease check right before the turn is stored, and, as the storing
  transaction's last step (`AssistantTurnPersistencePort.commitFence`), the
  lease's commit latch (`ConversationTurnLease.beginCommit`). A turn cancelled
  before the latch stores no reply or effects, commits no usage and emits no
  `done`, and one whose reply never reached the client counts as superseded
  before emission. A channel that delivers the reply as it streams can pass a
  `deliveredReply` reader (`DeliveredReplyReader` in `contracts/interruption.ts`;
  the voice channel does): when a newer input cuts the turn off after its reply
  reached the client, `recordSupersession` asks it once, while the lease is
  still held, so the newer turn waits for what follows, and stores the part
  the listener heard as the turn's reply (`cutReplyMessage.ts`: citation
  markers and delimiters the cut left open removed by
  `shared/text/unclosedMarkdownDelimiters.ts`, markdown kept,
  `interruption: { heardCharacterCount, spokenCharacterCount, partial: true }`
  with the channel's counts) through the narrow `CutReplyStore` port: the
  message, the conversation's touch, the cancelled `chat.answer` event
  (`partialReplyStored: true`) and the channel's own audit event of the cut
  (`DeliveredReplyPart.auditEvent`, given the conversation's and message's
  ids) in one transaction. `PostgresAssistantTurnPersistence` implements it;
  a host without a store keeps no part. It then names the reply the turn
  keeps on `cancelled` (`storedReply`: the part, `partial: true`, or a whole
  reply stored before the cut, `partial: false`). The turn's effects, usage, coverage link and
  directive state stay uncommitted, as for any cancelled turn; a part that
  cannot be stored logs `The part of a cut-off reply could not be stored` at
  warn and the event is recorded alone. `completeAssistantTurn` reports the
  stored reply's id to its caller the moment it is stored (`onReplyStored`),
  before any step after the store that could throw, so a turn handled as
  cancelled after its reply was stored never keeps a second, partial one.
  Once latched, no newer turn cancels it
  while its COMMIT runs: a newer input waits for it, and it finishes as usual. The
  waiting message of a human-owned turn is generated on the lease's signal, so
  a newer turn cancels a stalled generation instead of waiting behind it.
- The waiting line of a human-owned turn: `handoffWaitingLine.ts`. What it promises
  (`HandoffFollowUp`) comes from `actions/conversationHandoffFollowUp.ts`, which reads the
  hand-off's queued notice and resolves its route as delivery does, and never reads how that
  delivery went. A Slack escalation channel (`resolveSlackEscalation`) counts as live. Each follow-up has its own `prompts/chat/handoff-waiting-*.md`, so the model
  sees only the one that applies. Tests: `unit/chat/handoff-waiting-line.test.ts`,
  `integration/handoff/handoff-notify-delivery.integration.test.ts`.
- Suggestions and public chat actions: `publicChatActionAdvertiser.ts`,
  `chat-action` tests.
- History: `assistantHistoryService.ts`, `chatHistoryService.ts`,
  `historyItemPresenter.ts`. History list reads take a `sourceScope`
  (`end_user` default | `operator_test` | `all`); the default excludes
  operator-driven test traffic (`shared/domain/conversationSource.ts` —
  `OPERATOR_TEST_SOURCE_CHANNELS` = dashboard test chat + workbench replay + Ray
  agent-turn probe) so an operator's own testing never pollutes Activity,
  Quality, or Needs-Attention. The `operator_test` history scope uses the narrower
  `WORKBENCH_TEST_SOURCE_CHANNELS`, keeping synthetic Ray probes out of reopenable
  workbench history while retaining them for internal traceability.
  The same NULL-safe exclusion lives in `historyItemsRepository`,
  `conversationRepository`, `quality/service.ts`, and `pendingDecisionRepository`.
  `chatHistoryService.getConversation` is shared by the dashboard and the
  public/embed visitor surface; every operator-only fact (`includeOwnership`,
  `includeAgentInternalName`, `includeTurnFailureDebug`, `includeOperatorLabel`)
  is an explicit, default-off option, and `AssistantHistoryService` is the only
  history-route place that turns them on (`dashboardConversationDetailOptions`,
  and the operator tail) — the public routes call
  `chatHistoryService.getConversation` directly and never set them. Ray's
  `conversation_transcript` and `turn_trace` read with the same flags.
  `AssistantHistoryService` also adds the conversation's `attributes`, read
  through context-variables' `ConversationAttributeReader`, and resolves the
  history lists' `attribute` filter there before either list reads; Ray's
  `conversation_transcript` and `conversation_history_search` take the same
  reader from composition (`chat.conversationAttributes`).
  A human-agent reply's `operatorDisplayName` follows one rule on every surface
  that reads it (visitor chat and embed, dashboard, Ray, API), applied in
  `operatorDisplayNameFrom`: the stored `humanAgent.displayName` shows, trimmed,
  unless it holds an email address anywhere in it (`outwardFacingName` from
  `auth/contracts`), whether or not the reply records a `humanAgent.userId`.
  Then it is omitted, and the visitor surface labels the reply "A teammate".
  Operator reads add `operatorLabel` (`includeOperatorLabel`): the replier's
  teammate label (display name, else email) read now through the narrow
  `TeammateLabelReaderPort` (owned by `auth/contracts`) — one batched lookup per
  read, wired in `app/composition/teammateLabelReader.ts` — falling back to the
  signature rule above when the reply names no user or the user is gone. It can be
  an email, so the public presenters also strip it; the calling-agent update reader
  reads the tail with ownership only and never gets it. Operator reads also add the
  conversation's `activity` (`activity: ConversationActivityReadScope`, resolved from
  the caller's permissions at the route edge) through the conversation activity
  module's `ConversationActivityTimelineReader`, labelling the activity's teammates in
  the same lookup as the repliers; the operator tail reads only the activity in the
  window behind its `activityCursor`. The public presenters strip both.
  `PostgresAssistantTurnPersistence` records a turn's `handoff_requested` event in
  the turn's transaction when the handoff changed ownership.
- Routine turns: `ChatTurnAssembly.claimRoutineTurn` runs the routine path up to the
  reply — whether a routine claims the turn, and its `effects` (actions, hand-off,
  operator notice, how the routine ended, and in `hostEffects` what the routine asks chat
  to record with the turn, such as a decision gate) — and its `reply` renders or
  streams the reply, then settles the turn into a `ChatTurnAssemblyRoutineResult`.
  Both routine attempts a message turn makes (before retrieval, and as a coverage
  reaction) ask the provider for the turn through `services/routines/routineTurnRequest.ts`,
  which also hands it the conversation as a routine's consents read it
  (`services/routines/routineConsentTurn.ts`, #1544). The routine's
  `hostEffects.consentEvents` ride the result to `completeAssistantTurn` unread, and
  `PostgresAssistantTurnPersistence` records them in the turn's transaction. The same
  transaction marks the visitor messages `visitorMessageMarks`
  (`services/routines/visitorMessageMarks.ts`) names: those `sensitiveMessageMarks`
  (`services/routines/sensitiveTurnMarker.ts`) names, the earlier ones a step read a covered
  value from included, and, when a routine took the message as a field's value and the reply
  answered nothing (`isRoutineStepReplyTurn`: an applied `routine_resume` or
  `routine_slot_correction` stage, answer outcome `non_retrieval_response`, no assessed
  coverage), its visitor message as a routine step reply (`routineStepReply` in
  `shared/domain/routineStepReply.ts`), which Audience Pulse leaves out of its questions and
  drops the facet of. `backend/scripts/backfillRoutineStepReplies.sql` applies the same rule
  to the `chat.answer` audit trail. After a consent of the conversation was withdrawn while the turn
  ran, withholds the turn's visitor message and reply through the composition-bound
  withholding (`bindConsentMessageWithholding`). A replayed
  turn (Test Chat, eval) records them in its session's own store instead
  (`services/routines/sessionRoutineConsentStore.ts`, the assembly's
  `routineConsentStore`), which Test Chat's continuation carries to the next turn.
  `attemptRoutineTurn` is that claim rendered whole, the path the non-stream turn and
  eval replay take. A claim from an engine without `claimRoutine` comes from a whole
  `attemptRoutine` and reports the same effects. The stream turn — live chat's SSE turn
  (`ChatService.routineReplyFor`) and Test Chat's `WorkbenchReplayRunner.stream`
  (`routineTurnStream`) alike — claims, then asks the one shared helper,
  `services/routines/routineReplyFor.ts`, how the reply reaches the caller;
  that helper's decision comes from `services/routines/routineReplyDelivery.ts`,
  so both surfaces apply the identical rule from the identical inputs. A turn
  that only moves the routine to its next step (a slot question, a re-ask, a step
  instruction, a retrieval-fed grounded step answer) streams its reply as the model writes
  it — `beginTurnEmission` before the first chunk, `observeFirstAnswerChunk("routine", "live")`
  on live chat (`chat_replay_stream_first_answer_chunk_latency_ms` on Test Chat) — then
  checks the turn was not cancelled meanwhile. `ChatService`'s `completeAssistantTurn` saves
  the message and routine state in one transaction, with the values a run that ends saves to
  attributes (`slotSaves` on the captured transition, written by `infra/routineSlotSaveWrites.ts`
  and traced on the routine's stage; Test Chat saves none) and the run's row in the routine run
  history (`routine_runs`, #2031: `runStartSource` on the captured transition, mapped by
  `services/routines/routineRunWrite.ts`); Test Chat's `settleRoutineTurn` commits
  the same routine, clarification, and directive state its non-stream settlement
  (`routineTurn`) does. A turn whose skill step acted outside the
  conversation (`effects.skillsWithExternalEffects`, from the routine skill dispatcher's
  `actsOutsideConversation`, which uses the retrieval module's
  `skillActsOutsideConversation` — the same rule safe-test suppression uses), or that has an
  action, a decision gate, a hand-off, or any routine ending, and a reply that has no
  `stream`, is persisted first and replayed whole (`"committed"`).
  When saving a streamed reply fails, `ChatService` logs the content-free
  `routine_reply_persist_failed_after_stream` (`conversationId`, `routineId`, `stepId`)
  and counts `chat_stream_persist_failures_total{route}`; the routine stays on its step.
  The routine trace stage records `replyDelivery` (`stream` or `whole`) on stream turns,
  Test Chat's `WorkbenchReplayRunner.stream` included; `run()` (eval replay, and a workbench
  replay that only calls `run`) never marks it, same as a live non-SSE turn.
  `services/routines/routineChatModelGateway.ts` gives the routine selector and step
  renderer the turn's model, whole (`complete`) or streamed (`stream`, present only when the
  host gateway has `streamAnswer`, so a claim's `reply.stream` exists only when it can
  stream), each call under its own usage attempt in call order; either way a blank answer
  is retried once under that attempt's `:blank_retry` key, and a stream holds leading
  whitespace so a blank attempt shows nothing. `services/routines/routineGroundedAnswerRenderer.ts`
  decides from the staged retrieval alone whether a step is groundable (`prepare`) and
  writes the grounded answer only when it is rendered or streamed; its stream is the
  retrieval renderer's own, through `TurnOutcomeRendererRegistry.stream`, so the head
  reader and citation gate decide what is shown, a bounded decline arrives as the
  unstreamed remainder, and planned suggestions are expanded as on the whole path.
  `services/routines/pageReadAwareRoutineRunner.ts`
  binds the routine to the page excerpt the turn may read, and commits that capture to
  the session for a turn the routine keeps. When the step the claim renders references
  the page, the commit comes as the reply starts (undone if the reply fails or is
  abandoned), so that step's grounded reply reads the page from the session; for any
  other step it comes once the reply exists, as for a resumed turn. The runner reports what
  it committed (`committedPageRead`), the routine result carries it as `pageRead`, and
  `ChatService` and Test Chat persist the turn from `withCommittedPageRead(session, pageRead)`,
  so a copy of the session made between the claim and the reply's end still records the
  read. A routine asks the
  gate for the page as `context` (`services/pageRead/pageReadDecision.ts`), which the
  gate serves at the richest operation the channel supports.
- Routine endings: `services/routineEndingEffects.ts` is the one place every chat
  path (routine, coverage, rendered; streaming or not; a resume after an approval in
  `services/approvalResumeTurn.ts`) turns the engine's ending report into effects.
  `ProcessTurnResult.handoff` (and the same field on
  `ConversationRoutineDecisionResult`) becomes the ownership change;
  `ProcessTurnResult.operatorNotice` queues `handoff.notify` for a hand-off and
  `completion.notify` for a completion with an operator notice, with the authored
  `notice` text on the payload. A hand-off reported without an `operatorNotice`
  still queues `handoff.notify` with the default text (`operatorNoticeForTurn`),
  and without authored text its payload is the same bytes it always was. A visitor
  stuck past the re-ask limit (`terminalKind: "stuck"` on `handoff`, #1384) is
  never authored and so never carries an `operatorNotice` either, and so always
  takes this same default path — queued with its own reason, `routine_stuck`, so
  it stays distinguishable from an authored hand-off's `routine_handoff`. A
  visitor who declined a consent whose decline choice hands off
  (`terminalKind: "consent_declined"`, #1544) takes the same path with reason
  `routine_consent_declined`, and its notice's headline says so. A
  completion notice never changes ownership and
  creates no Inbox item. `services/operatorNoticeAction.ts` owns the notice payload
  and `ROUTINE_ENDING_NOTICE_ACTIONS`, the table from each *authored* ending kind
  to its own action type, reason code, and notification kind, plus
  `routineEndingNoticeAction`, which resolves any terminal kind — stuck and
  consent_declined included — to the row it queues and delivers through: each
  shares the hand-off row's type and notification kind (never its own registered
  type, which would collide at registration) but keeps its own reason. Both action types dispatch
  through one `RoutineEndingNotifyActionHandler`, registered once per row in
  `app/composition/builtIn/contactRoutineModule.ts`, which resolves the agent and
  routine names, the routine's slot order, and the conversation's entry page at
  delivery, and hands the notice to the `operatorNotifications` sinks. The handler
  routes and looks up by the queued action row's own workspace and conversation
  ids, never by copies of those ids on the payload, since a routine action-step
  payload carries visitor-filled variables under arbitrary keys.
  `includeTurnFailureDebug` attaches a `turnFailure` fact (failed or superseded,
  never both classified as the same) to the user message of a turn that never
  produced an assistant reply — the read-side counterpart to
  `recordSupersession`/`recordFailure`, both of which record `userMessageId`.
  `answerCoverageHistoryProvider.ts` is the authorized read projection for
  persisted coverage assessments and reaction traces. It batches request and
  assessment reads per conversation, preserves absent evaluations as
  `not_evaluated`, and exposes persisted target-message and routine-execution
  identifiers without deriving either from response text.
  An authored hand-off or completion `operatorNotice` can also carry `skillName`,
  naming the notify skill that should deliver it instead of the default contact
  chain. The name rides the outbox row's own `skill_name` column
  (`RoutineActionRequest.skillName` → `ActionHandlerContext.skillName`), the same
  column a routine action step already uses to record which skill fired it —
  never the jsonb payload. `RoutineEndingNotifyActionHandler` forwards it onto
  `OperatorNotificationContext.skillName` for the `operatorNotifications` sinks;
  the email/webhook sink resolves recipients per skill and the Slack sink ignores
  it. `contactSendActionHandler.ts`'s `ConfiguredContactDeliveryResolver.resolveForAgent`
  is the one place that turns a `skillName` (or `null`) into a `RoutedContactDeliveryTarget`,
  reporting `via` — `named_skill`, `contact_human`, `contact_human_off`, `agent_setting`,
  `workspace_owner`, or `none` — so delivery and the read-only destinations API agree on
  where a notice goes. `services/actions/operatorNoticeDestinations.ts`'s
  `OperatorNoticeDestinationsReader` is that read side: it calls `resolveForAgent` once for
  the default destination and once per nameable notify skill, and backs
  `GET /api/v1/agents/{agentId}/operator-notice-destinations` and the Operator MCP
  `operator_notice_destinations` tool. Recipient emails are personal data: the HTTP route
  serves workspace sessions only, and the tool answers the signed-in operator's own Ray or
  Operator MCP client. Neither returns a webhook URL.
  Both senders of operator-facing email (`contactSendActionHandler.ts` and
  `emailWebhookSink.ts`) plan through `operatorNotifications`' `planNotificationEmail`
  and hand the plan to `deliverNotification`, which builds each copy's text and
  idempotency key, sends, records one `notification_deliveries` row per address and one
  for the webhook, by its host and never its URL
  (`NotificationDeliveryRecorderPort`, composed in `app/composition/contactDelivery.ts`),
  and returns whether the notice was delivered, partial or skipped. The sender supplies
  only what its transport owns: the mail kind and the reply-to. When recipient policy
  leaves out every configured address and no webhook is set, the plan sends the notice to
  the workspace's administrators instead (`NotificationAdministratorFallbackPort`, composed
  as `buildNotificationAdministratorFallback`), each copy opening with one line on why it
  came to them. A handler resolves `ActionDispatchOutcome`: `partial` settles the
  outbox row as `partially_dispatched` with the reason in `last_error` (a notice only the
  administrators received is partial), a skip as `skipped`, and `contact.send` with no
  recipient and no webhook is a skip like the operator-notice sink's. Recording and the
  administrators' alert never fail a delivery.
  An authored notice can also carry `replyToSlot`, the key of the email slot replies go
  to. Unlike `skillName` it is content, not routing, so it rides the payload's `notice`
  next to `subject` and `intro` (`operatorNoticeActionPayload`). At delivery
  `routineEndingNotificationFromAction` reads it off the queued row and sets
  `RoutineEndingOperatorNotification.replyTo` to the value collected under that key, when
  it is a non-empty string; nothing else ever chooses a reply-to address. The email/webhook
  sink passes it to `mailer.send` as `replyTo` and posts it as the webhook body's
  `replyTo` (`null` when none); approval emails and the Slack sink carry none.
- Conversation summary: `services/summary/conversationSummaryService.ts` maintains
  a bounded, regenerated-per-update rolling summary per conversation (#866). State
  lives in `conversation_summaries` (`db/repositories/conversationSummaryRepository.ts`,
  PK `session_id` = conversation id, watermark-guarded upsert, TTL) behind the narrow
  `contracts/conversationSummary.ts` `ConversationSummaryStore` port.
  `chatSessionPreparer.ts` loads it at prepare into `PreparedSession.conversationSummary`
  (the approval-resume path shares the same `loadConversationSummaryText` helper, so the
  "no summary" policy cannot drift). `chatTurnLifecycle.ts` hands each turn that records
  bookkeeping a `conversation.summary_refresh` background job
  (`services/summary/conversationSummaryRefreshJob.ts`), which `PostgresAssistantTurnPersistence`
  writes in the turn's own transaction; the worker is woken after commit (by the lifecycle, or by
  the approval decision service once a resumed turn's outer transaction commits), and the reply
  never waits on it. The job is keyed by conversation and level-triggered: a turn that commits
  while a refresh waits is folded into it, and one that commits while a refresh runs makes it run
  once more. The worker's background job runtime runs `ConversationSummaryService.refresh` under
  a 120 s deadline with the job's abort signal passed to the model calls; it is debounced by
  `refreshEveryMessages` so it does not pay an LLM call every turn, and a failed model call or
  save rejects so the job retries (a deliberate skip or a failed title write resolves). The first summary for
  a legacy long conversation uses a capped recent backfill window (`maxInitialBackfillMessages`)
  so one post-deploy turn cannot trigger unbounded sequential model calls. A refresh reads a
  conversation only up to its latest assistant reply, and a message marked as holding a
  sensitive routine value (#1543, `shared/domain/sensitiveTranscript.ts`) reads as withheld, so a
  visitor message whose turn is still running never reaches the summary. Rows FK-cascade
  with their conversation (content, unlike the structural `routine_states`/`directive_states`).
  Injected via
  `services/summary/conversationSummarySection.ts` into five prompts — turn
  interpretation (`conversationTurnInterpreter.ts`), grounded answer
  (`groundedAnswerPromptComposer.ts`), the direct answer and the skill-result answer
  (`assistantReplyPromptBuilder.ts`), plus fused turn planning
  (`turnPlanService.ts`); an absent/empty summary renders nothing.
  Bounds and TTL are composition-owned in `CHAT_BEHAVIOR.conversationSummary`
  (`shared/domain/behaviorConfig.ts`); the prompt is `prompts/chat/conversation-summary.md`.
  Observability is content-free (`conversation_summary_regenerated | _skipped | _generation_failed`);
  the summary text never enters logs, telemetry, or analytics.
  Trace surfacing: `conversationSummaryTracePresenter.ts` `appendConversationSummaryStage`
  adds a `conversation_summary` stage (text + char count + injection sites) to the turn's
  operator activity trace — the debug surface, distinct from logs/analytics — on live turns
  and eval/replay alike (`chatTurnLifecycle.buildTurnTraceForPresentation`,
  `retrievalPipelineEvalRunner.answer`); the stage appears on every turn — `applied`
  with the text when a summary was available, `skipped` (`no_summary_yet`) when none
  exists — so absence is visible rather than ambiguous.
  Workbench replay and eval have summary parity: each answered turn persists the
  pre-answer summary it saw in its assistant message metadata (`conversationSummary`:
  text, or `null` when the summary-aware turn had none), and `evalSnapshotService`
  prefers that per-turn value over the current row for an answered-turn capture (the
  current row is regenerated after the answer, so it can distill it); the current row is
  frozen only for next-turn captures or, for a legacy pre-feature message, when its
  watermark provably predates the replayed turn. `chatSessionPreparer` accepts a
  `preResolvedConversationSummary` option so replay/eval thread that frozen text into
  `PreparedSession.conversationSummary` instead of loading the store. The applied summary
  is also echoed on `WorkbenchReplayResolvedConfig`/`EvalRunResolvedConfig.conversationSummary`
  for live-vs-replay comparison. Replay is hermetic — it never regenerates or persists the summary.
- Previous request's period: the rewrite continuity state each answered turn saves in its
  `chat.answer` audit metadata (`rewriteContinuityState`, built and read back by
  `services/rewriteContinuityState.ts`) carries `requestedDateRange`, the period that turn's own
  rewrite resolved to, so the next turn always reads it as the previous request's. It is absent
  when the request named no period or the turn rewrote nothing (a direct reply, a routine step,
  an approval resume, a skipped or failed rewrite), and a stored value that is not a usable range
  is dropped on read.
  `chatSessionPreparer` loads it into `PreparedSession.priorRewriteContinuityState`, and
  `preparedTurnInterpretationInput` (`conversationTurnInterpreter.ts`) hands it, with the
  agent's skill settings and the summary, to the fused planner and the staged interpreter as
  `priorRequestedDateRange`. `services/priorRequestPeriodSection.ts` renders it after today's
  date in `prompts/chat/turn-planning-request.md` and `prompts/chat/turn-interpretation.md`
  (`prompts/chat/prior-request-period-section.md`), never in the planner's reusable system
  prefix, and renders nothing when there is none. The `requestedDateRange` rule decides what a
  follow-up keeps: one that continues or narrows the earlier request and names no period keeps
  the period the conversation last fixed for that request, which the previous request's period
  shows when that request resolved one; a period it names replaces it, a fresh subject does not
  inherit it, and an open question about what is coming up takes none. Workbench replay and eval
  start from history alone, so there the rule reads the period from the conversation.
- Attribute classification (#1884): beside the summary refresh, `services/turnBackgroundJobs.ts`
  writes a `context.classification` job (owned by `modules/contextClassification`) in the turn's
  commit when the conversation's revision has an enabled `classified` enablement and the turn is a
  visitor's message on an end-user channel. A turn that held a sensitive slot writes it too: its
  commit marks its messages, so that run recomputes, without them, a value an earlier run read
  from them. The job reads the conversation through
  `services/contextClassificationExcerptReader.ts`, chat's implementation of the classifier's
  `ConversationExcerptReader`: the rolling summary and the visitor's latest messages of committed
  turns (`answeredOnly`: none newer than the latest assistant message, so a turn still running is
  not read before it is marked), never one marked as holding a sensitive routine value, nor a
  teammate's. Test Chat
  sides are not stored conversations, so the trusted runner classifies a test turn itself
  (`services/testChatClassification.ts`), once the replayed turn has answered: over the side's
  own transcript, against the values the test holds (its samples count as the operator's), with
  the same classifier and overwrite rule, bounded at `TEST_CHAT_CLASSIFICATION_TIMEOUT_MS` (5 s;
  past it the side keeps its values, `skipped_timeout`). A turn whose routine held a sensitive slot
  (`WorkbenchReplayResult.sensitiveSlotKeys`, the keys live chat marks a turn with) is not
  classified, and its message id joins the continuation's `withheldMessageIds`, which no later run
  reads. The values ride the test's continuation into its next turn, where they resolve as the
  conversation's, and the turn's trace carries every classified attribute as `attributes` (value,
  label and writer, or null), the way `handoffPreview` rides a Test Chat trace.
- Draft a reply without becoming a turn: `services/replyDraftRunner.ts` composes what
  the agent would say next in a live conversation by running the workbench replay over
  that conversation's own transcript, with the last customer message as the query. It is
  the ephemeral effect profile end to end, so the run writes no message, conversation,
  routine state, or summary; the operator surface that asks for it (Ray's `draft_reply`)
  owns the budget, the boundary, and the projection. The agent config it replays is
  resolved by its caller through `ReplyDraftAgentConfigPort`, because chat replays an
  agent rather than assembling one.
- Visitor resolution (spec 1277): `chatSessionPreparer.ts`'s
  `resolveVisitorForNewConversation` resolves a `visitors` row (via
  `modules/visitors/public.ts`'s `VisitorResolverPort`) before creating a new
  conversation — skipped for `operator_test` turns and channels with neither
  an anonymous nor a verified key — and passes `visitorId`, `requestContext`,
  `entryReferrer` into `ConversationRepositoryPort.create`.
  `attachVerifiedIdentity` runs at the existing first-verified-turn site next
  to `setVerifiedCustomerId`. Identity-resolution rules live in
  `modules/visitors/`, not here.
- Bootstrap and public chat: `chatBootstrapService.ts`,
  public chat routes and presenters. Revision greeting selection and exact-mode
  resolution live in `services/agentRevisionGreeting.ts`, shared by bootstrap and
  `services/agentStarterPromptReader.ts` — the read-only port (exported from
  `composition.ts`) channels use to show an agent's greeting chips outside a
  conversation, such as Slack's agent pane. It starts, records, and reserves nothing.
  `ChatBootstrapService.readGreeting` is `AgentGreetingReader`
  (`contracts/agentGreeting.ts`), the greeting's words for a channel that says
  them outside a conversation, such as a voice call's first message: the exact
  words for the locale verbatim, else the automatic greeting from the same
  `bootstrap_greeting_cache` entry the web chat reads (same fingerprint),
  generated and cached on a miss with its usage reserved on the caller's
  `surface`. It starts no conversation and writes no delivery record,
  `chat.bootstrap` audit event or `chat.started` analytics event. Composition
  hands it to the voice channel, which never imports chat for it.
- Seed a private test execution from a conversation:
  `services/conversationTestExecutionSeedSource.ts` implements the test-execution
  module's `TestExecutionSeedSource` port. It reads the user+assistant thread (system
  turns skipped) plus the conversation's CURRENT active routine state, pending
  clarification, and directive firing memory, and exports them as the same v1 replay
  continuation a test turn returns (`testExecutionContinuation.ts`), without a session
  id so the trusted runner rebinds it to the side's own conversation. The seeded test
  therefore resumes mid-routine (unlike eval *replay*, which must NOT seed runtime
  state). It answers `null` for a conversation outside the workspace or agent, and it
  is read-only on the source. Wired in `app/server/builders/chat.ts`; reached through
  `POST /api/v1/agents/:agentId/test-executions` with `seedConversationId`, which
  powers the dashboard's "Continue in test chat". The rolling conversation summary
  is not part of the seed; instead the seed is capped to the same recent-message
  window a live turn reads (`RETRIEVAL_BEHAVIOR.rewriteConversationContextMaxMessages`
  via `listRecentByConversationId`), opening on a user turn when the window cut
  older messages, because the trusted runner replays the whole seeded history on
  every test turn.
- Safe-test turns use the shared `TurnExecutionMode` to keep routine,
  pending-decision, clarification, and directive state needed for a follow-up
  while the lifecycle suppresses external actions, ownership handoffs, customer
  analytics, and summary regeneration. Chat does not own the caller's identity,
  provenance, or authorization policy; application composition supplies those.
  A routine's captured slot values are opt-in at the source rather than masked
  after the fact: `WorkbenchReplayInput.includeSlotValues` threads through
  `ChatTurnAssemblyOptions`/`ChatRoutineProvider.forTurn` to the engine's
  `DefaultRoutineRunner` construction, which is the only place a slot value is
  ever produced on a routine trace, bounded there to 500 characters per value
  (`truncated: true` on a cut one) and 50 filled slots per turn
  (`omittedSlotCount` reports the rest). Only the Test Chat entry point
  (`TrustedTestExecutionRunnerAdapter`) sets it, because Test Chat's trace is
  stored in `agent_test_execution_attempts` under Test Chat's own retention.
  Eval replay (`evalRunService.ts`) never does — an eval case can be captured
  from a customer conversation, and eval persists its trace into append-only
  `eval_runs`/revision-eval evidence with no per-conversation erasure path. A
  live conversation — and a Ray `test_agent_turn` probe turn, which persists to
  `audit_events` the same way a live turn does — never sets it either, so its
  trace reports only which slots were filled (`filledSlotKeys`,
  `capturedSlotKeys`, `replacedSlotKeys`), exactly as before slot values existed at all. A Test Chat
  turn that ends on a routine ending that notifies operators — a hand-off, or a
  completion with an operator notice, whose `handoff.notify` / `completion.notify`
  action a replayed turn never dispatches — carries the notice content (`kind`,
  subject, and body, authored text included, plus the `replyTo` address when there is
  one) that the operator notification would send, as the trace's `handoffPreview`, built through the same `operatorNotifications`
  text formatter the real dispatch uses (`WorkbenchReplayRunner.operatorNoticePreviewFor`);
  live delivery additionally appends the conversation link, which a replayed turn
  has none of. The preview lists collected slot values, so it follows the same
  `includeSlotValues` opt-in: eval replay, which persists its trace to append-only
  evidence, gets no preview.
- Fused turn planning: `turnPlanService.ts` (one `turn_planning` call on the
  agent's chat model, strict parse and semantic validation), `turnPlanWireFormat.ts`
  (the strict response schema, its shared enum values, and the positional routine
  aliases), and `turnPlanCoordinator.ts` (gate, eligibility bounds from
  `behaviorConfig.turnPlanning`, the lazy memoized `session.turnPlan` handle,
  and the four plan-aware adapters). The token bound is a content budget:
  `estimateTurnPlanningContentTokens` counts the operator's, the agent's, and the
  conversation's own words in the prompt and leaves the planner's own rules, frames, and
  default rewrite guidance out. `tests/unit/turn-plan-prompt-budget.test.ts` ratchets
  those rules against a committed ceiling, checks that growing every planner template
  leaves a turn's estimate unchanged, and holds every quick-reply eval case of the eval
  agent, with all its routines offered, and a mid-size agent's first turn on the
  quick-reply lane. The coordinator records the lane state (`on`, `off_content_budget`,
  `disabled`) and the estimate on the outcome log line and the turn span. On eligible fresh turns the one plan
  replaces the staged routine-activation, turn-interpretation,
  response-language, and directive-match calls; the plan's response language
  comes as a label for the composers and as `responseLanguageTag` (BCP 47,
  dropped when malformed, never failing the plan) for a host that names the
  language structurally; a bypassed or invalid plan
  sends every consumer back to its staged call, all-or-nothing. This is standard
  behavior with no rollout configuration. The chat builder (`builders/chat.ts`)
  wires the same coordinator into `ChatService` and
  `workbenchReplayRunner.ts`; their shared
  `chatTurnAssembly.ts` consumes the plan so replay executes the identical
  schedule, including the staged response-language detector on bypass or planner
  failure. Both run that detector through `turnResponseLanguage.ts`, which
  records the language source and any unresolved reason on the turn span and
  warns when a detection fails (`tests/unit/chat/turnResponseLanguage.test.ts`).
  Policy stays with the owning modules: the routine
  activator applies plan rankings through `RoutineRegistry.prepareCandidates` /
  `applyRankedDecision` (including extracted activation variables, and each
  ranking's `asks` verdict, written before its confidence from the rule in
  `chat/routine-ranking-asks.md` the staged ranker shares: an `information` ranking,
  a fact the routine would not give, never starts it, and the registry's decline
  reaches the answer's trace through `PreparedSession.routineDecline`), completed-
  routine correction/reentry adapters pin the plan as bypassed when they claim
  the turn, retrieval rewrite guidance/rolling summary resolve through the same
  interpretation-context seam as the staged path, and the directive matcher resolves precomputed
  classifications through `matchAndResolveWithClassifications`.
  Pre-retrieval planning never receives response identity, and its one answer
  instruction is the agent's custom instruction, rendered only inside the quick-reply
  standing instructions, which govern the planner's own reply and no decision. Any
  model-proposed scope fields are ignored. Retrieved evidence decides
  whether the grounded answer has support.
  The planner writes its plan in schema order with no hidden reasoning, so
  `buildTurnPlanResponseFormat` (`services/turnPlanWireFormat.ts`) puts `intentTopic` and
  `isIdentityQuestion` before `route`: the plan names what the turn is about, and whether
  that is the assistant, before it commits the route (#1922). A question that names the
  product an agent is named after then routes to retrieval instead of reading as identity.
  The staged interpreter's output shape (`prompts/chat/turn-interpretation.md`) lists the
  same order.
  After `responseLanguageTag` the plan carries `asksToWriteUserMessage` (#1963): whether the
  latest message asks the agent to write, word, draft, or compose the visitor's own message to
  the organization or its contacts, or to say what to put in it, or takes up an earlier offer
  to. A question about what such a message must include is information, and a summary,
  translation, or reformat of an answer is not the visitor's message, so both stay unmarked.
  It moves neither route nor rewrite. `parseTurnPlan` reads it on its own, like
  `responseLanguageTag`, so a missing or non-boolean value leaves the turn unclassified without
  failing the plan; `normalizeTurnRouting` keeps it on `TurnRouting.framing` only as a boolean.
  The engine's `turn_interpretation` stage records it by name, where the eval assertion
  `turn_asks_to_write_user_message` reads it and the `chat.answer` audit event's `turnTrace`
  keeps it per turn. The staged interpreter leaves it unset, and an unset value keeps the
  standard grounded prompt.
  The request has three parts so providers can reuse its stable prefix
  (`docs/input-token-caching.md`): `prompts/chat/turn-planning.md` renders the
  planning rules plus the agent's rewrite guidance, page-read capability, and
  directive conditions (name order) as the reusable system prefix; decision
  independence (candidates feed only the rankings and classifications, the rewrite
  guidance only the rewrite fields, so a ranking reads the visitor's own words),
  this turn's routine candidates, and the output shape follow in the
  system suffix; `prompts/chat/turn-planning-request.md` carries visitor context,
  conversation, summary, today's date with the period the previous request resolved to, and
  the latest question as the user request. In the
  response schema, a routine candidate is a fixed positional alias (`r1`, `r2`, …
  up to `maxRoutineCandidates`) rather than its real id, so the schema holds
  whatever subset or order the embedding prefilter returns this turn;
  `parseTurnPlan` maps an alias back to that turn's real id by position.
  Directive names stay a sorted enum of this turn's candidate names, the same set
  turn to turn for one agent configuration. The grounded answer composer
  (`groundedAnswerPromptComposer.ts`) follows the same rule: base instructions,
  coverage, and envelope blocks form its reusable prefix, and a photo turn's rules, turn steering,
  offers, follow-up rules, and the lead-back follow.
  A retrieval turn whose framing carries `asksToWriteUserMessage` gets the message-writing
  variant of those standing blocks: `prompts/chat/message-writing-decline.md` takes the place
  of the coverage response guidance and of the envelope's Miss and Out-of-scope examples
  (`answer-envelope-decline-examples.md`), whose limitation-plus-offer shape is the reply this
  turn must not write, and the sense offer and suggestions are left out. The reply declines,
  gives a contact path the conversation, the instructions, or a Result already gives, and
  offers nothing in its place; its head commits `out_of_scope`, so it is presented as an
  out-of-scope decline. `RetrievalAnswerComposer.composeGroundedAnswerPrompt` passes the
  framing's verdict to the composer, which keeps the standard blocks whenever a routine shapes
  the reply: a step's instruction among its steering (`source: "routine"`), or a lead-back to a
  parked routine's pending step. A routine step's reply inherits the turn's session, and a
  contact routine asks for the very message the visitor wants passed on.
  `chat_turn_planning_outcomes_total` records fast-path, fallback, and every typed
  gate/state/candidate/prompt bypass without forcing lazy prompt construction.
  A planner failure that says the provider or this instance is overloaded — a rate
  limit, an exhausted quota, an unavailable provider, the planner's own timeout, or a
  call the instance's model-call admission shed — has no staged fallback: the staged
  calls would add three or four requests to a provider that just failed one.
  `TurnPlanCoordinator.plan` rejects with the provider's error (a
  `ProviderRequestTimeoutError` for the timeout, the `ModelCallShedError` for a shed
  call), so the turn fails through `failTurn` like a failed answer call, and records
  `outcome: degraded` with the bounded reason. The engine wraps a failure of the
  routine pass it runs the planner under (and of an active routine's resume) as a
  `RoutineActivationFailure`; `failTurn` looks through that wrapper's `.cause` for a
  `ModelCallShedError` and surfaces it, so a shed turn is `503 model_capacity_busy`
  and unreported whichever consumer first met the shed call. The wrapper's message
  names only the phase, so the `Routine activation failed` warn log and the turn-failure
  audit event carry the typed cause from `describeLlmFailureCause`
  (`shared/infra/llm/failureCause.ts`: `timeout | provider_error | invalid_response |
  unknown`, plus the innermost error class, never a message), and the conversation-quality
  report appends the same cause to an errored turn. Malformed output, a rejected request,
  an unavailable model, or a rejected credential still fall back staged
  (`tests/unit/turn-plan-coordinator.test.ts`,
  `tests/unit/chat-service-turn-planning.test.ts`).
  The plan's last fields are `requestPresent`, `openQuestion`, and the quick reply
  (`quickReply: { kind, language, text }`): on a turn of pure conversational mechanics
  the planner writes the reply, and the direct skill (`directTurnSkill.ts`) sends it
  instead of calling its composer. They are the one part of the plan outside
  all-or-nothing parsing (an unusable lane, including a reply without a BCP 47
  `language` tag, reads as `none`, flagged `quickReplyDiscarded`). The planner follows the agent's custom instruction and the
  direct route's always-on answer directives itself (`standingInstructions` in
  `turnPlanCoordinator.ts`, rendered by `prompts/chat/turn-planning-standing-instructions.md`
  in the stable prefix; when they alone overflow the content budget the lane is off for
  the turn), and `turnPlanQuickReply.ts` owns the host's eligibility rule: a resolved
  direct plan, no request and no open question (a question the assistant asked or a
  specific offer it made), no identity question, no routine yield,
  no retrieval rewrite written, and answer steering equal to those always-on
  directives (so any applying conditional directive goes to the composer).
  The words (`quickReplyWording.ts`): the agent's authored `mechanicsReplies` line for
  the kind in the planner's language tag (full tag, then primary subtag; rotated by the
  conversation's reply count) when it has one, which is the guarantee; otherwise the
  planner's own text, sent only when it carries no digit, currency symbol, URL, or email
  address (a format gate, not a guarantee). Dispatch settles the outcome with those
  words; rendering presents them as committed text; `conversationEngineChatTurn.ts`
  marks the compose stage `source: "turn_planning"` with `quickReplyWording`.
  `CHAT_QUICK_REPLY_LANE=off` is the rollback lever: composition passes
  `quickReplyLaneEnabled: false` to the coordinator (no lane, so no quick-reply prompt
  wording or schema fields) and the direct skill (always composes). Tests:
  `tests/unit/turn-plan-service.test.ts`,
  `tests/unit/turn-plan-coordinator.test.ts`,
  `tests/unit/chat-service-turn-planning.test.ts`, and the `quick-reply` cases in
  `tests/unit/eval-suite/suite-runner.test.ts`.
- What the agent can do, for the direct reply to an identity question (#1872):
  `chatTurnAssembly.ts` sets `PreparedSession.agentCapabilities` where it selects the
  turn's skills (`agentCapabilitiesHandle` in `services/agentCapabilities.ts`), and the
  direct composer (`readsCapabilities` on `DIRECT_REPLY_CONFIG`) reads it once, only
  on an identity turn. It holds whether retrieval is on, the routines the conversation
  could start by authored name and trigger (`ChatRoutineProvider.describeStartable`,
  given the turn and the routines the assembly's store has completed; a built-in named
  by an identifier is listed by its `withCapabilityLabel` label, which ranking never
  reads), and the condition of each directive whose binding the turn could run
  (`runnableSkillDirectives` over `ChatTurnSkillSelector.bindingAvailability`, kept to
  what `RouteScopedDirectiveRuntime.grantedDirectives` grants). Entries are capped in
  count and length. A failed
  read logs `agent_capabilities_unavailable` and leaves the list out, and the reply
  then states no limit. `assistantReplyPromptBuilder.ts` renders the list
  (`prompts/chat/agent-capabilities.md`) into `non-retrieval-answer.md`. The planner, router, and interpreter
  prompts route a question about the product or company the agent represents, and a
  request phrased as whether the agent can do something, to retrieval. Tests:
  `tests/unit/chat/agentCapabilities.test.ts` and the `capability-question` eval cases.
- Model-call governance for turns: `AssistantChatService` runs every turn in the
  turn lane of the composition-built `ModelCallGovernor`
  (`shared/infra/llm/modelCallGovernance.ts`), abandoned once the request's
  `clientDisconnected` signal fires (public chat passes it). The shadow coverage
  assessor and action-chip suggestions run in the deferrable lane
  (`runInDeferrableModelCallLane`), a separate budget that is shed first
  (`tests/unit/chat/assistant-chat-model-call-governance.test.ts`).
- Reusable turn engine: `conversationContractMappers.ts`,
  `conversationProcessTurnInput.ts`, `conversationEngineChatTurn.ts`,
  `chatTurnAssembly.ts`, and
  application composition in `src/app/server/builders/chat.ts`.
  Application composition creates one `ChatTurnAssemblyFactory` for production
  chat and workbench replay. Production supplies durable state ports; replay
  supplies the in-memory ports from `chatTurnEffectProfile.ts`. This keeps engine
  features aligned while replay avoids conversation, audit, action, and decision
  persistence.
  `conversationProcessTurnInput.ts` passes route-scoped directive matching, turn
  interpretation, and retrieval work to the engine through neutral ports;
  `chatSessionPreparer.ts` does not pre-resolve directive matches for terminal
  answer turns. The adapter writes the resolved steering and prepared retrieval
  session back before dispatch/render so Radioso-owned composers and lifecycle
  traces keep reading the same steering shape.
  `turnOutcome.ts` holds only the capability-neutral turn machinery (`TurnSkill`,
  renderer registry); the engine adapter names no specific skill and only takes
  skill-shaped input. `conversationTurnInterpreter.ts` is adapted as the engine's
  turn interpretation port after routines decline; it performs the merged
  route-and-rewrite structured call for normal engine-prepared turns. `turnRouter.ts`
  remains available for non-engine callers and the retrieval-sense-compatible
  serial path. Retrieval preparation is adapted as retrieval work and runs only
  when interpretation selects the retrieval route.
  Each terminal answer capability is its own skill, selected by route —
  `retrievalTurnSkill.ts` and `directTurnSkill.ts` — each owning its composition.
  Skill **identity is sourced
  from the canonical catalog** (`modules/skills`): these files derive their skill
  name from `retrievalAnswerSkillDefinition` / `directAnswerSkillDefinition` — the
  chat loop never mints its own skill names. The `TurnSkill` here is the chat-side
  render binding, not a second skill registry. Shared answer plumbing:
  `chatAnswerSupport.ts` (neutral prompt/context builders),
  `agentChatWorkspaceContext.ts` (the one LLM resolve input for every model call
  on the agent's turn — planner, answer, coverage assessment — so the agent's
  `chatModelOverride` reaches all of them), `preparedTurnOutcome.ts`,
  `chatAnswerErrors.ts`.
  A directive-bound skill's selection names the default skill as its
  `fallbackSkillName`; when the bound skill fails, the engine dispatches that
  skill in its place, and the adapter's dispatcher first adds the
  `chat/turn-skill-unavailable.md` rule (`turnSkillFallbackSteering.ts`) to the
  session's directive steering. The rendered answer carries `fallbackFor`, and
  `presentedSkillTurn.ts` records the bound skill's failure on the reply row.
  Tests: `tests/unit/conversation-engine-chat-turn.test.ts`,
  `tests/unit/turn-skill-selector.test.ts`, and
  `tests/unit/turn-skill-fallback-steering.test.ts`.
  A directive-bound agent skill that completes with answer text is rendered by
  `skillResultTurnRenderer.ts`, selected by outcome kind, never by skill name:
  `AGENT_SKILL_OUTCOME_KIND` (`agent_skill`, exported from `composition.ts`) tags every
  outcome `RepositoryAgentSkillTurnSkillProvider`
  (`services/repositoryAgentSkillTurnSkillProvider.ts`) builds, and that provider renders
  through the `skillResultRenderer` it takes from `ChatTurnRuntime`. Which skills a turn
  offers, what each runs as, and whether a run may go ahead (effect suppression, an
  ephemeral conversation) come from agentSkills' `AgentSkillTurnPolicy`, which composition
  (`app/composition/builtIn/agentSkillTurnSkillProvider.ts`) builds over each kind's
  declared runtime and hands the provider; the provider owns the dispatch itself, its
  failure reasons, the staged tool, and the suppression counters. The
  agent's own model writes the reply through `AssistantReplyComposer` with
  `SKILL_RESULT_REPLY_CONFIG`: `prompts/chat/skill-result-answer.md` frames the skill's
  text as data in a `<skill_findings>` block (a tag forged inside it is broken up, the
  rest of its characters kept) beside the same answer instructions, visitor context,
  summary, history, steering, and lead-back the direct prompt carries. The skill's text
  is capped at `CHAT_BEHAVIOR.skillResult.maxFindingsInputTokens` *estimated input tokens*
  (via `estimateTextGenerationInputTokens`, the same estimator
  `ModelInferencePipeline.enforceInputBudget` checks the whole prompt against) before it
  enters that block — never a Unicode code-point count, which would undercount a
  non-ASCII (Cyrillic, CJK, …) result's real cost against the model's input budget — so
  an oversized or non-ASCII-heavy tool result cannot overflow the model's input and fail
  the turn after the tool has already run; a cut logs one
  `chat.skill_result.findings_truncated` line at `warn` with ids and sizes only. The
  reply is composed under usage attempt `skill_result`, or streamed under
  `stream_skill_result` (`_miss` for either's blank decline), and its presentation
  carries the bound skill's name and status — but never `answerOutcome`, so a reader of
  that field alone (e.g. `connectorTurnFacts.ts`'s `grounding()`) does not read a bound
  skill's turn as a conversational reply — so the reply row records the bound skill. A
  failed, suppressed, or
  empty outcome falls through to `GenericTurnOutcomeRenderer`. Tests:
  `tests/unit/skill-result-turn-renderer.test.ts`,
  `tests/unit/skill-result-reply-prompt.test.ts`, and the directive-bound cases in
  `tests/integration/chat.integration.test.ts`.

## Tests

Focused starting points:

- `cd backend && pnpm test -- tests/unit/chat-service-streaming.test.ts`
- `cd backend && pnpm test -- tests/unit/chat-history-service.test.ts`
- `cd backend && pnpm exec vitest run tests/unit/chat-turn-lifecycle.test.ts tests/unit/assistant-history-service.test.ts`
- `cd backend && pnpm test -- tests/unit/chat-presenter.test.ts`
- `cd backend && pnpm exec vitest run tests/unit/chat/replyBlocks tests/unit/chat/reply-blocks-composer.test.ts tests/unit/chat/reply-blocks-capability-gating.test.ts tests/contract/public-chat-reply-blocks.contract.test.ts tests/contract/reply-image.contract.test.ts`
- `cd backend && pnpm exec vitest run tests/unit/conversation-turn-registry.test.ts tests/integration/chat-interruption.integration.test.ts tests/contract/chat-interruption.contract.test.ts`
- `cd backend && pnpm exec vitest run tests/unit/chat-session-preparer-visitor-resolution.test.ts`
- `cd backend && pnpm run test:integration` for chat route behavior.

Pair backend changes with frontend chat tests when visible chat behavior changes.
