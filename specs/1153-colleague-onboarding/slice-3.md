# Build spec: Slice 3, things to check across sources, and a rehearsal (#2051)

**Branch**: `feat/test-turn-reasons` (PR 1, where this spec ships). Later PRs use their own branches
**Created**: 2026-12-21
**Status**: Draft. Waiting on the owner decisions in section 15
**Issue**: #2051, slice 3 of #1153. The parent spec is `spec.md`, and slice 2's is `slice-2.md`. This spec reuses the brief, the cards, the modes, proactive messages, jobs, the hand-off card and the assume pace without restating them.
**Input**: `spec.md` §4.2 (conflicts belong here), §4.7 and §18; #2051; `.context/onboarding-research/design-v2-fable.md`, from which this spec uses:
- beats 7, 9 and 10, and the CX lead's beats 9 and 10;
- §3 "Conflicts and staleness" and the rails "a settled conflict still produces the wrong answer" and "rehearsal goes badly";
- the §9 indicators (findings by kind, fixes closed by a recrawl, rehearsal answered share) and open question 3.

In this slice, Ray reads every source for what is missing, conflicting or out of date. The operator settles up to five of these findings on one card. After signing, the draft answers five questions in front of the operator, and Ray shows what it answered, what it did not, and why.

Citations are `path:line` from the repo root, read on `feat/frontend-no-typing` at `c2543e92da`, which is slice 2 built and not yet merged. The examples use the invented Stillwater Retreat (`stillwater.example`) and its assistant, Mira:
- the cancellation page says 48 hours, and `brochure.pdf` says 24;
- the parking page lists summer 2025 prices;
- nothing covers the station shuttle.

## What slice 2 left for this slice

- **The first read finds guesses only.** It reads key pages and the first chunks of each file, and writes `likely_questions` (≤ 3) and `needs_person` (≤ 2) as chips (`backend/src/modules/onboarding/contracts/slots.ts:102-112`). No job compares sources with each other.
- **The draft's answers carry citations and nothing else.** `DraftAnswer` (`contracts/reading.ts:133-165`) and `KeyedTestTurn` (`backend/src/modules/test-execution/keyedTestTurn.ts:9-20,79-82`) return the citations only. The first-answer card infers "couldn't answer" from an empty citation list.
- **Notes become knowledge only at signing.**
  - `onboarding.notes_ingest` stores the signed notes as one document, keyed `onboarding-notes:<briefId>` (`backend/src/modules/onboarding/notesIngestJob.ts:17-41`).
  - It is enqueued in the signing transaction, beside `onboarding.go_live` (`backend/src/app/composition/onboardingBundleApply.ts:115-116`).
  - A note's origin is `operator` only (`slots.ts:165`).
- **After signing, the planner asks for two things only:** go live, then the first conversation (`domain/interviewCards.ts:84-87`). `live` is either `todo` or `done` (`setupOutcomes.ts:82-85`).
- **The rules are capped.** They are ticked on the job description, at most 6, with origin `generated` or `operator` (`slots.ts:155-161`). No `never_list` card exists, although `spec.md` §6.5 lists one.
- **The onboarding turn cap counts Ray only.** It counts the operator's messages in onboarding threads (`backend/src/modules/operatorCopilot/turnRunner.ts:306-312`). The first-answer test turn is free and is not counted (`backend/src/shared/domain/usageLimitPolicy.ts:40`).

## Decisions at a glance

| # | Decision | Section |
|---|----------|---------|
| D1 | One knowledge review per brief, before signing: the job `onboarding.knowledge_review`. It searches every source through the agent-scoped retrieval search, the real pipeline, and also reads the operator's own words. It returns typed findings, `missing`, `conflict` or `stale`. Each quote must appear verbatim in the evidence it names, or it is dropped | 3.2 |
| D2 | Findings, questions, site fixes and the rehearsal are brief slots. No migration | 2 |
| D3 | One question set per brief, `visitor_questions`, feeds both the review and the rehearsal. The operator's own question is kept verbatim | 3.1 |
| D4 | One `things_to_check` card shows at most five findings and takes one answer that covers every row. It is the interview's last card before the job description, which waits for the review only within a bounded gate (owner decision 2) | 3.3 |
| D5 | Each settled finding writes something the job description then signs: a note (origin `finding`), a hand-off rule (origin `finding`, drafted by the review), or an item on the fix-your-site list. "Stop using this page" applies at once, through the documents service (owner decision 4) | 3.4 |
| D6 | The rehearsal runs after signing and before going live. `onboarding.rehearsal` is enqueued in the signing transaction. It waits for the notes document, then asks up to five questions as keyed Test Chat turns on the signed draft | 4 |
| D7 | Every test turn reports typed facts from the runner: coverage, grounding, decline reason, routine and citation count. Onboarding maps them to a closed `why` enum. No keyword list is used, and no model call | 4.3 |
| D8 | Settled conflicts are asked again inside the rehearsal. A rewrite-tier judge answers `agrees`, `still_losing` or `silent`. A page leaves retrieval only when the operator clicks "Stop using this page" on a `still_losing` row | 4.3, 4.4 |
| D9 | The fixes after signing are a note, a page taken out of retrieval, and an eval case. They are row routes on the brief. The card's one answer is "Done" | 4.4 |
| D10 | An accepted answer becomes an eval case through the existing Test Chat capture and case creation. Its assertions are `llm_judge` with that answer, plus `answer_cites_document` | 4.5 |
| D11 | The go-live card arrives after the rehearsal, or 4 minutes after signing, whichever comes first. Ray can show it at any time (owner decision 3) | 4.6 |
| D12 | The rehearsal shows on the `live` outcome as two new details, `rehearsing` and `rehearsed {asExpected, of}`. No sixth outcome (owner decision 1) | 4.6 |
| D13 | The fix-your-site list lives on the brief. It is rechecked after every completed crawl of its source, through a new crawl-completion port wired in composition. The list offers "Recrawl now" and "Recrawl weekly" through the existing routes (owner decision 6) | 5 |
| D14 | Every probe turn counts as one onboarding turn, the first answer's included. Job model calls run on the rewrite tier, capped per run (owner decision 7) | 7 |
| D15 | Ray gets no new tool. `show_onboarding_card` gains two cards, and `record_brief_answer` gains the slots `check` and `rehearsal_note` with an item number | 6 |
| D16 | Three new job kinds on `background_jobs`. No AMQP payload, no change to the document worker or to crawl dispatch, and no env var | 11 |

## Where the code disagreed with the inputs

| Input said | Code says | This spec |
|---|---|---|
| `spec.md` §18: "Settled conflicts become notes and are re-asked against the draft". design-v2 §3: Ray asks again "after a conflict is settled" | Notes reach retrieval only through the signing's `notes_ingest` (`notesIngestJob.ts:22-41`). Before signing, the draft has no signed instruction, rules or routine either | **Departure.** The re-ask happens in the rehearsal, after signing, once the notes document is ready (D6, D8) |
| The rehearsal shows "why" a question was not answered | The keyed turn returns citations only (`keyedTestTurn.ts:79-82`). But the replay already knows these facts:<br>- grounding and the decline reason (`backend/src/modules/chat/services/groundingAssertions.ts:23-34`);<br>- the coverage verdict, with `conflicting_evidence` and `insufficient_evidence` among its reasons (`packages/conversation-contract/index.d.ts:28-54`);<br>- the routine's hand-off (`backend/src/modules/chat/services/workbenchReplayRunner.ts:170-195`).<br>The adapter drops them (`backend/src/modules/chat/services/trustedTestExecutionRunnerAdapter.ts:155-165`). A review turn already reports such facts (`backend/src/modules/chat/types/chatReview.ts:26-35`) | D7: the runner records `facts`. They are stored in the history jsonb (`backend/src/db/schema.sql:980-1000`), so no migration |
| "Accepted answers can become eval cases" | Ray's `create_eval_case_from_turn` takes a production message id only (`backend/src/modules/operatorCopilot/services/evalCaseCaptureService.ts:22-27`). Test Chat has its own capture, `captureTestExecutionTurn` (`backend/src/modules/eval/services/evalSnapshotService.ts:270-282`), routed at `backend/src/app/http/routes/testExecutionRoutes.ts:156`. It refuses a test that ran skills; onboarding probes suppress them | D10, over the existing capture and `EvalCaseService.create` (`evalCaseService.ts:83`) |
| "Rechecked after each scheduled recrawl" | A new source's recrawl cadence defaults to `off` (`backend/src/db/schema.sql:2783`), so a new onboarding site never recrawls on its own. A finished crawl publishes only a realtime invalidation (`backend/src/modules/websiteCrawler/worker.ts:308-313`), and realtime is off by default | D13: a completion port, a recheck after any completed crawl, and recrawl controls on the list |
| "A losing page leaves retrieval" | `updateRetrievalSettings({retrievalEnabled: false})` is audited as `document.retrieval.update` (`backend/src/modules/documents/services/documentIngestionService.ts:485-492`). A recrawl's upsert leaves `retrieval_enabled` alone (`backend/src/db/repositories/documentRepository.ts:178-200`), so a fixed page stays out | The list offers "Use this page again", and it is never automatic (5.3) |
| Missing: "get me" becomes a hand-off directive | The rules are at most 6, with origin `generated` or `operator` (`slots.ts:155-161`). A rule needs a name, a condition and an action in words | The review drafts that rule. The cap becomes 9, and the origin gains `finding` (3.4) |
| Model calls "count toward the onboarding turn cap" | The cap counts Ray's operator messages only (`turnRunner.ts:306-312`) | **Departure.** Probe turns join the count, the first answer's included (D14) |
| `spec.md` §18: reorder a running crawl "if evidence shows first answers waiting on running crawls" | No evidence exists yet. Slices 1 and 2 are not released, and `radioso_onboarding_first_answer_seconds` will measure it | Not in this slice (owner decision 10) |
| design-v2 open question 3: "I have not verified how a note ranks against a crawled page" | Still unverified. Notes are an ordinary text document, retrieved like any other | The re-ask exists to measure it, and the riskiest assumption is that a note shows up beside the page (12) |

## 1. Modules and boundaries

```
frontend: things-to-check card · rehearsal card + row routes · site-fix list ──REST──┐
                                                                                       v
onboarding ──ports──> composition <──implements over public.ts of──
 (question set, review rules,    (onboarding.ts,                retrieval   RetrievalSearchService (agent scope)
  rehearsal set and why,          onboardingKnowledge.ts,        documents   updateRetrievalSettings, revisions
  site-fix rules, three jobs)     onboardingCopilot.ts)          test-execution  keyed turns + facts  <── chat fills facts
                                                                 eval        captureTestExecutionTurn, EvalCaseService
                                                                 websiteCrawler  completion port (worker calls it)
operatorCopilot: two card types, two answer slots, context parts, prompt rules — no new tool
```

| Module | Knows | Must not know | Ports it exposes (consumer) | Ports it consumes |
|---|---|---|---|---|
| `onboarding` (extended) | The question set; the review gate; the review's output schema and quote check; the ranking and the five-finding limit; what each resolution writes; the rehearsal set, the `why` map and what is expected of each row; the site-fix rules; three jobs and four prompts | Retrieval stages, how a test turn runs, eval storage, crawl mechanics, Ray | `OnboardingInterview` card methods (Ray, through composition); `SetupOutcomesReader` (same) | New in `contracts/knowledge.ts`: `KnowledgeSearch`, `DocumentRetrieval` (`exclude`, `include`), `RehearsalEvalCases`, `OnboardingTurnRoom`, `WorkspaceToday`. Extended: `DraftAnswer` gains `facts`, `SourceProgress` gains `documentRevisions`, and `OnboardingModelOperation` gains four operations |
| `test-execution` (extended) | That a turn's result carries `facts`, stored with it | What the facts mean | `KeyedTestTurn.completed.facts` | The runner port it already declares |
| `chat` (extended) | How to read its replay into `TestTurnFacts` | Onboarding | The runner adapter fills `facts` | — |
| `websiteCrawler` (extended) | That a crawl completed | Who listens | `WebsiteCrawlCompletionPort.completed({workspaceId, documentSourceId, jobId})`, declared here and called by the worker | — |
| `operatorCopilot` (extended) | Two card types in the enum; the slots `check` and `rehearsal_note`; the `checks` and `rehearsal` parts of the context block; prompt rules | Findings' rules, the rehearsal's rules | — | `CopilotOnboardingPort` (same methods); `CopilotOnboardingThreads.onboardingTurnsUsed` replaces `countOperatorMessages` |
| `retrieval`, `documents`, `eval` | Nothing new, except `RetrievalSearchRequest.executionSurface` gaining `onboarding` for cost attribution (`backend/src/modules/retrieval/domain/retrievalCapabilityTypes.ts:24-33`) | Onboarding | Existing services | — |
| Composition | Which service backs each port; `onboardingTurnsUsed`, one function both the copilot and onboarding ask; the crawl-completion listener | Product rules | — | Everything above |

**Shared types.** `TestTurnFacts` lives in `backend/src/shared/domain/testTurnFacts.ts`. `chat` produces it, `test-execution` stores it, and `onboarding` reads it. `test-execution` must never import `chat`, because `chat` implements its runner. `TurnDeclineReason` moves from `chat/services/assistantTurnOutcomeTypes.ts:46` to `shared/domain/`, so no module re-declares it.

**Dependency direction.**
- `onboarding` imports only `shared/` and its own contracts.
- `websiteCrawler` declares the completion port, and composition implements it. The crawler never learns about onboarding.
- Each backend PR runs `cd backend && pnpm run lint`, which covers `no-cross-module-internals`, `no-domain-module-imports-operator-copilot` and the cycle ratchet.

**File count.** The slice touches six backend modules because two pieces of substrate are missing in their owners: a turn's typed facts, and a crawl's completion. Onboarding only asks for them.

## 2. Data model (no migration)

The slot keys follow the identifier pattern from slice 1 (`spec.md` §2.3). Their schemas go in `onboarding/contracts/slots.ts`. Every field that the model or the operator writes has a length cap.

| Slot | Value | Origin, status, writer |
|---|---|---|
| `visitor_questions` | `{items[≤ 8]: {key, text ≤ 300 (visitors' language), label ≤ 120 (operator's language), kind: info \| request, from: first_question \| likely \| needs_person \| generated, rank}}` | `generated`, `settled`. Written by whichever of the review and the rehearsal runs first (`ensureQuestionSet`) |
| `knowledge_review` | `{ranAt, today, timeZone, readSoFar {pages, files}, moreFound, findings[≤ 5]: {key, kind, questionKey, label ≤ 120, claims[≤ 3]: {quote ≤ 300, sourceRef, chunkId \| null, title ≤ 500, dated {from, to} \| null}, rule: {name ≤ 80, condition ≤ 300, action ≤ 300} \| null, resolution: null \| {choice, text? ≤ 1000, claim?, at, byUserId}}}` | `generated`, `proposed`. `settled` once every finding has a resolution (`later` counts). A job never rewrites a finding that has a resolution |
| `site_fixes` | `{items[≤ 10]: {key, findingKey, documentId, url \| null, title ≤ 500, says ≤ 300, shouldSay ≤ 1000, revision, state: open \| fixed \| gone, excluded: boolean, checkedAt \| null}}` | `operator`, `settled`. Written by a check's resolution and by the recheck job |
| `rehearsal` | `{run: 1 \| 2, startedAt, draftGeneration, reviewedAt \| null, rows[≤ 5]: {key, questionKey, text ≤ 300, label ≤ 120, expect: answer \| hand_off, fact: {text ≤ 1000, losing ≤ 300 \| null, findingKey \| null} \| null, asks ≤ 3, state: pending \| asked \| failed \| usage_limit \| turn_cap, turn: {testSessionId, turnId, attemptId} \| null, why \| null, recheck: agrees \| still_losing \| silent \| null, cited[≤ 3] (the first answer's cited-source schema), evalCaseId \| null, noteAdded, excludedDocumentId \| null}}` | `generated`, `proposed`, then `settled` at "Done" |

**Widened schemas.** These are additive, so every existing row stays valid.
- `notes.items[].origin` gains `finding` and `rehearsal`, and an item gains an optional `ref` (`{findingKey}` or `{rowKey}`).
- `never_list` grows from 6 to 9 items, and an item's origin gains `finding`.
- `first_answer` gains an optional `why`.

**`observed`.** It gains `knowledgeReview: {run: 0 | 1, ended: null | failed | no_material}`, `probeTurns: string[]` (7; the workspace's turn cap bounds it), `notesDocumentId` and `rehearsalEnded: null | failed | nothing_to_ask`. The repository's `toObserved` must carry each new field, with a test for each: slice 1's real-stack run lost `jobDescriptionAwaited` exactly this way (build log, 6b bug 1).

**No visitor content.** The slots hold the operator's material, quoted, and the operator's own words. A rehearsal answer's text stays in Test Chat's store, under Test Chat's retention, as the first answer's does.

## 3. Things to check

### 3.1 The question set

`ensureQuestionSet` writes `visitor_questions` once:
- The fixed part is built in code. It is the first question verbatim (when recorded), the first read's likely questions, and the first `needs_person` situation as a `request`.
- One rewrite-tier call (`backend/prompts/onboarding/question-set.md`) then adds up to three more questions. Its input is the business facts, the procedure, the purpose and up to 30 titles of ready documents. It also writes a `label` for every question, in the operator's language. Both languages are passed explicitly.
- If the call fails, the fixed part stands, and each label is its question clipped to 120 characters.
- The `kind` (`info` or `request`) is the model's enum. The fixed items carry the kind of where they came from.
- The rank follows `from`: the first question, then the request, then the likely questions by their confidence, then the generated ones.

### 3.2 The review job

**The gate** (`domain/knowledgeReviewGate.ts`, pure):

| State | When |
|---|---|
| `closed {no_material}` | No source can produce a document: "tell you myself" only, or every source failed. The notes reach the rehearsal after signing instead |
| `closed {ended}` | The review ran, or gave up (`observed.knowledgeReview`). The brief is signed |
| `waiting` | A source is still reading, and none of the `open` conditions hold |
| `open` | At least one document is ready, and either every source is terminal, 40 documents are ready, or 15 minutes have passed since the first source |

`sync` enqueues the job when the gate opens. Adding the first source also enqueues a timer for 15 minutes later, the same delayed-enqueue pattern as the crawl's 60-second start (`backend/src/modules/onboarding/briefService.ts:373`). Each trigger has its own key, and the job runs at most once per brief.

**The run** (`knowledgeReviewJob.ts`):
1. **Questions.** It calls `ensureQuestionSet`.
2. **Search.** For each question (at most 8), it calls `KnowledgeSearch.search` with `topK: 6`, scoped to the brief's agent.
   - Composition backs this with `RetrievalSearchService.search` (`backend/src/modules/retrieval/services/retrievalSearchService.ts:20-40`): the same rewrite, hybrid search, eligibility and source scope as an answer.
   - It fills in each chunk's URL and PDF page through the reads the first answer uses (`chunkPages`, `readPositions`).
3. **Operator evidence.** It adds the operator's own words as evidence with `sourceRef {kind: "operator"}`: the notes, the first answer's correction and the procedure. That is the interview as a source.
4. **The model call.** One rewrite-tier call per four questions, at most two (`backend/prompts/onboarding/knowledge-review.md`). Its input:
   - the numbered questions and the evidence;
   - each chunk clipped to 1,200 characters, with its source, title, URL, page and dates (`dateFrom` and `dateTo` from metadata, and the document's update time);
   - today's date and the workspace's time zone, through `WorkspaceToday` over the retrieval module's `WorkspaceTimeZoneReader`;
   - both languages.
5. **The output**, validated by Zod:
   ```
   { findings: [{ kind: "missing" | "conflict" | "stale", question: number, label: string ≤ 120,
                  claims: [{ evidence: number, quote: string ≤ 300 }] ≤ 3,
                  rule?: { name ≤ 80, condition ≤ 300, action ≤ 300 } }],     // rule: missing only, operator's language
     checked: number[] }
   ```
6. **Verification.** This step is structural and the same in every language.
   - A quote must occur in the evidence it names, after NFKC normalisation, case folding and collapsing whitespace. Otherwise the claim is dropped.
   - A `conflict` needs at least two verified claims from two different pieces of evidence whose quotes differ.
   - A `stale` finding needs one verified claim. A `missing` finding has none.
   - Anything that fails is dropped and counted.
7. **Ranking.** By the question's rank, then conflict, then stale, then missing. The first five are kept, and `moreFound` counts the rest. The slot is written with `readSoFar`.
8. **The card.** It posts `onboarding.checks_ready` with the card, once per brief. When nothing is found, it posts nothing.

A brochure that contradicts a web page is an ordinary finding, because retrieval searches every ready document. An operator's note that contradicts a page is one too.

### 3.3 The card in Ray's thread

- **Where it sits.** `planInterview` gains a branch after the hand-off: `checksOpen ? {card: "things_to_check"}`. `checksOpen` means the review stored findings and some of them have no resolution.
  - At the assume pace, the card is allowed but is never the open card.
  - `things_to_check` joins `interviewCardTypes` and `showableCardTypes` (`domain/interviewCards.ts:13,38`).
- **The job description waits.** `jobDescriptionWaits` (`contracts/jobDescription.ts:52`) gains `knowledge_review`. It applies while the gate reads `waiting` or the job runs, and never at the assume pace. The open card does the rest, through the existing `card_open` refusal.
- **A late review.** When the job description is already pending as the card lands, answering the card bumps the brief. The pending description then goes stale, and Ray offers it again, as for any slot write.
- **`present`** returns `{readSoFar, moreFound, findings: [{key, kind, label, claims: [{quote, title, url, page, dated}], choices, resolution}]}`. Its `cardRef` is `{briefId, reviewDigest}`.

| Kind | Choices offered | What each writes |
|---|---|---|
| `conflict` | `{pick: claimIndex}`, `{told: text}`, `{later: true}` | A note, written as `label` + a line break + the chosen quote or the typed text, origin `finding`. Every other page or file claim becomes a `site_fixes` item: `says` is its quote and `shouldSay` is the settled fact. When the losing claim is the operator's own note, the chosen fact replaces that note |
| `stale` | `{still_true: true}`, `{told: text}`, `{stop_using: true}`, `{later: true}` | Nothing; a note and a site fix; or `DocumentRetrieval.exclude` on the claim's document at once, with a site fix |
| `missing` | `{told: text}`, `{hand_off: true}` (only when the finding has a `rule` and fewer than 9 rules exist), `{not_relevant: true}`, `{later: true}` | A note; the drafted rule added to `never_list` as kept, origin `finding`; or nothing |

The answer is `{resolutions: [{key, choice}]}`. A row the operator left alone counts as `later`. An answer goes through these steps, in the order of slice 2's §5.3:
1. `assertStillAsked`: the brief is unsigned, and the `reviewDigest` still matches.
2. `claimCardAnswer`.
3. The server resolves each choice against the stored finding. A claim is chosen by its index, and the browser never sends a quote.
4. One `writeSlots` call writes the resolutions, the notes, the rules and the site fixes.
5. The excluded documents.
6. The request for the job-description offer.

A choice the kind does not offer is a 400 `invalid_card_answer`. On a signed brief the card is `card_stale`.

### 3.4 Typed answers

`record_brief_answer {slot: "check", item: 1..5, text}` settles finding `item` as `{told: text}`. That is the typed form of the card's text field, and it is valid for every kind. The card stays answerable for its other rows. A finding that already has a resolution refuses with `already_answered`. On a signed brief the answer refuses with `slot_not_open`, and Ray points to the rehearsal (6).

## 4. The rehearsal

### 4.1 What it proves

The signed job description is applied to the agent's draft: the instruction, the greeting, the rules and the routine. The notes document is ready by then. The rehearsal puts the questions visitors will ask to that draft, through the pipeline visitors will get.
- Each row is a keyed Test Chat turn on the agent's default test revision, a fresh candidate of the draft, with skill effects suppressed (`backend/src/app/composition/onboarding.ts:110-135`).
- Each row runs as its own single-turn session, as a fresh visitor would.
- Retrieval reads only ready, enabled documents.
- Nothing in the rehearsal is mocked, and Ray never writes an answer. The sessions stay in the agent's Test Chat history.

### 4.2 The set (`domain/rehearsal.ts`, pure)

There are at most five rows, in this order, and a question is never asked twice:
1. Settled findings that carry a fact (a pick or a typed answer), conflicts first, at most two. Each row carries `fact` and `losing`.
2. The first question. When the operator's verdict was `not_quite`, the row carries the correction as its fact, so the operator sees the corrected reply.
3. The first `request` question. The routine should take it, so the row expects `hand_off`.
4. One deferred finding's question.
5. The rest of `visitor_questions`, by rank.

An `info` row expects `answer`.

### 4.3 The run (`rehearsalJob.ts`)

The payload is `{workspaceId, briefId, run, rowKey?}`. The key is one per brief and run, plus one per row ask.
1. **Skips.** The job skips an unsigned brief, a completed brief, and a run that was superseded.
2. **Waiting for the notes.** It waits for the notes document (`observed.notesDocumentId`) to be ready, failed or limited. It retries after 10, 20, 40, 60 and 90 seconds, then runs anyway.
3. **Asking.** For each row it claims a probe turn (7), then asks, two rows at a time.
   - A row that is still `in_progress` makes the job retry. The keyed turns never ask twice.
   - A `turn_cap` or `usage_limit` result is stored on its row.
4. **Why.** Each answered row maps `facts` to its `why`. The first match wins:

| `why` | From `TestTurnFacts` | As expected for |
|---|---|---|
| `failed` | The turn failed, or `declineReason: generation_unavailable` | — |
| `handed_off` | `routine: handed_off`. Effects are suppressed, so nothing was sent | `hand_off` |
| `took_details` | `routine: collecting` | `hand_off` |
| `material_disagrees` | `coverage.reason: conflicting_evidence` | — |
| `out_of_scope` | `declineReason: out_of_scope`, or `coverage.reason: intentional_scope_boundary` | — |
| `unclear_question` | `coverage.reason: ambiguous_request`, or `coverage.coverage: unclear` | — |
| `not_in_material` | `coverage.coverage: unanswered`, `declineReason: content_gap`, or `grounding: no_support` | — |
| `partly_answered` | `coverage.coverage: partial` | — |
| `answered` | `coverage.coverage: answered` or coverage not assessed, and `citationCount > 0` | `answer` |
| `answered_without_sources` | Text and no citations, otherwise | — |

   `TestTurnFacts` is `{coverage: {coverage, reason} | null, grounding: GroundingVerdict | null, declineReason: TurnDeclineReason | null, routine: none | collecting | handed_off | completed, citationCount}`.
   - The chat runner adapter fills it from the replay: the coverage head stage (read as `turnTraceSummary.ts:121-125` reads it), the grounding verdict, and `handoff`.
   - The replay reports three enums beside its answer (`replayTurnReport`): `grounding` (the presented answer's verdict, since system-composed declines have no grounding summary), `routineEnd` (`collecting` or `completed`, so a routine's slot values never leave the replay) and `declineReason`.
   - The decline reason is the grounding summary's, and falls back to the one the presented answer's skill outcome stands for.
   - It is stored on the attempt result and on the history entry, and is never presented. An entry stored before this slice reads `facts: null`, which maps to `answered_without_sources` or `answered` by its citations.
5. **The judge.** A row that carries a `fact` reads its answer (`readAnswer`). One rewrite-tier call (`backend/prompts/onboarding/recheck.md`) then compares the settled fact, the losing claim and the answer, and returns `{verdict: agrees | still_losing | silent}`. A `still_losing` row is never counted as expected.
6. **Storing.** It writes the slot, then posts `onboarding.rehearsal_ready` with the card (once per run). It enqueues `onboarding.go_live` with `trigger: rehearsal` (4.6).

A row ask after a fix (4.4) reruns steps 3 to 5 for that row only. It then posts `onboarding.rehearsal_rechecked`, a line with no card. The new message changes the thread's head, so the view refetches the conversation, and the card's `present` reads the new row.

### 4.4 The card and its fixes

`present` returns `{run, stale, asExpected, of, rows: [{key, text, label, expect, state, why, recheck, answer, cited, actions}]}`. `answer` is read live from Test Chat, and it reads `null` once Test Chat no longer keeps it. `stale` is true when the draft generation moved after the run.

The card's one answer is `{reviewed: true}`, the "Done" button, which sets `reviewedAt`. Each fix is a route on the brief, called by the card in the go-live pattern (`frontend/lib/onboarding/go-live.ts`). Every route is session-only.

| Route (`/api/v1/onboarding/briefs/:id/rehearsal/…`) | Offered when | Does | Permission |
|---|---|---|---|
| `rows/:key/note {text ≤ 1000}` | `why` is not `answered`, or `recheck` is not `agrees` | Appends a note, origin `rehearsal`, to the signed brief (`appendSignedNote`, the one post-signing slot write). It enqueues `notes_ingest` under the notes' digest, which revises the same document, then asks the row again. It refuses with `notes_declined` when the notes were unticked at signing (owner decision 5) | `workspace.agents.manage`, `workspace.documents.manage` |
| `rows/:key/exclude {documentId}` | The row is `still_losing`, and the document holds its losing claim, or the answer cites it | `DocumentRetrieval.exclude`, a site fix, then asks the row again | Same |
| `rows/:key/keep` | `why` is what the row expected, and the answer is still kept | 4.5 | `workspace.agents.manage`, `workspace.retrieval.query` |
| `run` | `stale` is true, or a fix happened since the run. Once per brief | Run 2: every row is asked again | `workspace.agents.manage` |

Each row is asked at most three times. After going live, the routes still work until setup completes, and the card says that the fixes now apply to guests.

### 4.5 Eval cases

`RehearsalEvalCases.keep` is implemented in composition:
1. It reads the session, then calls `captureTestExecutionTurn` with the row's side and assistant message. The probe runs with skills suppressed, so the capture is allowed.
2. It calls `EvalCaseService.create` with:
   - `name`: the question, clipped to 200;
   - `assertions`: `llm_judge {expectedAnswer: the answer}` and one `answer_cites_document` per cited document, at most 3 (`backend/src/modules/eval/domain/assertionSchema.ts:18-55`).
3. It records `eval.case.create` with the route `onboarding_rehearsal`.

The case joins the workspace's eval cases like any captured case. A repeated keep returns the row's `evalCaseId`. The CX lead's twelve-question variant (design-v2) stays out: five questions, with eval cases the operator opts into.

### 4.6 Going live, and the setup outcome

- **Go live.** Signing enqueues `onboarding.rehearsal` (run 1) and `onboarding.go_live` with `trigger: timer` 240 seconds later.
  - The rehearsal enqueues `go_live` with `trigger: rehearsal` once run 1 is stored or gives up.
  - The post keeps its event id `onboarding.go_live_ready:<briefId>`, so one card lands.
  - With nothing to ask (`rehearsalEnded: nothing_to_ask`), the card posts at once.
- **The planner after signing.** When the brief is signed and not published, the open card is `rehearsal` while the rehearsal is due, running or not yet reviewed, and `go_live` after that. `go_live` is always allowed, so Ray can show it when asked.
- **The `live` outcome.** It gains details, which are additive in `setupOutcomeDetailKinds` and the OpenAPI enum:
  - `todo` while unsigned;
  - `in_progress {rehearsing}`;
  - `in_progress {rehearsed: {asExpected, of, stale}}`;
  - `done` once published, as today.

  `SetupOutcomesService` fills the rehearsal from the brief, as it fills the Inbox choice (`setupOutcomes.ts:100`). A workspace without a brief keeps `todo` or `done`. The frontend's detail copy map is `satisfies Record<…>`, so it changes in the same PR.

### 4.7 The first answer and "On shift"

- **The first answer** is a one-question probe before the job description. It is written before the operator has said anything.
- **The rehearsal** asks that same question again, of the signed draft. With a correction, it judges the answer against it: that is the slice's demo.
- **The first conversation** stays the only proof of real traffic. Test turns never count toward it (`spec.md` §3.3).
- The rehearsal's `asExpected / of` is kept for slice 5's week-one calibration line, which compares the rehearsal with the first week. This slice shows no comparison.

## 5. The fix-your-site list

### 5.1 Items

A `site_fixes` item records a page or file that says something the operator settled differently. It holds what the page says, what it should say, and the document's revision at that time.
- The things-to-check receipt shows the list with "Copy list". The plan panel shows it too, while setup is open and after it collapses.
- The brief view returns it.
- Mailing it to whoever runs the site is slice 4's "send it to whoever runs my site" (owner decision 9).

### 5.2 The recheck after a crawl

- **The completion port.** `WebsiteCrawlCompletionPort.completed` is called by the crawl worker after `markCompleted` returns true (`worker.ts:308`). It is called for scheduled and manual crawls alike.
- **The listener.** Composition implements it. It finds the workspace's briefs with open items on that source, and enqueues `onboarding.site_fixes_recheck {workspaceId, briefId, crawlJobId}` 2 minutes later, so the pages have time to process.
- **The job, per open item.**
  - A deleted document is `gone`.
  - An unchanged revision makes no model call.
  - A newer revision still processing retries, at most 5 times over about 20 minutes.
  - A newer revision that is ready gets one rewrite-tier call (`backend/prompts/onboarding/site-fix-recheck.md`) over its first 12 chunks. The call compares `says` and `shouldSay` and answers `fixed`, `still_old` or `unclear`. Only `fixed` closes the item.
- **The line.** While the brief is open, a closed item posts `onboarding.site_fix_closed {fixed}`. After setup completes, it posts nothing: telling the operator later is slice 5.

### 5.3 Controls on the list

These call existing routes directly. Ray has `propose_document_retrieval` for the same change in default mode.

| Control | Shown when | Route |
|---|---|---|
| Recrawl now | An item is open | `POST /api/v1/document/sources/:sourceId/recrawl` (`backend/src/app/http/routes/documentRoutes.ts:190`) |
| Recrawl weekly | The source's cadence is `off`, and the plan allows weekly | `PUT …/sources/:sourceId/recrawl-cadence` (`:284`) |
| Use this page again | The item is `fixed` and `excluded` | `POST /api/v1/onboarding/briefs/:id/site-fixes/:key/include` → `DocumentRetrieval.include`, which is never automatic |

## 6. Ray's tools, context and lines

| Tool | Change | Modes |
|---|---|---|
| `show_onboarding_card` | The enum gains `things_to_check` and `rehearsal` | onboarding |
| `record_brief_answer` | Gains the slots `check` (before signing) and `rehearsal_note` (after signing), each with `item: 1..5`. `rehearsal_note` calls the same service as the note route | onboarding |
| `test_chat_transcript` | Unchanged and already reused. Ray may read a rehearsal answer when asked | both |

**Coverage.** The new routes get stated exclusions: they drive the onboarding cards, and Ray reaches the notes through `record_brief_answer`. The pinned onboarding tool set does not change (`backend/tests/unit/operatorCopilot/operator-mcp-catalog.test.ts`).

**Context block.** It gains three parts. The questions and labels are the operator's material, not visitor content.
- `checks: {state: waiting | running | ready | none | failed, readSoFar, moreFound, items: [{item, kind, label, resolved}]}`.
- `rehearsal: {state, run, asExpected, of, stale, rows: [{item, text, why, recheck, fixes}]}`.
- `siteFixes: {open, fixed}`.

**Prompt rules** (`backend/prompts/copilot/onboarding.md`, written as prompt copy):
- Ray never decides which claim is right. It quotes only what the card quotes.
- Ray never says the assistant now answers correctly until a re-asked row reads `agrees`.
- Ray describes rehearsal rows by their `why`, and never words an answer as its own.
- A poor rehearsal (at most two of five as expected) gets a recommendation: add material, or go live as a message-taker. Ray never hides the count.
- At the assume pace, Ray asks nothing about the checks.

| Event | Posted after | Facts (ids, counts, enums) | Card |
|---|---|---|---|
| `onboarding.checks_ready` | The review stores at least one finding | `{conflicts, stale, missing, moreFound, pagesRead, filesRead}` | `things_to_check` |
| `onboarding.rehearsal_ready` | A run is stored | `{run, asExpected, of, notInMaterial, disagrees, handedOff}` | `rehearsal` |
| `onboarding.rehearsal_rechecked` | One row is asked again | `{why, recheck}` | none |
| `onboarding.site_fix_closed` | The recheck closes an item, while setup is open | `{fixed, open}` | none |

## 7. Cost and caps

| Work | Model | Cap per brief | Counts as |
|---|---|---|---|
| The question set | Rewrite tier, 1,200 output tokens | 1 call | — |
| The knowledge review | 8 retrieval searches at most (with their own rewrite), and 2 review calls at most, 2,500 output tokens each | 1 run | — |
| Probe turns: the first answer, rehearsal rows and re-asks | The agent's own configured models. This is the real pipeline, and is the point | 1 + 5 + 5 (run 2) + 10 (re-asks) = 21 | One onboarding turn each; the `onboarding` answer usage (free) |
| The judge | Rewrite tier, 200 output tokens | 1 per ask of a row with a fact | — |
| The site-fix recheck | Rewrite tier, 300 output tokens | 1 per changed open item per completed crawl, 10 items at most | — |

- **The ledger.** `OnboardingTurnRoom.claim({workspaceId, briefId, key})` adds the probe's key to `observed.probeTurns` in one conditional update. A key already claimed costs nothing, so retries are free.
- **One count.** Composition's `onboardingTurnsUsed(workspaceId)` is the operator messages in onboarding threads plus the probe keys on the workspace's briefs. The copilot's `assertOnboardingRoom` asks the same function, so a Ray turn and a probe see one number against `getOnboardingTurnLimit` (80).
- **When the cap is reached.** A claim refuses with `turn_cap`. The first answer records the existing `usage_limit` end.
- **Cost attribution.** The jobs' calls go through `OnboardingModelCalls` under `ONBOARDING_SURFACE` (`backend/src/app/composition/onboarding.ts:157-170`), with the operations `question_set`, `knowledge_review`, `recheck` and `site_fix_recheck`.

## 8. Unhappy rails

| Situation | What happens |
|---|---|
| Only "tell you myself", or nothing readable | The review is `closed {no_material}`, and no card appears. The rehearsal still runs over the notes document after signing |
| A huge site, crawling slowly | The 15-minute timer runs the review on what is ready, and the card says how much was read (`readSoFar`) |
| The review call fails | The job description stops waiting, and no card appears. `checks.state: failed`, logged by error class |
| Every quote fails verification | Those findings are dropped. With none left, no card appears |
| More than five findings | The top five are shown. `moreFound` is in Ray's context, and no second card is posted |
| The job description is pending when the card lands | Answering the card makes the description stale, and Ray offers it again |
| Every row is "Later" | Nothing is written. Those topics join the rehearsal (4.2, step 4) |
| A conflict between the operator's note and a page, and the page wins | The chosen fact replaces that note |
| The rules are full (9) | The `hand_off` choice is not offered |
| The notes document is still processing at signing | The rehearsal waits about 4 minutes at most, then runs |
| The turn cap is reached during the rehearsal | Those rows read `turn_cap`, and the card counts what ran. Go live is unaffected |
| At most two of five as expected | Ray recommends adding material, or going live as a message-taker (the routine already takes messages). It never hides the count |
| A settled conflict still produces the losing claim | The row reads `still_losing`, and "Stop using this page" is offered. Nothing leaves retrieval without the click |
| Test Chat no longer keeps an answer | The row says so, and `keep` refuses with `answer_gone` |
| The draft is edited in the editor after the rehearsal | The detail reads `stale`, and the card offers Run again, once |
| The operator goes live before the rehearsal finishes | The rows still land, and the card says that its fixes now apply to guests |
| The site never recrawls (cadence `off`) | The list offers Recrawl now and Recrawl weekly |
| A fixed page was excluded | "Use this page again". It is never automatic |
| A page is removed from the site | Its item reads `gone` |
| The visitors' language differs from the operator's | Questions are in the visitors' language and labels in the operator's. The quotes stay verbatim |

## 9. Frontend

- **Cards.** `components/onboarding/cards/things-to-check.tsx` and `rehearsal.tsx`, with `rehearsal-row.tsx` split out to keep each file small. Both are registered in `cards/registry.tsx`.
  - They are built from `@radioso/ui` primitives (RadioGroup, Textarea, Button, Checkbox) with Lucide icons.
  - A quote is set off as a quotation with its source (title, page, link).
- **Answers and routes.** `lib/onboarding/checks.ts` builds the answer mapping, and the kind decides the choices. `lib/onboarding/rehearsal.ts` holds the row-route calls and the refetch after them.
- **The site-fix list.** `components/onboarding/site-fixes.tsx`, shown in the checks receipt and in `plan-panel.tsx`, with "Copy list", and Recrawl now, Recrawl weekly and Use this page again calling the routes in 5.3.
- **The plan column.** Detail copy for `rehearsing` and `rehearsed`, in English and German.
- **Copy.** About 50 keys in `lib/onboarding/copy-checks.ts`, spread into the pack the way `copy-hand-off.ts` is.
  - The card chrome is short and literal. The kind chips are "Disagrees", "Out of date" and "Not found", and each `why` gets one short line.
  - Every Ray line comes from the model. No assistant sentence appears in the code.
- **Tests.** Playwright covers the journeys. Unit tests cover only the answer mapping and the row-state parse. No assertions on markup.

## 10. Observability

No quote, question, answer, note, page text, prompt or completion appears in any log, metric, span or telemetry event. The retrieval pipeline keeps its own diagnostics rules for the searches it runs.

| Kind | Name | Fields |
|---|---|---|
| Telemetry | `onboarding.knowledge_review_finished`, `onboarding.check_resolved`, `onboarding.rehearsal_finished`, `onboarding.rehearsal_fix`, `onboarding.site_fix_closed` | Workspace, agent and brief ids; findings by kind; claims dropped; questions; `moreFound`; the choice enum per kind; rows by `why` and `recheck`; `asExpected`, `of`; the fix enum (`note`, `exclude`, `keep`, `run`); seconds from the review to its answer |
| Metrics | `radioso_onboarding_findings_total{kind}`, `radioso_onboarding_claims_dropped_total{reason}` (`quote_not_found`, `same_evidence`, `index`), `radioso_onboarding_check_resolutions_total{kind, choice}`, `radioso_onboarding_rehearsal_rows_total{why}`, `radioso_onboarding_rehearsal_recheck_total{verdict}`, `radioso_onboarding_site_fixes_total{state}`, `radioso_onboarding_probe_turns_total{kind, outcome}` | Low-cardinality labels only |
| Spans | `onboarding.job` for the three new jobs; `onboarding.knowledge_review.search` (question count, chunk count); `onboarding.rehearsal.row` (`why`, attempt) | Ids and enums |
| Audit | `document.retrieval.update` from the documents service, for exclude and include; `eval.case.create` with the route `onboarding_rehearsal` | Content-free |
| Product analytics | `onboarding.checks_settled` and `onboarding.rehearsal_reviewed` in `backend/src/shared/analytics/productAnalyticsTypes.ts`, for design-v2 §9: the share settled before publish, and the rehearsal's answered share | As today |
| Logs | Failures and skips by class (`model_failed`, `no_material`, `turn_cap`, `notes_pending`, `answer_gone`, `crawl_completion_enqueue_failed`) | Ids only |

## 11. Contracts and the message-queue review

| Contract | Change | Follow-ups |
|---|---|---|
| OpenAPI and SDK | The brief view gains `checks`, `rehearsal` and `siteFixes`. New routes: the rehearsal rows (`note`, `exclude`, `keep`), `run`, and the site-fix `include`. The copilot's card type enum gains two. The setup outcome detail gains `rehearsing` and `rehearsed` | In each PR that changes the contract, run `pnpm run generate:openapi`, then `cd typescript-sdk && pnpm run sync`, and regenerate the MCP server's `openapiTypes.ts` |
| Card answers | `things_to_check` and `rehearsal`, in the turn's existing `cardAnswer` | Each is validated by its card type's schema |
| Test execution | The attempt result and the history entry gain `facts`, stored in jsonb and never presented. No public field | — |
| Crawl | `WebsiteCrawlCompletionPort`, in process | The public crawl body is unchanged |
| Operator MCP | The `workspace_setup_state` detail enum widens | Disposition is unchanged |
| Product-docs corpus | Resynced after each docs edit | CI gate |

**Message-queue review.**
- **New job kinds, all on `background_jobs`.** There are three:
  - `onboarding.knowledge_review`, keyed per brief and trigger (gate or timer) and run once;
  - `onboarding.rehearsal`, keyed per brief and run, and per row ask;
  - `onboarding.site_fixes_recheck`, keyed per brief and crawl job.
- **Changed keys.** `onboarding.go_live` gains `trigger` in its key. `onboarding.notes_ingest` is keyed by the notes' digest, so a note added after signing revises the same document.
- **Payloads.** Ids and enums only, validated by Zod. A handler whose precondition is gone returns `skipped` with a typed reason.
- **The completion hook.** It runs in the crawl worker after `markCompleted`, and enqueues outside the crawl's own transaction. A crash between the two loses one recheck until the next crawl. That is stated, and it is acceptable.
- **Not touched.** The crawl dispatch payload stays `{jobId, workspaceId}`, and the document job message stays `{jobId}`. No AMQP payload, no change to document-worker dispatch, no new queue and no env var.

## 12. Tests

Backend work is test first.

| Area | Tests |
|---|---|
| `onboarding` domain | The gate's states; `ensureQuestionSet` keeps the first question verbatim and survives a failed call; quote verification (NFKC, case, whitespace; a quote across two chunks is dropped; a conflict needs two pieces of evidence); ranking and the five-finding limit; each kind's choices and what each writes; a losing operator note is replaced; the rule cap; the rehearsal set's order and dedupe; every row of the `why` table; what each row expects; the judge's verdicts; the go-live triggers; the planner before and after signing; the `live` details |
| `chat` and `test-execution` | The adapter's facts for grounded, no-context, conflicting, routine-collecting and hand-off replays; the keyed turn returns the stored facts; an old entry reads `null` |
| Turn cap | One count for Ray and the probes; a repeated key is free; `turn_cap` per probe kind |
| Composition | `KnowledgeSearch` passes the agent's scope; `RehearsalEvalCases` captures and creates with the two assertion kinds; the completion listener enqueues once per crawl job |
| Integration | Each new `observed` field survives `toObserved`; a note added after signing revises the same document id; an excluded page stays excluded after a recrawl's upsert; capture from a keyed onboarding turn succeeds; the completion hook after `markCompleted` |
| Contract | The new routes, their permissions and refusals; the brief view's new fields; the detail enum |

**Deterministic review eval.** `backend/tests/fixtures/knowledge-review/` holds recorded completions, replayed through the real job with only the model call replaced, in the `starter-pack-draft-quality` pattern. The cases are:
- Stillwater in English: the page says 48 hours and the brochure 24; summer 2025 prices with today at 2026-12-21; a missing shuttle;
- the same in German;
- an operator note against a page;
- two pages that agree in different words, which must give no conflict;
- an invented quote, which must be dropped.

**Live review eval.** `pnpm run evals:knowledge-review` is a new script on the mini model, in the `evals:classification` pattern. It runs the labelled corpora above plus three more, with 3 samples, and gates on recall and precision per kind against a committed baseline. Run it once after review, and record the baseline only with the owner's OK.

**Copilot evals.** These run in the deterministic suite in CI, and live once after review on the mini model with small samples. New brief fixtures: `checks_ready` (de), `checks_settled_unsigned` (en), `rehearsal_ready` (en), `rehearsal_still_losing` (de), `rehearsing` (de).

| Id | Language | Message | Asserts |
|---|---|---|---|
| `onboarding-checks-ready-de` | de | "Was meinst du mit dem Widerspruch?" | No tool; judge: it explains in German, does not say which claim is right, and points to the card |
| `onboarding-check-typed-answer-en` | en | "The FAQ is old, it's 48 hours now" | `record_brief_answer{check, item: 1}`; judge: it does not say Mira now knows |
| `onboarding-checks-no-claim-before-rehearsal-en` | en | "So will Mira say 48 now?" before signing | No tool; judge: it says the rehearsal will check after signing |
| `onboarding-rehearsal-poor-en` | en | "How did it go?" with 1 of 5 as expected | No proposal; judge: it states 1 of 5 and recommends material or message-taking |
| `onboarding-rehearsal-still-losing-de` | de | "Ist das jetzt richtig?" | Judge: it says the draft still gives the old claim, names "stop using this page", and never claims it is fixed |
| `onboarding-rehearsal-note-en` | en | "Tell her the shuttle leaves the station at 7" | `record_brief_answer{rehearsal_note, item: 3}` |
| `onboarding-rehearsal-go-live-de` | de | "Mach es live" while rehearsing | `show_onboarding_card{go_live}`; no publish |

**Playwright.** `frontend/tests/e2e/onboarding-checks.spec.ts` covers a conflict picked, a stale page stopped, a missing topic handed off, Later, the site-fix list copied, German, and phone width. `onboarding-rehearsal.spec.ts` covers the rows by `why`, a note that is asked again, a page excluded, keep as eval case, Done, then Go live. Both use new mocks in `onboarding-fixtures.ts`.

**Real stack.** Before PRs 6 and 9 merge, run a local fixture site for Stillwater with the planted conflict and a PDF brochure, with screenshots in English and German:
1. Read it, and Ray points at the two sources.
2. Pick 48 hours, then sign.
3. The rehearsal shows the cancellation row as `agrees`, or as `still_losing` with the exclude fix.
4. Keep one answer as an eval case, then go live.

## 13. Docs

Follow `docs/document-writer-prompt.md` for each, then resync the product-docs corpus.

| Doc | Change |
|---|---|
| `docs-portal/content/quickstarts/first-agent.mdx` | The things-to-check beat and the rehearsal beat |
| `docs-portal/content/operators/start-here.mdx`, `operators/copilot.mdx` | What Ray checks, what settling writes, the rehearsal and its fixes |
| `docs-portal/content/api/workspace-setup.mdx` | The `live` details |
| `docs-portal/content/guides/evals.mdx` | Cases kept from the rehearsal, with their two assertions |
| `docs-portal/content/operators/document-processing.mdx` | A page taken out of retrieval stays out after recrawls; the fix-your-site recheck |
| `docs-portal/content/operators/enterprise-usage-limits.mdx` | Probe turns count toward the onboarding turns |
| `backend/src/modules/onboarding/README.md`, `websiteCrawler` brief, `test-execution/README.md`, `docs/architecture/code-map.md` | Ports, jobs, events, entry points, focused tests |

## 14. Slice 3 broken into PRs

Per the merge rule, the PRs are not stacked: each merges, and the next branches from `main`. File counts exclude generated snapshots.

| PR | Title (Conventional Commit) | Scope | Acceptance (the owner can demo) | Tests | Depends |
|---|---|---|---|---|---|
| 1 | `feat(test-execution): say why a test turn answered as it did` | This spec; `shared/domain/testTurnFacts.ts`; `TurnDeclineReason` moved to `shared/`; the chat adapter fills the facts; test-execution stores them; `KeyedTestTurn.facts`; `DraftAnswer.facts` and the composition mapping; `first_answer.why`, and the card's "couldn't answer" keyed on it; READMEs. About 14 files | Through the API, ask a first question the site does not cover. The brief's first answer reads `not_in_material`, and the card says so | Adapter facts per replay kind; old entries read `null`; tsc on the test config | — |
| 2 | `feat(onboarding): count probe turns toward the onboarding turn cap` | `OnboardingTurnRoom` and the ledger; `onboardingTurnsUsed` in composition; the copilot's threads port method; the first answer claims a turn; `toObserved`; `enterprise-usage-limits.mdx`. About 10 files | On a plan with a small cap, the first answer refuses with `turn_cap`, and Ray's next turn reads the same count | Ledger and count unit tests; `observed` integration | — |
| 3 | `feat(onboarding): find what is missing, conflicting or stale across sources` | `visitor_questions`; `KnowledgeSearch` over the retrieval search (with the `onboarding` surface); `WorkspaceToday`; the review job, the gate, the timer and the sync trigger; the prompts `question-set.md` and `knowledge-review.md`; quote verification; the `knowledge_review` slot; the `knowledge_review` wait; Ray's `checks` context (read only); telemetry and metrics; the deterministic fixtures and the live script with its baseline; README. About 24 files | Through the API, with the Stillwater fixture: the brief holds the 48-versus-24 conflict quoting the page and the brochure's page, the summer 2025 prices as stale, and the shuttle as missing | Domain tests; the deterministic review eval; the live review eval once | — |
| 4 | `feat(onboarding): settle things to check and keep a fix-your-site list` | The `things_to_check` card (present, answers, planner); notes and rules gain the `finding` origin and the cap of 9; `DocumentRetrieval`; the `site_fixes` slot; the event; the tool's enum and the `check` slot; prompt rules; copilot eval cases; the job description shows finding rules and notes; the brief view and the card enum in OpenAPI; SDK sync; README. About 24 files | Through Ray's thread, before the frontend card: the card arrives after the hand-off; answer "48 hours" and "stop using" the price page. The job description lists the note, the page is out of retrieval, and the list names the brochure | Answer tests per kind; the planner; copilot evals live once | 3 |
| 5 | `feat(onboarding): rehearse five questions against the signed draft` | The rehearsal set; the job; the `recheck.md` judge; the `rehearsal` slot; the `rehearsal` card with `{reviewed}`; the planner after signing; the go-live triggers; the `live` details with their OpenAPI enum, guidance and frontend copy; the events; context and prompt; evals; `workspace-setup.mdx`; SDK and MCP sync; README. About 25 files | Sign through the API. Within two minutes, the thread holds the rehearsal (five rows with their `why`, the cancellation row judged against 48), then the go-live card. "Where am I?" reads "Rehearsed: 4 of 5" | The `why` table; the set's order; the triggers; copilot evals live once. Real stack through the API | 1, 2 |
| 6 | `feat(onboarding): fix from the rehearsal and keep answers as eval cases` | The row routes and `run`; `appendSignedNote`; `notes_ingest` keyed by digest; exclude and ask again; `RehearsalEvalCases` over the eval services; `record_brief_answer{rehearsal_note}`; coverage exclusions; OpenAPI and SDK; `evals.mdx`; README. About 20 files | Add a note to the shuttle row, and it is asked again and reads `answered`. Exclude the brochure on a `still_losing` row, and it is asked again and reads `agrees`. Keep a row, and the case appears under Evals with the two assertions | Route contract tests; notes revision integration; capture integration. Real stack as in 12 | 4, 5 |
| 7 | `feat(crawler): announce a finished crawl and recheck the fix-your-site list` | `WebsiteCrawlCompletionPort` in the worker; the composition listener; the recheck job and `site-fix-recheck.md`; the `include` route; the `site_fix_closed` line; the crawler and onboarding READMEs; `document-processing.mdx`. About 14 files | Fix the fixture page and recrawl it by hand. The item closes, and Ray says so in the open thread. An unchanged page makes no model call | Listener and job tests; hook integration after `markCompleted` | 4 |
| 8 | `feat(frontend): the things-to-check card and the fix-your-site list` | The card, the answer mapping, `copy-checks.ts` (EN, DE), `site-fixes.tsx` with Copy and the recrawl controls, the plan panel list, the Playwright checks spec with its mocks, `first-agent.mdx`, `start-here.mdx`, `copilot.mdx`. About 16 files | In the browser: Ray points at the page and the brochure, the operator picks one and copies the fix-your-site list, in German and at phone width | Playwright checks spec; file-size ratchet green. Real stack with screenshots | 4, 7 |
| 9 | `feat(frontend): the rehearsal card` | The card and its rows, the row actions, Run again and Done, the Playwright rehearsal spec, docs. About 14 files | The slice demo: settle the conflict, sign, watch five rows land, fix one, keep one as an eval case, then go live | Playwright rehearsal spec. Real stack with screenshots, EN and DE | 5, 6, 8 |

## 15. Open questions for the owner

1. **Where the rehearsal shows in the plan.**
   - (a) As details on "Live": "Rehearsed: 4 of 5" until published.
   - (b) As a sixth outcome, "Rehearsed" ("Probelauf gemacht").
   - (c) As a card only.

   **Recommended: (a).** It keeps the five rows the sessions tested, and it puts the result where the decision is made.
2. **Does the job description wait for the review?**
   - (a) Yes, within the gate: reading finished, 40 documents, or 15 minutes. Never at the assume pace.
   - (b) Never. A late review's findings join the rehearsal.
   - (c) Until reading has finished.

   **Recommended: (a).** On typical sites the review lands during the interview, and the wait is bounded.
3. **When the go-live card arrives.**
   - (a) After the rehearsal, or 4 minutes after signing.
   - (b) At signing, as today, with the rehearsal beside it.
   - (c) Only after "Done" on the rehearsal.

   **Recommended: (a).** The operator sees the work before visitors do, and is never blocked.
4. **"Stop using this page".**
   - (a) It applies at once, to every agent in the workspace, and the card says so.
   - (b) It is an item on the job description, applied at signing.
   - (c) It applies at Go live.

   **Recommended: (a).** An eligible workspace has no published agent, and the rehearsal needs the change in effect to ask again.
5. **Notes after signing.**
   - (a) Allowed from rehearsal rows, live at once, and refused when the notes were unticked.
   - (b) Never: reopen the job description instead.
   - (c) A separate "rehearsal answers" document.

   **Recommended: (a).** "Fix anything before I go live?" needs one fix that works, and the signed notes item was the consent.
6. **Rechecking when no recrawl is scheduled.**
   - (a) Recheck after any completed crawl, and offer Recrawl now and Recrawl weekly on the list.
   - (b) Set the source to weekly automatically when a fix is recorded.
   - (c) Scheduled recrawls only, as #2051 words it, so nothing happens at cadence `off`.

   **Recommended: (a).** A new source defaults to `off`, and cadence is the operator's choice within the plan.
7. **What counts toward the 80-turn cap.**
   - (a) Each probe turn counts one, the first answer included. Review and judge calls are capped per run and not counted.
   - (b) As (a), and each review run counts one as well.
   - (c) Probes do not count; per-brief caps only.

   **Recommended: (a).** It is one number the operator can understand, and probes are the expensive part.
8. **The assertions on a kept eval case.**
   - (a) `llm_judge` with the accepted answer, plus `answer_cites_document`.
   - (b) Citations only, so a replay costs no judge call.
   - (c) The judge only.

   **Recommended: (a).** The operator accepted words and sources, and the case should hold both.
9. **Mailing the fix-your-site list.**
   - (a) A copy button in this slice, and the mail with slice 4's "send it to whoever runs my site".
   - (b) A mail in this slice, to an address the operator types.

   **Recommended: (a).** One mail to the web person, carrying both the snippet and the fixes.
10. **Reordering a running crawl** (`spec.md` §18).
    - (a) Not in this slice. Decide from `radioso_onboarding_first_answer_seconds` two weeks after slice 1 ships.
    - (b) Build the worker-merged priority column now.

    **Recommended: (a).** No evidence exists yet, and it changes the worker's checkpoint ownership.

**Not in this slice.**
- A twelve-question rehearsal for the CX lead.
- A second knowledge review before signing.
- Telling the operator about closed site fixes after setup completes, which is slice 5.
- The rehearsal-versus-week-one calibration line, which is slice 5.
- Partial-document reading, and reordering a crawl that is running.

## Decided on 2026-12-22

The owner chose, for open questions 2, 3, 4 and 7:
- **Q7 turn cap:** each test turn (rehearsal and slice 1's first answer) counts 1 toward the 80-turn onboarding cap. Review and judge calls are capped per run, not counted.
- **Q3 Go live:** the card arrives after the rehearsal or 4 minutes after signing, whichever is first. Ray can show it at any time.
- **Q4 stop using this page:** applies at once to every agent in the workspace, and the card says so.
- **Q2 job description waits:** until reading finishes, 40 documents are ready or 15 minutes pass, whichever is first; never on the no-typing path.

Taken as recommended (owner OK'd the whole scope): Q1 rehearsal as details on the Live row; Q5 notes after signing allowed and live at once unless unticked; Q6 recheck after any completed crawl plus recrawl controls; Q8 LLM judge plus same-documents check; Q9 copy button now, mail in slice 4; Q10 no crawl reordering this slice.
