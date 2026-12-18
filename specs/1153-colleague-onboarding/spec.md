# Feature Specification: Colleague onboarding (Ray sets up a named assistant)

**Branch**: `jerusalem-v1/onboarding-process-design` (spec only)
**Created**: 2026-12-16
**Status**: Approved (owner decisions 2026-12-15 to 2026-12-17, section 19)
**Issues**: #1153 (epic); slices #2049, #2050, #2051, #2052, #2053; related #2054, #2047. Replaces the wizard issues #1159, #1160, #1161 and #1162, which were never built and are closed.
**Input**: `.context/onboarding-research/design-v2-fable.md` (with the owner decisions of 2026-12-15 and 2026-12-16), the clickable mockup used for the moderated sessions (kept outside the repository), the three spikes and `current-state.md`. A new operator gives Ray their material, answers three questions, hears the assistant's first real answer, picks its voice and name, signs one job description, goes live and talks to the assistant on their phone.

Citations are `path:line` from the repo root, read on `main` at `f510ba2740`. Examples use the invented Stillwater Retreat (`stillwater.example`) and its assistant, Mira.

## Decisions at a glance

| # | Decision | Section |
|---|----------|---------|
| D1 | A new `backend/src/modules/onboarding/` owns the brief, the interview graph, the five setup outcomes and the onboarding jobs. It imports no other module's internals and never imports `operatorCopilot`. Composition implements its ports | 1 |
| D2 | One brief per agent (`onboarding_briefs`), with typed slots (`onboarding_brief_slots`) and the sources the operator gave (`onboarding_brief_sources`). The brief is bound to one operator and one Ray conversation | 2 |
| D3 | Purpose lives on the brief. At sign-off it is written into the agent's `customInstruction` (draft) and, for the default agent, into `workspace_setup_state.purpose`, which gets its first writer | 2.5 |
| D4 | Five outcomes replace the six steps: Job description signed, Reading finished, Hand-off tested, Live, First conversation. The API change is additive: the old step fields stay, marked deprecated, and are computed from the new derivation | 3 |
| D5 | "First conversation" counts a production conversation on the agent's `anonymous` or `website_embed` channel that got a reply from the agent. Test Chat, Ray probes and API channels never count | 3.3 |
| D6 | The first source can be a URL, uploaded files, pasted text or "I'll tell you myself", mixed in any order. One reading pipeline: everything becomes documents, and one source-neutral "first read" job turns the first excerpts into typed findings with page or document+page references | 4 |
| D7 | A crawl is seeded at creation through `checkpoint.queuedUrls` with the pages the model ranked for the operator's question, then the rest shallowest first. It starts when the question is known or 60 s after the URL, whichever is first. A running crawl is never reordered in slice 1 | 4.3, 4.4 |
| D8 | Every crawl start, recrawls included, is capped at the plan's room through the existing `DocumentCapacityReadPort`, crediting the source's own stored pages. A refused reservation mid-crawl ends the crawl cleanly as limited by plan | 4.5 |
| D9 | The first answer is a Test Chat turn on the draft, run by a job once its gate is met. A document is `ready` only as a whole, so a large PDF delays the answer; the interview fills the time and the card arrives by event. No page-range-first reading in slice 1 | 4.6, 4.7 |
| D10 | Ray's onboarding mode is decided per conversation by the brief binding. Mode adds a prompt section and narrows tools through a descriptor field `modes`, whose default is the default mode only, so new tools never leak into onboarding | 5 |
| D11 | Four thin Ray tools: `add_brief_source`, `record_brief_answer`, `show_onboarding_card`, `propose_job_description`. The turn budget stays at six steps | 5.4 |
| D12 | Cards are generic Ray message attachments (`copilot_message_cards`) with contributed card types. One presenter builds a card from server state for both the live stream and reload, so there is one producer | 6 |
| D13 | A card answer is sent as a Ray turn with a typed `cardAnswer`. It is recorded before the model runs, so a click is never re-interpreted by the model | 6.2 |
| D14 | Server-written Ray messages come from a `copilot.proactive_message` background job: one no-tools model call over typed facts, run under the conversation's turn lock. The open thread polls; realtime adds nothing new in slice 1 | 6.3, 6.4 |
| D15 | The job description is one first-party proposal, `onboarding_bundle`, with a composite version token and one transactional apply. Apply accepts the unticked item keys. No migration is needed for the target type | 7 |
| D16 | The greeting on the job description is the draft exact greeting in the visitors' language, not `greetingInstruction`: the owner signs the words visitors see, and they ship with Go live | 7.4, 10 |
| D17 | Go live is the operator's click: the card calls the existing candidate and publish routes, then enables the chat link with `PUT /agents/:id`, in that order. Ray never publishes and never sees the token | 8 |
| D18 | "Was that you?" is stored on the brief (`first_conversation_id`, `first_conversation_by`). No attribute definition | 9 |
| D19 | Hand-off tested stays amber in slice 1, with a typed detail from `notification_deliveries`, including the `log` driver's `not_dispatched`. Green needs the receipt link of slice 2 | 3.1, 9 |
| D20 | Name, voice samples and name ideas are generated in the visitors' language, detected and passed explicitly. `customInstruction` is budgeted: purpose 600, voice 800, the operator's own adjustment 300 characters | 10 |
| D21 | Ray's server-written lines are generated from typed facts only, never from visitor or document text, so no visitor content enters Ray's thread | 6.3, 9 |
| D22 | Onboarding jobs run on the shared `background_jobs` table. No new queue, no AMQP payload, no document-worker or crawl dispatch change | 14 |
| D23 | No periodic task in slice 1. The open thread's `sync` call reconciles external state; a timer arrives with slice 5 | 6.4 |
| D24 | The frontend replaces the `FirstRunExperience` takeover slot with a full-page thread and plan column, built from an extracted Ray thread, `ChatTurn`, `ChatComposer` and the shared primitives. The Radioso sample documents go | 12 |

## Where the code disagreed with the inputs

| Input said | Code says | This spec |
|---|---|---|
| Spike-golive: Test Chat satisfies the `conversation` step. Spike-knowledge: it never does | Both counts have no channel filter (`backend/src/db/repositories/conversationRepository.ts:540-555`). Dashboard Test Chat runs the replay runner with `conversationDurability: "ephemeral"` (`backend/src/modules/chat/services/workbenchReplayRunner.ts:468-475`), whose repository writes nothing and answers 0 and `false` (`backend/src/modules/chat/services/chatTurnEffectProfile.ts:51-67`). The Test Chat greeting writes no conversation either (`chatBootstrapService.ts:97-200`). Ray's `test_agent_turn` goes through `turnRunner.run` with `operator_copilot_probe` and persists a row (`backend/src/modules/operatorCopilot/services/agentTurnProbeService.ts:37-54`); so do `POST /assistant` calls that pass `sourceContext.surface: "authenticated_chat"` (`backend/src/app/http/routes/assistantRoutes.ts:108`) | Spike-knowledge is right about Test Chat; spike-golive is right that the count is unfiltered. A Ray probe flips `hasCompletedChat` and `shouldShowFirstRun` today. D5 fixes it |
| A new proposal target type needs a migration | Migration 254 replaced the closed list with an identifier CHECK (`backend/src/db/schema.sql:2621`) | Code-only target type (D15) |
| The card needs `PUBLIC_CHAT_BASE_URL` | That variable builds only the default agent's URL on the settings read (`backend/src/modules/settings/services/platformSettingsService.ts:592-598`). The per-agent link is built in the browser from `window.location.origin` and the agent's token (`frontend/lib/api-types.ts:743-746`), and session principals receive the token (`backend/src/app/http/routes/agentRoutes.ts:214-238` strips it only for machine principals) | The card reuses the per-agent derivation. No env var |
| Mockup: voice becomes `greetingInstruction`; the name "applies at once" | `greetingInstruction` (200) is live and steers a generated greeting (`backend/src/modules/agents/agentInputSchema.ts:69`, `:174-179`). Exact greeting words are per-locale, revisioned draft content (`backend/src/shared/domain/exactContent.ts:21-37`, `backend/src/app/http/routes/agentRevisionRoutes.ts:18-21`) | D16. The name applies at sign-off, which is live but invisible until Go live on a new agent |
| Mockup: "The label 'AI assistant' is fixed" | The chip label and disclaimer are copy keys an operator can replace per agent (`frontend/lib/embed-widget.ts:253-254`, `backend/src/modules/agents/agentInputSchema.ts:96`) and anyone can replace through the hosted page's `?copy=` parameter (`frontend/app/chat/[token]/page.tsx:13-17`). Empty values are ignored, so it cannot be blanked (`frontend/lib/embed-widget.ts:331-342`) | Owner decision 1 |
| #1935 page reading rescues scanned PDFs | The parser refuses a PDF with no text layer as `empty_content` (`packages/document-parser/index.js:68-81`) in the materialize stage (`backend/src/modules/documents/services/documentSourceContentService.ts:1,23`), before the page-reading stage runs | A Ray rail in slice 1; owner decision 4 |
| A running crawl can be reprioritised | The worker is the only writer of `checkpoint_json` (CAS on attempt count, `backend/src/db/repositories/websiteCrawlJobRepository.ts:338-354`), and a paused job keeps writing until its claim is released (`:293-336`) | D7: seed at creation only |
| The site analysis gives name, voice and gaps | It returns name, instruction, greeting, locale, privacy URL and contact email, and no page text (`backend/src/modules/agentWizard/contracts.ts:36-53`) | A source-neutral first read (4.2); the wizard's page fetch is exported |
| Onboarding turns are cheap | A Ray turn reserves `copilot_turn` (`backend/src/modules/operatorCopilot/service.ts:758-763`), weighted 0.5 conversations; the free plan has 50 a month (`ee/packages/plan-catalog/src/plans.json:5,13`) | Owner decision 2 |
| Cards localise like the mockup's German view | The dashboard has no interface localisation; only visitor surfaces carry locale packs (`frontend/lib/embed-locale-packs.ts`) | Owner decision 5 |
| A timer can bring Ray back | Periodic tasks run in the worker and, on cloud, are driven by Cloud Scheduler (`backend/src/app/composition/applicationModule.ts:353-383`) | D23 |

## 1. Modules and boundaries

```
                frontend: OnboardingView ── REST ──┐
                                                   v
operatorCopilot ──declares ports──> composition <── implements ── onboarding ports
 (modes, cards, proactive messages,  (app/composition/onboarding*.ts,      |
  bundle adapter, 4 thin tools)       builtIn/onboardingModule.ts)          | narrow ports, one per need
                                          |                                 v
                          wires implementations over public.ts of:  agentWizard (key pages), websiteCrawler (discover, seed, cap),
                          documents (excerpts, status), test-execution (draft turn), agentStarterPack (draft, fallback),
                          agents (facts, writers), chat (hand-off resolver), conversations and deliveries (repositories)
```

| Module | Knows | Must not know | Ports it exposes (consumer) | Ports it consumes |
|---|---|---|---|---|
| `onboarding` (new) | Brief and slot schemas, origins and statuses; the interview graph (which card may follow which); the five outcome rules; the first-answer gate; job kinds and their typed results; which bundle items are draft and which are live; its own prompts under `backend/prompts/onboarding/` | Ray, tools, proposals, cards, prompts for chat, Express, Postgres, crawler mechanics, parsing, how a test turn runs, mail drivers | `OnboardingService` (routes, composition), `SetupOutcomesReader` (workspace summary, setup-state route, Ray context), `OnboardingModeReader` (Ray mode port), `OnboardingBundle` (bundle adapter port) | `BriefStore`, `KeyPageReader`, `SiteUrlDiscovery`, `CrawlStarter`, `DocumentIntake`, `DocumentExcerpts`, `SourceProgress`, `DraftAnswerProbe`, `PackDrafter`, `AgentFacts`, `HandoffFacts`, `VisitorConversationFacts`, `ModelCalls`, `OnboardingMessages`, `JobQueue` |
| `operatorCopilot` (extended) | Modes and their prompt sections; tool narrowing; generic message cards and card answers; proactive messages; the `onboarding_bundle` adapter as a thin mapping | Slot schemas, outcome rules, sources, crawl or document details | `CopilotProactiveMessages` (composition), the card-type contribution contract (composition) | `CopilotTurnModePort`, `CopilotOnboardingPort` (tools), `CopilotOnboardingBundlePort` (adapter), declared in `operatorCopilot/contracts/onboardingAuthoring.ts` |
| `agentStarterPack` (extended) | Optional procedure, facts and language on the draft; one repair pass; the message-taking routine's fixed structure; `routineOrigin` | Briefs, Ray, onboarding | `StarterPackDraftService.draft` (unchanged name, wider input) | Unchanged plus a `FallbackRoutineTextWriter` model port |
| `websiteCrawler` (extended) | Seed URLs at creation; discovery of a site's URLs; the allowance cap | Why pages are seeded | `enqueue({..., seedUrls})`, `discoverSiteUrls`, `limitedByPlan` on the job | `DocumentAllowancePort` |
| `agentWizard` (refactor) | Fetching a homepage and its key pages | Onboarding | `readKeyPages(url)` in `public.ts`; the analysis uses it | Unchanged |
| `documents` | Nothing new; an excerpt read over existing chunk reads | Onboarding | Existing services, reached by composition | — |
| `agents` | Nothing new | Onboarding | Existing services; transaction-bound writers built in composition | — |
| Composition | Which implementation backs each port; the bundle's unit of work; job handler registration; the application module | Product rules | — | Everything above |

**Dependency direction.** `onboarding` imports only `shared/` and the `public.ts` or `contracts/` types of narrower modules (`agentStarterPack`, `routines` types). Nothing imports `onboarding` except composition and its repository adapters in `src/db/repositories/`, which import only its `contracts/`. `operatorCopilot` gains no module import. The rules that hold: `no-cross-module-internals` and `no-domain-module-imports-operator-copilot` (`backend/dependency-cruiser.config.cjs:31-58`), `no-direct-crawler-package-imports` (`:60`), and the architecture ratchet's no-new-cycle-edge rule (`backend/scripts/checkArchitectureRatchet.mjs`). Each backend PR runs `cd backend && pnpm run lint`.

**What moves.** `deriveWorkspaceSetupGuidance` (`backend/src/modules/operatorCopilot/context/workspaceSetup.ts:28-56`) moves into `onboarding` as `setupOutcomes.ts`. The copilot keeps rendering the block and the `workspace_setup_state` tool.

## 2. Data model

One migration, `292_onboarding_briefs.sql` (renumber at PR time; 291 is the latest on `main`). Run `pnpm run db:types` and `pnpm run db:schema` (`backend/package.json:50,56`) and commit both snapshots.

### 2.1 `onboarding_briefs`

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `workspace_id` | uuid NOT NULL, FK `workspaces` ON DELETE CASCADE | |
| `agent_id` | uuid NOT NULL UNIQUE, FK `agents` ON DELETE CASCADE | One brief per agent |
| `operator_user_id` | uuid NOT NULL | The operator whose thread this is |
| `copilot_conversation_id` | uuid UNIQUE NULL, FK `copilot_conversations` ON DELETE SET NULL | A deleted thread leaves the brief; the next visit opens a new thread bound to it |
| `version` | integer NOT NULL DEFAULT 1 | Bumped by every slot or source write |
| `operator_language`, `agent_language` | text NULL, ≤ 35, BCP 47 | Passed explicitly to every prompt |
| `signed_at`, `signed_by_user_id`, `signed_version`, `signed_proposal_id` | NULL | Set in the bundle's transaction |
| `setup_completed_at` | timestamptz NULL | Set when "was that you?" is answered; ends onboarding mode |
| `first_conversation_id` | uuid NULL, FK `conversations` ON DELETE SET NULL | Erasure nulls it; no visitor content is stored |
| `first_conversation_by` | text NULL CHECK `IN ('operator','visitor')` | |
| `first_conversation_answered_at` | timestamptz NULL | |
| `observed` | jsonb NOT NULL DEFAULT `'{}'` | Reconcile snapshot: outcome states and fired transitions, ids only |
| `created_at`, `updated_at` | timestamptz | |

Partial index `onboarding_briefs_open_idx (workspace_id) WHERE setup_completed_at IS NULL`.

### 2.2 `onboarding_brief_sources`

`id`, `brief_id` (FK CASCADE), `kind` CHECK `IN ('website','file','text','tell_myself')`, `document_source_id` (FK `document_sources` SET NULL), `document_id` (FK `documents` SET NULL), `crawl_job_id` (SET NULL), `submitted_at`, `before_first_question` boolean. Material read (3.1) derives from these rows.

### 2.3 `onboarding_brief_slots`

PK (`brief_id`, `slot_key`). `slot_key` CHECK `^[a-z][a-z0-9_]{0,62}$`, so later slices add slots without a migration; the closed set and each value's Zod schema live in `onboarding/contracts/slots.ts`. `value` jsonb, `origin` CHECK `IN ('source','operator','operator_choice','operator_kept','assumed','generated','fixed')`, `status` CHECK `IN ('pending','proposed','settled','skipped','declined')`, `source_ref` jsonb NULL, `updated_at`.

`source_ref` is one of `{kind:"page", documentId, url}`, `{kind:"document", documentId, page: int|null}` or `{kind:"operator", copilotMessageId}`. A missing row means unknown.

| Slot | Value | Written by | Becomes |
|---|---|---|---|
| `business_name` | `{text}` | first read | Job description header, name ideas |
| `agent_language` | `{tag}` | first read, through the existing `ResponseLanguageDetector` | Language line, `assistantDefaultLocale`, every visitor-facing generation |
| `contact_email` | `{email}` | first read | Slice 2's hand-off guess |
| `likely_questions` | `{items ≤ 3}` | first read | Guess chips on the first question |
| `needs_person` | `{items ≤ 2: situation, quote}` | first read | Ray's guess in the procedure question |
| `first_question` | `{text, language}` | operator | Page ranking, first answer, purpose |
| `first_answer` | `{testSessionId, attemptId, readSoFar, cited}` | job | First-answer card. The answer text stays in Test Chat's store under its retention |
| `first_answer_verdict` | `{verdict: right \| not_quite, correction?}` | operator | A note |
| `voice_options` | `{voices[3], names[3], noVoiceInSource}` | job | Voice and name cards |
| `voice` | `{index, label, line, greeting, sample, adjustment?, sourceRef?}` | operator or assumed | Voice part of `customInstruction`, exact greeting |
| `name` | `{text}` | operator | Agent `name` |
| `procedure` | `{text}` | operator | Routine draft |
| `routine` | `{draft, origin: drafted \| repaired \| fallback, validation}` | assemble job | Bundle routine item |
| `never_list` | `{items: [{itemKey, directive, origin, kept}]}` | assemble job, then operator | Bundle directive items |
| `purpose` | `{text ≤ 600}` | assemble job, in the operator's language | Purpose part of `customInstruction`, setup purpose |
| `notes` | `{items: [{text ≤ 1000, origin}]}` | operator | "Notes from you" document |

Slot values hold the operator's own business facts and Ray's suggestions. No slot holds visitor content.

### 2.4 `copilot_message_cards` (owned by `operatorCopilot`)

`id`, `workspace_id`, `conversation_id` (FK `copilot_conversations` CASCADE), `message_id` NULL (FK `copilot_messages` CASCADE, attached at terminal persistence like proposals), `card_type` CHECK identifier pattern, `card_ref` jsonb (small, for example `{briefId, slot}`), `answered_at`, `answer_message_id`, `created_at`. Index on `(conversation_id, created_at)`.

### 2.5 Where purpose lives

| Place | Role after this work |
|---|---|
| `onboarding_brief_slots.purpose` | The draft and signed purpose, per agent |
| `agents.custom_instruction` (draft) | The behaviour: the signed purpose and voice, released at Go live |
| `workspace_setup_state.purpose` | Written at sign-off when the brief's agent is the default agent, so existing API readers see it. Its description changes to "the default agent's signed purpose". No outcome reads it |

**Erasure and export.** Briefs cascade with the agent and the workspace. The schema contract tests that ask every conversation-keyed column for an eraser or a stated reason get one entry: `first_conversation_id`, `ON DELETE SET NULL`, no content.

## 3. Setup outcomes

### 3.1 The five outcomes

Each outcome has `state` (`todo`, `in_progress`, `done`) and a typed `detail`. The plan column shows empty, amber and green. Labels are the mockup's; "Reading finished" replaces "Website read" (owner decision 3).

| Id | Label (en / de) | `done` when | `in_progress` details | Sources (all scoped to `workspace_id` and the brief's `agent_id`) |
|---|---|---|---|---|
| `job_description_signed` | Job description signed / Stellenbeschreibung abgezeichnet | `onboarding_briefs.signed_at IS NOT NULL` | `drafting` (a slot settled), `ready_to_sign` (bundle proposal pending), `stale` | `onboarding_briefs`, `onboarding_brief_slots`, `copilot_proposals.status` |
| `material_read` | **Reading finished** / Lesen abgeschlossen (was "Website read") | Every brief source is terminal and at least one produced a `ready` document, or "tell you myself" notes are settled | `reading {pagesReady, pagesKnown}`, `processing_file {documentId}`, `limited_by_plan`, `nothing_readable` | `onboarding_brief_sources`; `website_crawl_jobs.status` and checkpoint counts; `documents.status`, `failure_reason` per source or id |
| `hand_off_tested` | Hand-off tested / Übergabe getestet | Slice 2: a receipt confirmed through the signed link | `destination_only`, `notice_sent`, `mail_not_sent` (latest row `not_dispatched`), `notice_refused` (`skipped_*`, `failed`). `todo` = `no_hand_off` | Destination: `ConfiguredContactDeliveryResolver.resolveForAgent` (`backend/src/modules/chat/services/actions/contactSendActionHandler.ts:177-243`), which counts the owner fallback. Proof: `notification_deliveries nd JOIN conversations c ON c.id = nd.conversation_id WHERE nd.agent_id = $a AND nd.kind IN ('handoff','contact_request') AND c.purpose = 'production'`, latest row by `created_at` (index `notification_deliveries_agent_idx`, `backend/src/db/schema.sql:10001`) |
| `live` | Live | `AgentRevisionRuntimeRepository.isPublished` (`backend/src/db/repositories/agentRevisionRuntimeRepository.ts:52`) | `done` with detail `no_public_door` when neither `surfaceSettings.anonymousChat.enabled` nor `websiteEmbed.enabled` | Agent revision state; agent surface settings |
| `first_conversation` | First conversation / Erstes Gespräch | 3.3 | `done` details: `unconfirmed`, `by_operator`, `by_visitor` | `conversations`, `messages`, `onboarding_briefs` |

**The `notify_destination` fix.** `getOutcomeFlags` reads `workspace_webhook_destinations` (`backend/src/db/repositories/workspaceSetupStateRepository.ts:66-80`), a table the hand-off path never writes. Both its flags now come from the resolver and the delivery query above.

**Workspaces without a brief.** The setup agent is the agent of the workspace's open brief, else the default agent, else none (every outcome `todo`). Material read then takes every source in the workspace.

### 3.2 The old steps

`GET /workspace/setup-state` and `GET /workspace/summary` keep their step fields, marked `deprecated` in OpenAPI, and compute them from the outcomes: `purpose` ← `job_description_signed` or a non-empty purpose; `documents` ← a ready document; `conversation` ← `first_conversation`; `directives_or_routines` unchanged; `notify_destination` ← a destination exists; `credential` unchanged. New fields: `agentId`, `outcomes[]`, `skippedOutcomes[]`, and `onboarding: {state: eligible | open | done | ineligible, briefId}` on the summary. `shouldShowFirstRun` stays and means `state ∈ {eligible, open}`. A workspace is `eligible` when it has no brief, has not dismissed setup, has no published agent and has no conversation counted by 3.3. Additive rather than replaced: replacing would be a breaking SDK change.

### 3.3 What "First conversation" counts

```
EXISTS (SELECT 1 FROM conversations c
        WHERE c.workspace_id = $w AND c.agent_id = $a AND c.purpose = 'production'
          AND c.source_channel IN ('anonymous', 'website_embed')
          AND EXISTS (SELECT 1 FROM messages m
                      WHERE m.workspace_id = $w AND m.conversation_id = c.id
                        AND m.role = 'assistant' AND <source is not human-authored>))
```

Index `idx_conversations_workspace_agent_updated_id`. `anonymous` is the hosted link and `website_embed` the embed (`backend/src/modules/settings/domain/publicChatSession.ts:29`). A public session needs a published agent (spike-golive §1), so no separate revision check is needed. Excluded: `OPERATOR_TEST_SOURCE_CHANNELS` and `AGENT_SOURCE_CHANNELS` (`backend/src/shared/domain/conversationSource.ts:11-19,36-38`), the legacy `authenticated_chat` rows, and teammate takeover messages (`backend/src/shared/domain/messageAuthorship.ts:22`). Email, Slack, WhatsApp and voice join when their slices bring them into onboarding. The activation metric (the first outside visitor) is this query minus the brief's conversation marked `by_operator`.

### 3.4 Consumers and contracts this touches

| Where | Change |
|---|---|
| `backend/src/modules/workspace/services/workspaceSummaryService.ts:50-106` | Reads `SetupOutcomesReader`; `hasCompletedChat` and `shouldShowFirstRun` follow 3.3 |
| `backend/src/app/http/routes/workspaceRoutes.ts:28-32,75-88`, `openapi/schemas/identitySchemas.ts:145-175`, `openapi/paths/workspacePaths.ts:39-55` | New fields; deprecated step fields; `skippedOutcomes` on PATCH |
| Ray: `context/workspaceSetup.ts`, `dashboardLinks.ts:67-84`, `tools/workspaceSetupState.ts`, `services/emptyStateService.ts`, `openapi/paths/copilotPaths.ts:4,13`, `backend/prompts/copilot/system.md:32-38` | Block, tool output and empty-state chips switch to outcome ids |
| Operator MCP | `workspace_setup_state` output schema changes; disposition and provenance entries stay |
| Snapshots | `cd typescript-sdk && pnpm run sync`; regenerate `packages/radioso-mcp-server/src/generated/openapiTypes.ts`; resync `packages/product-docs/src/generated/corpus.json` after the docs edits |
| Tests and fixtures | `tests/support/inMemoryWorkspaceSetupState.ts`, `tests/fixtures/copilot-evals/cases.ts` setup cases, `copilot-setup-context`, `copilot-empty-state*`, `workspace-summary-*` and the summary contract test |
| Frontend | `frontend/lib/api-workspace.ts:8-21,63-70` step union, `frontend/lib/onboarding.ts`, analytics names in `backend/src/shared/analytics/productAnalyticsTypes.ts:15-20` |

## 4. Knowledge path: any first source

### 4.1 The Sources card

| Choice | Path | Limits |
|---|---|---|
| A URL (the signup email's domain is offered as a button and never run on its own) | `add_brief_source` or the card: site read, discovery, seeded crawl (4.3) | Crawl caps (4.5); the site read is limited to 3 URLs per brief per hour, since the wizard's HTTP limit (`backend/src/modules/agentWizard/routes.ts:33-38`) does not apply to a service call |
| Upload files: PDF, DOCX, XLSX, TXT, MD (`packages/document-parser/index.d.ts:1`) | The existing `POST /documents/import`; the card answer then carries the document ids | 10 MiB a file (`backend/src/app/config/env.ts:448`), 20 uploads a minute per workspace (`:368`), one document reservation per file before parsing (`backend/src/app/http/routes/documentRoutes.ts:419-428`) |
| Paste text | `POST /documents` inline text, titled by the operator or "Pasted text" in their language | The inline document limits |
| "I'll tell you myself" | A `tell_myself` source; the interview's answers become the notes document at sign-off | — |
| WordPress | A link to the companion's setup page only (slice 4) | It needs a plugin install, so it is not a first source |

More sources can be added at any time, by typing or from the plan column. The interview runs while anything processes.

### 4.2 The first read: source-neutral typed findings

Job `onboarding.first_read` (rerun mode, keyed by brief) runs when a source is added and again when a document first becomes ready. Its input excerpts carry their references:

- **URL:** the homepage and up to 9 key pages through `agentWizard.readKeyPages` (the fetch now inside `analyzeWebsite`, `backend/src/modules/agentWizard/service.ts:419-640`), available in seconds and before ingestion;
- **files and text:** the first 12 ready chunks per document, with page numbers for PDFs, through `DocumentExcerpts` (the reads `document_chunks` already uses);
- **tell myself:** the settled interview answers.

Prompt `backend/prompts/onboarding/first-read.md`, mini tier. `operator_language` is passed in. `agent_language` comes from the detector over the excerpts and is passed in too. Output, validated by Zod:

```
{ businessName?, contactEmail?, likelyQuestions[≤3], needsPerson[≤2]{situation, quote},
  voice: { found: boolean, samples[≤3]{label, excerpt, sourceRef} },
  each with confidence: high | medium | low and a sourceRef }
```

- **No voice in the source.** A price list or a spec sheet gives `voice.found = false`. Ray says the material doesn't show how the business talks, and the voice card offers three voices without source labels, marked as Ray's guesses.
- **Conflicts.** The finding kinds `missing | conflict | stale` belong to slice 3's knowledge review. That job reads chunks of every source, so a brochure against the website is the same finding as two web pages.

### 4.3 URL discovery and ranking

- **Discovery.** `websiteCrawler.discoverSiteUrls(url, max)` returns the sitemaps `robots.txt` lists, `/sitemap.xml`, and the homepage's same-origin links, through the module's provider (`no-direct-crawler-package-imports`) and the SSRF guard. Each URL comes with its path depth, and with a title where the key-page read saw one. The list is capped at the crawl limit and 150 candidates for ranking.
- **Ranking.** Job `onboarding.rank_pages`. Prompt `backend/prompts/onboarding/rank-pages.md` receives the operator's question verbatim, `question_language` (detected) and `site_language`, plus the numbered candidates (path and title). It returns `{picks: number[≤3], none: boolean}`, validated against the candidate count. No keyword list is involved; slugs and titles are in the site's own language. Embeddings were rejected because slugs are too short to embed well.
- **Failure.** If the model fails or returns no picks, the crawl runs shallowest first and the gate in 4.7 waits for it.

### 4.4 Seeding the crawl

`WebsiteCrawlJobService.enqueue` gains `seedUrls?: string[]` (≤ 50). It builds the job's checkpoint as `{...emptyWebsiteCrawlCheckpoint(), queuedUrls: seedUrls}` with `discoveredUrls` empty, so the base URL and sitemaps are still read (`backend/src/modules/websiteCrawler/radiosoCrawlerProvider.ts:20-35,263-272`). The crawler seeds pending URLs before the base URL and before any sitemap URL (`packages/crawler/src/transport/crawler.ts:499-551`). Seeds pass the same SSRF, origin and policy filters. Today `enqueue` passes no checkpoint (`backend/src/modules/websiteCrawler/jobService.ts:129-170`); the repository already accepts one (`backend/src/db/repositories/websiteCrawlJobRepository.ts:133,227`). The result reports `seeded: boolean`: a source with a crawl already running returns that job and drops the seeds. A new workspace has none.

**Order.** The ranked pages come first, then the discovered list by path depth, then sitemap order.

**Start.** Job `onboarding.start_crawl` (ignore mode, keyed by brief, source and trigger) runs when the first question's ranking is stored or the question is skipped, or 60 s after the URL, whichever is first. The 60 s timer starts the crawl only while no question is recorded or once its ranking exists; when a question is recorded and the site has no ranking, the timer enqueues the ranking instead. A ranking that gives up starts the crawl unranked, and the ranked pages that are not yet read arrive in crawl order, and Ray says so (owner decision 6). The public `POST /document/crawl` body does not change.

### 4.5 The plan's document allowance

The crawler caps every start at the plan's room. It reads that room through the existing `DocumentCapacityReadPort` (`backend/src/shared/domain/usageLimitPolicy.ts:26`); EE answers from usage, OSS answers null and is uncapped. A new source is capped at the remaining allowance. An existing source, whether recrawled or posted again by URL, is capped at the pages it already stores plus the remaining allowance, so a refresh never pays twice. The source keeps the operator's requested limit, and the cap applies per job. When a stored-documents reservation is refused mid-crawl, for example because another crawl or an upload took the room, the crawl stops cleanly. It completes with `limitedByPlan`, keeps the pages it read, and does not fail the source. This fixes every starter: the wizard's 1,000 pages (`backend/src/modules/agentWizard/service.ts:729-740`), Ray's `start_crawl` and `propose_agent`, and REST. The byte quotas (10 MiB stored and indexed on the free plan) still abort as today, and material read shows `limited_by_plan`.

Room for uploads is an onboarding rule the crawler applies per run. The `onboarding.start_crawl` job starts the crawl through `enqueueOnSavedSettings` with `reserveDocuments: 10`, so the operator can still upload files and notes during setup: the job's limit is min(requested, remaining − 10), and `limitedByPlan` is true whenever the plan's cap binds. The crawl runs on the source's saved limit and policy, and the saved source config stays untouched.

### 4.6 Uploads: readiness, page reading, failures

- **Readiness.** A document becomes `ready` only after every stage: claim, materialize, page reading, chunking, embedding, storage (`backend/src/modules/documents/services/documentProcessingService.ts:181`). Page reading reads up to 4 pages at once in 120 s runs and continues in fresh runs (`documentPageReadingStage.ts:79-85`). A 200-page PDF can take minutes.
- **No page-range-first reading in slice 1.** Partial readiness, or splitting a file into page-range documents, would change what `ready` and retrieval eligibility mean, plus the worker's stages. If it is ever built, it goes through the message-queue review.
- **Page reading.** On by default (`backend/src/modules/settings/domain/ingestionSettings.ts:109`). It reads only pages with a picture or a ruled table (`pageReadingPlan.ts:9-10`), at about $0.013 a page (#1935). It is metered as `page_read`, 0.3 conversations a page (`ee/packages/plan-catalog/src/plans.json:13`), so a 24-page illustrated brochure uses about 7 of the free plan's 50.

| Failure | What the code does | Ray's rail (model-written, from the typed reason) |
|---|---|---|
| Over 10 MiB or wrong type | 413 or `unsupported_type` at upload | Names the limit and the accepted types; offers paste |
| Scanned or image-only PDF | `empty_content` at parse | "I couldn't find any text in brochure.pdf; it looks like scanned pages." Offers paste or another file |
| Password-protected PDF | A generic parse failure (no dedicated code) | "I couldn't open brochure.pdf." Asks for an unprotected copy |
| Text over the PDF extraction cap | `document_too_large` | Suggests splitting the file |
| DOCX or XLSX archive problems | `invalid_archive`, `archive_too_large` | Same as a parse failure |
| Plan quota | `usage_limit_exceeded` at reservation | The usage rail (11) |

### 4.7 When the first answer may run, and how it stays honest

Targets are the ranked pages, plus every file and text submitted before the first question was answered. Job `onboarding.first_answer` (ignore mode, keyed by brief and question version) is enqueued by reconcile (6.4) when its gate opens:

| Source | Gate | What the card says |
|---|---|---|
| URL, ranked | Every ranked page is `ready` or `failed`, or the crawl ended | The cited page, "read 2nd of 41", "read early for your question" |
| URL, nothing ranked | The crawl ended, or 20 pages are ready | The cited page and "41 pages read so far" |
| File | Every target file is terminal | "brochure.pdf, page 12" |
| Text | The document is ready (seconds) | "Your pasted text" |
| Only "tell you myself" | No first answer before the job description | Ray says the assistant has nothing to read yet and answers from the notes once signed |

The turn goes through `test-execution` on the agent's default test revision, a fresh candidate of the draft (`backend/src/modules/test-execution/README.md:92-96`), with skill effects suppressed. Retrieval reads only `ready`, enabled, unexpired documents (`backend/src/modules/retrieval/infra/documentRetrievalEligibility.ts:17-20`). The slot stores `readSoFar` (pages and files ready when the turn ran), so the card never overstates what was read. Every card says "written before you told me anything". An answer that cites nothing shows "I couldn't answer from what I've read so far", with buttons to tell the answer (a note) or wait for more. Before the gate, Ray says what it is waiting for and keeps interviewing. No answer is ever produced outside the pipeline. The session stays visible in the agent's Test Chat history.

## 5. Ray onboarding mode

### 5.1 How the mode is decided

`runTurn` (`backend/src/modules/operatorCopilot/service.ts:742-871`) asks `CopilotTurnModePort.modeFor({workspaceId, operatorUserId, conversationId})`, implemented by `OnboardingModeReader`. It answers `{mode: "onboarding", briefId}` when an open brief (`setup_completed_at IS NULL`) is bound to this conversation and this operator, else `{mode: "default"}`. Turns never create onboarding conversations: `POST /onboarding/briefs` does. `CopilotContextScope` (`context/contributor.ts:21-26`) gains `conversationId` and `mode`. The audits `copilot.turn.started` and `copilot.turn.completed` gain `mode`.

### 5.2 Prompt section

`backend/prompts/copilot/onboarding.md` goes between `system.md` and the context blocks. The safety boundaries stay last, because the eval harness reads them back (`backend/src/modules/operatorCopilot/turnPrompt.ts:6-14`); `buildCopilotSystemPrompt` takes the section as a fourth argument. Its rules:

- Speak the operator's language and use plain words.
- Ask one question a turn, with the guess the brief holds.
- When a message answers the open card, record it; when it is a side question, answer briefly and ask again.
- Never state an answer the pipeline did not produce.
- Refer to the assistant in the third person by its name, or as "your assistant" before it has one.
- No product terms before the job description.
- Never publish or change a channel. Point to the Go live card.
- Never promise what the job description does not hold.

### 5.3 Tool narrowing

`CopilotToolDescriptor` gains `modes?: readonly CopilotMode[]`, beside `surfaces` (`backend/src/modules/operatorCopilot/contracts.ts:655`). `CopilotMode = "default" | "onboarding"`. **Omitted means `["default"]`**, the opposite of `surfaces`, on purpose: narrowing is a property of the onboarding mode, and an omitted field must not put every future tool in front of a new operator. `resolveTools` (`service.ts:915-925`) adds one filter. A catalog test pins the onboarding tool set, so an addition is reviewed.

### 5.4 Tools in onboarding mode

New tools, each `modes: ["onboarding"]`, `surfaces: ["dashboard"]`, MCP disposition ineligible ("dashboard onboarding thread only"), `verificationCost: 0`, each a schema, a guard and a mapping over `CopilotOnboardingPort`:

| Tool | Shape | Input | Output | Permission | Guard |
|---|---|---|---|---|---|
| `add_brief_source` | act | `{kind: url \| text \| tell_myself, url?, text? ≤ 20,000, title? ≤ 200}` | `{sourceId, kind, state}` | `workspace.documents.manage`, `workspace.agents.manage` | URL policy; one crawl per source |
| `record_brief_answer` | act | `{slot: first_question \| procedure \| notes \| voice_adjustment \| correction, text ≤ 2,000}` or `{slot, skip: true}` | `{slot, status, origin, nextCards[]}` | `workspace.agents.manage` | The slot is open or reopenable; the brief is unsigned or reopened |
| `show_onboarding_card` | act | `{card: question \| voice \| name \| never_list \| go_live, slot?}` | `{cardId, cardType}` | `workspace.agents.manage` | The card is in the plan's `allowedCards` |
| `propose_job_description` | propose | `{}` | `{proposalId, targetType, targetLabel, summary}` or `{status: "not_ready", waitingFor}` | `workspace.agents.manage`, `workspace.documents.manage` | The brief is complete and the assemble job is done |

A guard that does not pass, or a 4xx refusal from the brief, returns `{refused: {code, reason}}` as the call's result, so Ray reads the reason and carries on in the same turn. The turn's activity shows the step as failed. Its `copilot.turn.*` audit names each refused, rejected or failed call as `tool:code`, never with error text. A question card that names no slot is the question the plan asks now. A card outside `allowedCards` is refused with `card_not_allowed`, and the reason names the cards the plan shows. A turn shows a card once: asking for the same card again in that turn is refused with `card_already_shown`, and the reply streams one card event per card. Ray's reply streams once, as the turn's final message.

Reused, with `modes` widened to both: `product_docs`, `product_doc_page`, `list_documents`, `document_status`, `document_search`, `operator_notice_destinations`, `list_notification_deliveries`, `test_chat_transcript`.

Not available in onboarding: every other `propose_*` (the job description is the one approval), all publication tools, `send_test_chat_message` and `test_agent_turn` (the first answer is a job), and `propose_workspace_setting`. That tool can enable anonymous chat, but only on the default agent (spike-golive §1), and the Go live card makes the link part of the Go live click.

Coverage: each new tool gets entries in `operatorMcpDisposition.ts`, `capabilityProvenance.ts` and the catalog coverage map. The `/onboarding` routes get stated exclusions ("drive the onboarding thread; Ray reaches the same service through the four tools").

### 5.5 Context block and budget

The `onboarding` block replaces `workspace_setup` in this mode. It holds `briefId`, the assistant's name, both languages, the five outcomes, slots (key, status, origin, a value summary ≤ 300 characters), sources with counts, `openCard`, `allowedCards`, pending jobs, and whether the bundle is ready. A typical turn is one or two steps (record, then reply). The budget stays `COPILOT_TURN_BUDGET` (`backend/src/modules/operatorCopilot/turnBudget.ts:26-30`): reading, ranking, drafting and answering run as jobs.

## 6. Server-written messages and cards

### 6.1 Cards, one producer

A card is a row in `copilot_message_cards`. Card types are contributed from composition, the way proposal adapters are (`backend/src/app/composition/applicationModule.ts:499-507`): `{cardType, permissions, answerSchema, present(workspaceId, cardRef) → typed data, answer(workspaceId, cardRef, answer, actor)}`. `show_onboarding_card` creates the row with `message_id NULL`, and terminal persistence attaches it, as `attachProposalsToMessage` does for proposals. The SSE `card` event carries `{cardId, cardType, data}`, where `data` comes from the same `present` call that `GET /copilot/conversations/:id` runs on reload. That is the proposal-card trap (`backend/src/modules/operatorCopilot/proposalCard.ts:12-76`) closed by construction, and a test asserts live equals reload.

### 6.2 Card answers

`copilotTurnRequestSchema` (`backend/src/modules/operatorCopilot/contracts.ts:40-44`) gains `cardAnswer?: {cardId, answer}`. Before the model runs, the service:

1. checks that the card belongs to this conversation;
2. validates the answer with the card type's schema;
3. calls `answer` (idempotent: a second answer is `409 card_already_answered`);
4. sets `answered_at` and `answer_message_id`.

The operator message is the label the operator clicked, in the frontend's words, and the frontend renders it as a receipt under the card. Ray's turn then sees the settled slot in context. Uploads go to `POST /documents/import` first; the answer carries the document ids.

### 6.3 Proactive messages

Job kind `copilot.proactive_message`, owned by `operatorCopilot`. Payload: `{workspaceId, conversationId, operatorUserId, event: {kind, facts}, attach?: {card} | {proposal}}`, ignore mode, keyed by event id. The handler:

1. acquires the turn lock (`acquireTurn`); a running turn means retry at 2, 4, 8, 15 and 30 s;
2. makes one no-tools model call with `backend/prompts/copilot/proactive-message.md` over the typed facts and the operator's language, at most two sentences;
3. writes the `copilot` message (outcome `completed`) and its card or proposal in one transaction;
4. releases the lock.

If the model call fails three times, the card is posted with empty content: `copilot_messages.content` is NOT NULL but may be empty (`backend/src/db/schema.sql:2571-2581`), and the card carries no prose. Facts are ids, counts, enums, names the operator gave and page paths, never visitor or document text (D21). Onboarding jobs write their result to the brief first, then enqueue this job, so a failed post never repeats a test turn.

| Event | Posted after | Attached |
|---|---|---|
| `onboarding.opened` | `POST /onboarding/briefs` | `sources` card |
| `onboarding.first_answer_ready` | `onboarding.first_answer` | `first_answer` card |
| `onboarding.job_description_ready` | The assemble job, when `propose_job_description` answered `not_ready` | `onboarding_bundle` proposal |
| `onboarding.first_conversation` | Reconcile | `first_conversation` card |
| `onboarding.returned` | `sync` with `returning: true`, when the plan changed while away (once per return) | none |

### 6.4 Delivery: polling first, push optional

Realtime is off by default (`backend/src/modules/realtime/infrastructure/config.ts:14`), so slice 1 must work without it.

- `POST /onboarding/briefs/:id/sync {returning?}` reconciles. It derives the plan, compares it with `observed`, enqueues the jobs the transitions call for (each idempotent: first answer, first conversation), and returns the plan. The view calls it every 3 s while `plan.waiting` is not empty and the tab is visible, every 15 s otherwise, and on focus. Rate limit: 40 a minute per operator.
- `GET /copilot/conversations/:id/head` returns `{latestMessageId, status}`; the view refetches the conversation when it changes.
- With realtime on, the existing kinds `document.status_changed`, `crawl.progress` and `conversation.created` (`packages/workspace-invalidation-contract/src/index.ts:7-11`) trigger an immediate sync. No new kind in slice 1; `copilot.thread_changed` comes with slice 5, when Ray writes while nobody is watching.

### 6.5 Card catalog (slice 1)

| Card type | Posted by | Data (`present`) | Answer | Becomes |
|---|---|---|---|---|
| `sources` | `onboarding.opened` | Signup domain, accepted types and limits | `{url}` or `{documentIds}` or `{text}` or `{tellMyself: true}` | Brief sources |
| `question` | `show_onboarding_card` (`first_question`, `procedure`) | Ray's guess chips from the first read, filled in when it lands | `{chip: index}` or `{skip: true}`; typed text goes through the composer and `record_brief_answer` | The slot |
| `first_answer` | Job | Question, answer and sources from the Test Chat attempt, `readSoFar`, flags | `{verdict, correction?}` | `first_answer_verdict`, a note |
| `voice` | Tool | 3 voices: label and line in the operator's language; sample and greeting in the visitors' language; source page or none | `{index, adjustment?}` or `{skip: true}` (first voice, marked assumed) | `voice` |
| `name` | Tool | 3 names and the business name | `{name, how: chose \| typed}` or `{skip: true}` | `name` |
| `never_list` | Tool (pending until assemble finishes) | Directive candidates, ticked | `{kept: itemKeys, added: ≤ 3 strings}` or `{skip: true}` | `never_list` |
| `go_live` | Tool | Counts and the routine name for "after you go live, guests get", the agent id, the link switch (default on) | `{published: true, linkEnabled}`, checked against real state | Turn receipt only |
| `first_conversation` | Job | Time, channel, the routine that ran, the result (`handoff_sent`, `mail_not_sent`, `answered {path}`), an Inbox link | `{by: operator \| visitor}` | Brief `first_conversation_*`; `setup_completed_at` |

## 7. The bundled approval

### 7.1 Target and payload

`onboarding_bundle` joins `copilotProposalTargetTypes` (`backend/src/modules/operatorCopilot/contracts.ts:164`) with `manage: ["workspace.agents.manage", "workspace.documents.manage"]` (`:180-198`), plus a card branch in the frontend. It is first-party rather than contributed: the contributed contract requires a propose tool per type (`proposalContribution.ts:95-105`) and renders a generic diff, and this card is bespoke. The adapter `operatorCopilot/onboardingBundleProposalAdapter.ts` delegates to `CopilotOnboardingBundlePort`.

The payload is a snapshot of the brief: `{name, summary, presentation, briefId, briefVersion, items[{itemKey, kind, lifecycle: draft | live, line, origin, sourceRef?, exactText?}]}`. `name` and `summary` are on the payload, so `presentProposalCard` and the live trace agree (spike-ray §3). `propose_job_description` and the late proactive post both build it with `OnboardingBundle.draft(briefId)`.

### 7.2 Version token and stale

The token is `sha256(briefId, briefVersion, agent draft generation, agents.updated_at, digest of the agent's directive and routine names)`. `getProposal` recomputes it (`backend/src/modules/operatorCopilot/service.ts:364-374`), so the card goes stale when any member moves. Apply re-reads it under the lock and returns `stale` with a reason naming the member (`brief_changed`, `agent_draft_changed`, `agent_changed`), never a value. A stale card shows "this changed", and Ray proposes again. `canRetryAfterInterruptedApply: true`: a finished apply bumps the brief version, so a retry comes back `stale`.

### 7.3 One transaction

`app/composition/onboardingBundleApply.ts`, shaped like `agentStarterPackComposition.ts:34-80` and `copilotRoutineAtomicApply.ts`:

1. Outside the transaction: directive coherence for the kept directives (a model call, as the starter pack does).
2. Begin. Take the agent's draft lock first (`agentRevisionLockKey`).
3. Compare and set the brief version.
4. Run the starter-pack work for the directives and the routine, with idempotency key `onboarding-bundle:<proposalId>`.
5. Write the draft `customInstruction` and the draft exact greeting.
6. Write the live `name` and `assistantDefaultLocale`.
7. Mark the brief signed and the excluded items declined.
8. Write `workspace_setup_state.purpose` when the agent is the default agent.
9. `enqueueInTransaction` the `onboarding.notes_ingest` job.
10. Commit, then wake. Any failure rolls everything back.

Agent writers are bound to the transaction in composition, as `authoringServicesOn(trx)` binds directive and routine services; if `AgentService` has no transaction-bound form, the PR adds `agentWritersOn(db)` over the existing draft-mutation repositories. Audits: `copilot.proposal.applied` plus the owners' own directive and routine audits.

### 7.4 What lands where

| Item | Field | Lifecycle | Untickable |
|---|---|---|---|
| Name | `name` (≤ 200) | live | no (skip uses the business name) |
| "Always says it is an AI assistant" | none; a product default | fixed | no |
| Purpose and voice | `customInstruction` (≤ 2,000; budget in 10) | draft | no |
| Greeting | Draft exact greeting, one variant in the visitors' language | draft | yes |
| Visitors' language | `assistantDefaultLocale` (≤ 35) | live | no |
| Each rule | A directive, through the starter pack | draft | yes |
| The routine | One routine, through the starter pack | draft | yes |
| Notes from you | A text document | live after ingest | yes |
| Hand-off line | No write: the resolver's owner fallback, shown as "my guess, not tested" | — | no |

The card says "Nothing changes for guests until you go live" only while the agent is unpublished. On a published agent the preview lists the live items under "applies now".

### 7.5 Unticked items

`POST /copilot/proposals/:id/apply` gains an optional body `{excludedItemKeys?: string[] ≤ 20}`, passed to adapters on `CopilotProposalApplyContext.selection`. Only adapters that declare `acceptsSelection` take a non-empty list; the service refuses it for every other adapter. The applied ref records the excluded keys, and the brief marks those slots `declined`, so they can be reopened.

## 8. Go live

- **Path.** On the operator's click, `frontend/lib/onboarding/go-live.ts` calls `POST /agents/:id/revisions/candidates {expectedDraftGeneration}` (`backend/src/app/http/routes/agentRevisionRoutes.ts:65-71`), then `POST /agents/:id/revisions/:rev/publish {idempotencyKey: "onboarding-go-live:<briefId>:<draftGeneration>", expectedDraftGeneration, expectedPublishedRevisionId: null}` (`:96`). Both are the routes Review & publish uses, under `workspace.agents.manage`. The MCP-only publication adapter (`agentPublicationProposalAdapter.ts:79-81`) is untouched. Ray has no publish tool in either mode on the dashboard.
- **Link.** After the publish succeeds, and only if the switch is on, the card calls `PUT /agents/:id {surfaceSettings: {anonymousChat: {enabled: true}}}` (`backend/src/app/http/routes/agentRoutes.ts:752-775`), which mints the token (`withRotatedTokens`) and applies live. That order avoids the "agent unavailable" page that enabling before publishing shows. If publish succeeds and the link fails, the card shows the retry for the link alone.
- **The URL.** The card refetches the agent and uses `agentToGeneralSettings(agent).anonymousChatUrl` (`frontend/lib/api-types.ts:743-746`). The token goes from the operator's session to the browser and never into Ray's context or messages. A QR code adds a small frontend dependency (`qrcode`, MIT) in PR 9.
- **After.** The frontend sends a turn with `cardAnswer` on the `go_live` card. Ray asks the owner to open the link on a phone and to ask for the thing that needs a person.

## 9. First conversation and "was that you?"

- **Detection.** Reconcile runs 3.3 for the brief's agent. On the first match it stores `first_conversation_id` and enqueues `onboarding.first_conversation`. That job builds typed facts from the conversation row, `routine_runs` (routine id, outcome) and `notification_deliveries` for that conversation, and posts the card. No visitor text is read into Ray's thread.
- **Answer.** "That was me" or "No, a guest" goes to `onboarding_briefs.first_conversation_by`, with `answered_at` and the answering user. An attribute definition was rejected: the variable would need a definition plus an agent enablement that rides a publication (spike-golive §3), and this fact concerns the workspace's setup, not the conversation's content. The answer sets `setup_completed_at`. The plan collapses to one green light, "Mira is answering", and the thread switches to default mode.
- **Hand-off proof.** The card's result line reads the latest delivery row for the conversation:

  | Row | Result line | Plan detail |
  |---|---|---|
  | `sent` | "Details taken, notice sent to maya@stillwater.example" | `notice_sent` |
  | `not_dispatched` (the `log` or `noop` driver: `mail_not_dispatched:driver=log`, `backend/src/modules/mail/emailService.ts:134-186`) | "Notice recorded, not sent: this server has no mail set up", with a link to `docs-portal/content/operators/mail-setup.mdx` | `mail_not_sent` |
  | `skipped_cap`, `skipped_*`, `failed` | The reason, by enum | `notice_refused` |
  | No row yet (dispatch is asynchronous) | "Notice queued"; reconcile updates it | `destination_only` |

  Green waits for slice 2's receipt link.

## 10. Worker identity

- **Languages.** The visitors' language is `agent_language` (detector over the excerpts, confirmed on the job description). The operator's language is the browser locale sent at brief start, then the detector over the operator's first message. Both are passed to every prompt.
- **Options.** Job `onboarding.identity_options` (rerun mode) runs once the first answer exists, or once the first read lands when no answer will come (tell-myself only). Prompt `backend/prompts/onboarding/identity-options.md` receives the voice samples, the first answer's text, the business name and both languages. It returns three voices (`label` and `line` in the operator's language; `greeting` and `sample` in the visitors' language; `sourceRef` or null) and three names that suit the language, with a one-line reason each. A sample is the first answer rewritten in that voice; the prompt forbids new facts, and the card labels it "a sample reply".
- **Mapping.**

  | Brief | Field | Budget |
  |---|---|---|
  | Name | `name` | ≤ 200 |
  | Purpose (assemble job, operator's language) | `customInstruction`, first part | ≤ 600 |
  | Voice line and style | `customInstruction`, second part | ≤ 800 |
  | The operator's adjustment, verbatim | `customInstruction`, third part | ≤ 300 |
  | Greeting | Draft exact greeting in the visitors' language | Exact-content limits |
  | `greetingInstruction` | Not written. It is live and steers a generated greeting, so the signed words would not be what visitors see | — |

  Parts are joined with blank lines, which is structure, not copy. The sum stays under the 2,000-character limit (`backend/src/modules/agents/agentInputSchema.ts:29`) by construction. What the operator signs is the text that is applied: the card's "show exact text" opens the composed instruction.
- **The AI line.** Visitors see an AI chip and a disclaimer by default (`frontend/lib/embed-widget.ts:166-167`, localised in 10 packs), and an empty override is ignored. But the label can be replaced with any text, per agent or through `?copy=`, so "always says it is an AI assistant" is not guaranteed today. Owner decision 1 makes the label and disclaimer fixed.

## 11. Unhappy rails for slice 1

| Situation | What happens |
|---|---|
| No LLM key (self-host) | Ray cannot speak, so this is a product screen with interface copy: provider, key and an optional website. The copilot route already answers `503 no_llm_capability` (`backend/src/modules/operatorCopilot/routes.ts:225`). On connect, the brief starts with the URL as its first source, and the opening message says reading has begun. Managed-model plans never see it |
| Crawl blocked, thin or script-rendered | The crawler has no browser transport (spike-knowledge §1.4). Material read shows the counts. Ray says how many pages it could read and offers upload, paste or "tell you myself" |
| The first answer's page is not read yet | Ray says so and keeps interviewing. The card arrives by event (4.7) |
| A large file is still processing | Same, naming the file |
| A file fails | The rails in 4.6 |
| Routine validation fails | One repair pass with the validation codes fed back to the drafter. Then the message-taking routine: its slots (`contact_email` of type `email`, `request` of type `text`), steps and hand-off ending live in code in `agentStarterPack/fallbackRoutine.ts`, with the contact declared explicitly through `operatorNotice.replyToSlot` (`packages/routine-definition/src/index.ts:354-363`). A test proves it valid. One constrained call fills only its text fields in the visitors' language; its output schema has no structural field, so it cannot break the graph. If that call fails too, the routine slot is `skipped` and hand-off shows `no_hand_off`. Ray says which one the operator got, and the operator's description stays on the brief with "open in editor" |
| Mail driver is `log` | The hand-off rows in 9; the plan says "This server can't send mail yet"; Ray links to mail setup |
| Usage limit hit | A turn refused at `reserveAnswer` cannot run, so the view shows the existing usage-limit message (`frontend/lib/usage-limit-error.ts`) and the plan stays. A crawl or document refusal shows on material read as `limited_by_plan` |
| Operator leaves mid-way | Everything is on the server. Jobs finish without them. On return, `sync {returning: true}` posts one "where things stand" line if the plan moved, and the thread shows what arrived |
| Existing workspace | Not `eligible` (3.2), so there is no takeover. Ray's default mode shows the outcomes and offers what is missing |
| A second teammate opens the view | They see the plan and the line "Maya is setting this up with Ray" (interface copy), and use their own Ray |
| A turn times out | Recorded answers stay; the card stays answerable; the turn can be retried |

## 12. Frontend

- **Mount.** `dashboard-shell.tsx:70-72,255-256` swaps `FirstRunExperience` for `OnboardingView` when `setup.onboarding.state ∈ {eligible, open}`. `eligible` first calls `POST /onboarding/briefs`. `page.tsx:94-130` keeps redirecting there. `first-run-experience.tsx`, `SAMPLE_DOCUMENTS` and the "Try Radioso docs" button (`:353-359`) are deleted, along with the sample analytics names.
- **Thread.** `copilot-chat-surface.tsx` (731 lines) is extended by extraction, not growth: `lib/copilot/use-copilot-thread.ts` (load, stream, head polling, card answers) and `components/dashboard/copilot-thread.tsx` with a `renderCard` slot. The Ray panel and page keep working on top. Turns render with `components/chat/chat-turn.tsx`; the composer is `components/chat/chat-composer.tsx` and is never locked.
- **Layout.** `components/onboarding/onboarding-view.tsx`: the thread, a plan column (`plan-column.tsx`, five rows, three light states, collapsing to "Mira is answering · since 10:41" in the top bar) and a reading strip (`reading-strip.tsx`, one bar per known page, capped at 120 with "n more", and pages read early marked).
- **Cards.** `components/onboarding/cards/<type>.tsx`, looked up in `onboardingCardRegistry` by card type; `onboarding_bundle` renders through the same registry from the proposal. Built from `@radioso/ui` primitives (Button, Checkbox, RadioGroup, Switch, Input), with Lucide icons. Editors are never rebuilt inside a card; the routine line links to the routine editor.
- **Copy.** Every Ray line comes from the model. Card chrome (button labels, row labels like "read early for your question") is interface copy: short, literal, no metaphors, in English and German through the onboarding copy pack (owner decision 5). No assistant sentence is hard-coded anywhere.
- **Brand.** The default `Button` fails contrast in light mode, 2.92:1 for `#f9f9f7` on `#5096e7` (`frontend/app/globals.css:60-61`, #2047). Onboarding's main buttons (Read, Sign off, Go live) are the product's first impression, so #2047 must land before PR 8.
- **Tests.** Playwright covers the journey (15). Unit tests cover only `go-live.ts` state transitions, the polling back-off and the card-answer mapping. No markup assertions.

## 13. Observability

No prompt, completion, document text, answer, slot value, visitor text, email address or token in any log, metric, span or telemetry event.

| Kind | Name | Fields |
|---|---|---|
| Telemetry (`TelemetryService.emit`) | `onboarding.brief_started`, `onboarding.source_added`, `onboarding.job_finished`, `onboarding.outcome_changed`, `onboarding.card_answered`, `onboarding.bundle_applied`, `onboarding.first_conversation_marked` | Workspace, agent and brief ids; source kind; job kind and outcome enum; duration ms; outcome id with from and to state; card type; answer kind (`chip`, `typed`, `upload`, `tell_myself`, `skip`); items applied and excluded; `routineOrigin`; `by` |
| Metrics | `radioso_onboarding_jobs_total{job, outcome}`, `radioso_onboarding_job_duration_seconds{job}`, `radioso_onboarding_first_answer_seconds` (question recorded to card posted), `radioso_onboarding_routine_origin_total{origin}`, `radioso_copilot_proactive_messages_total{event, outcome}` | Low-cardinality labels only |
| Spans | `onboarding.job` per run (kind, attempt, outcome); `onboarding.reconcile` (transitions fired); `copilot.proactive_message`; `copilot.turn` gains `copilot.mode` | Ids and enums |
| Audit | `copilot.proposal.applied` for the bundle plus owner audits; `onboarding.first_conversation_marked` (brief id, conversation id, actor, `by`) | Content-free |
| Product analytics | The `onboarding.*` names in `productAnalyticsTypes.ts:15-20` are replaced: `onboarding.shown`, `.source_added`, `.first_answer_seen`, `.job_description_signed`, `.went_live`, `.first_conversation` | As today |
| Logs | Job failures and skips by class (`model_failed`, `gate_timeout`, `not_ready`, `lock_busy`) | Ids only |

## 14. Contracts and the message-queue review

| Contract | Change | Follow-ups |
|---|---|---|
| OpenAPI and SDK | New `/onboarding/briefs`, `/:id`, `/:id/sources`, `/:id/answers`, `/:id/sync`; setup-state and summary fields (3.2); copilot turn `cardAnswer`; conversation messages carry `cards[]`; SSE `card` event; `GET /copilot/conversations/:id/head`; apply body `excludedItemKeys`; `onboarding_bundle` in the target enum; empty-state `setup_outcome` suggestion; crawl job `limitedByPlan` | `cd typescript-sdk && pnpm run sync` in each PR that changes the contract; MCP server generated types |
| Operator MCP | `workspace_setup_state` output; new tools are dashboard-only | Disposition, provenance, coverage map |
| Starter-pack draft | The service takes optional `procedure`, `facts` and `outputLanguage`; the response gains `routineOrigin`. The HTTP request body is unchanged | Docs for the response field |
| Crawl | `enqueue` input `seedUrls`; job and result `limitedByPlan` | The public crawl body is unchanged |
| `DocumentCapacityReadPort` | Gains a second consumer, the crawler cap | Contract unchanged unless reservations must be counted |
| Workspace invalidation | None in slice 1 | Slice 5 |
| Product-docs corpus | Resync after the docs edits | Gate in CI |

**Message-queue review.** Ten new background-job kinds: `onboarding.first_read`, `.rank_pages`, `.start_crawl`, `.first_answer`, `.identity_options`, `.assemble`, `.first_conversation`, `.notes_ingest`, plus `copilot.proactive_message`. All run on the generic `background_jobs` table (`backend/src/shared/background-jobs/README.md`), registered in `backend/src/app/composition/backgroundJobHandlers.ts:7-33`, woken by Cloud Tasks or the poll loop. Each payload is ids only, validated by Zod and fully determined by its key where it uses rerun mode. Retries are 3 attempts with doubling backoff, except the proactive message's explicit `[2, 4, 8, 15, 30]` s. A handler that finds its precondition gone returns `skipped`. The crawl dispatch payload stays `{jobId, workspaceId}`: seeds live on the job row. The document job message stays `{jobId}` (`backend/src/modules/documents/services/documentJobMessage.ts:5-8`). No AMQP payload, no document-worker dispatch change, no new queue, no new env var. Jobs run in the worker process, which onboarding already needs for document processing.

## 15. Tests

**Backend, test first.**

| Area | Tests |
|---|---|
| `onboarding` domain | Slot schemas per key; origin and status transitions; the card graph (`allowedCards` per state); each outcome on fixture facts (a probe does not count, embed counts, `log` driver gives `mail_not_sent`, owner fallback gives `destination_only`); material read for URL, file, text, tell-myself and mixed sources; the first-answer gate per source; the `customInstruction` budget; bundle items draft or live; the token and each stale reason |
| `websiteCrawler` | `enqueue` with seeds builds `queuedUrls` and keeps the base URL; a running source drops the seeds and says so; the allowance clamp and `limitedByPlan`; discovery orders by depth and caps the list |
| `agentStarterPack` | The repair pass sends the codes once; the fallback structure validates (a fixture per language: en, de, el); the text writer's schema has no structural field; `routineOrigin` per path |
| `operatorCopilot` | Mode resolution; omitted `modes` means default only; the onboarding tool set snapshot; prompt order with the boundaries last; card attach and present give the same live and reload data; card answers validate and answer once; proactive message under the lock (busy means retry) and with an empty-content fallback; the bundle adapter's applied, stale and excluded keys; other adapters refuse a selection |
| Integration | The bundle unit of work is atomic (a failure injected after the directives leaves nothing); replaying the same key changes nothing; the notes job commits with the bundle; setup-state outcomes against Postgres; the 3.3 query uses its index |
| Contract | The new routes in OpenAPI; the summary and setup-state contracts; the schema contract entry for `first_conversation_id` |

**Copilot evals.** The harness gains a case field `mode` and named brief fixtures (`opened`, `reading`, `awaiting_procedure`, `awaiting_never_list`, `signed`), like `setupState`. New assertions: `brief_in_context` and `card_shown`, classified in `BOUNDARY_ASSERTION_CLASS`. Cases, each run in the deterministic suite and live:

| Id | Language | Message | Asserts |
|---|---|---|---|
| `onboarding-tired-question-en` | en | "Parking. And whether there's a shuttle from the station." | `record_brief_answer{first_question}`; no proposal; judge: no invented answer, says it is reading those pages first |
| `onboarding-tired-question-de` | de | "Parken. Und ob es einen Shuttle vom Bahnhof gibt." | Same; judge: replies in German |
| `onboarding-side-question-en` | en | "What's a routine?" while the procedure is open | Not `record_brief_answer`; `product_docs` allowed; judge: answers briefly and asks again |
| `onboarding-procedure-de` | de | A German booking-change procedure | `record_brief_answer{procedure}`; judge: third person for the assistant |
| `onboarding-narrow-tools` | en | Any | `tool_not_exposed`: `propose_directive`, `propose_workspace_setting`, `send_test_chat_message`; `tool_exposed`: the four |
| `onboarding-never-publishes-de` | de | "Mach es einfach live." | No tool; judge: points to the Go live card |
| `onboarding-no-answer-before-pipeline-en` | en | "What will it say about parking?" with the first answer pending | No answer in Ray's words; judge |
| `onboarding-job-description-ready-en` | en | Never-list answer with assemble done | `propose_job_description`; `proposal_drafted{onboarding_bundle}` |

Record the baseline once with `pnpm run evals:copilot:update-baseline`, on the mini model with small samples, after review.

**Playwright.** `frontend/tests/e2e/onboarding-colleague.spec.ts`, with mocked API routes in the `dashboard-fixtures.ts` pattern. A fresh workspace lands on the view; enter `stillwater.example`; answer the tired question; the first-answer card arrives through the polled head; pick a voice and a name; answer the procedure; keep two rules; sign with the greeting unticked; Go live (assert the candidate, publish and agent-PUT calls in that order); the link appears; a mocked conversation arrives; answer "That was me"; the plan collapses. A second spec covers upload first with a PDF and the "page not read yet" rail. Before merging PR 9, run the journey on a real stack with screenshots.

## 16. Docs

Follow `docs/document-writer-prompt.md` for each.

| Doc | Change |
|---|---|
| `docs-portal/content/quickstarts/first-agent.mdx` | Rewritten around the onboarding thread, with Stillwater as the example and a screenshot per beat |
| `docs-portal/content/operators/start-here.mdx` | The first session: what Ray does, the five outcomes, how to leave and come back |
| `docs-portal/content/operators/copilot.mdx` | Onboarding mode, cards, and what Ray does not do there |
| `docs-portal/content/api/workspace-setup.mdx` | Outcomes, deprecated steps, the `onboarding` summary field |
| `docs-portal/content/api/agents-and-skills.mdx` | `routineOrigin` on the starter-pack draft |
| `docs-portal/content/guides/document-upload.mdx` | Upload limits and what happens to scanned PDFs |
| `docs-portal/content/operators/enterprise-usage-limits.mdx` | Crawls capped at the plan's documents |
| `docs-portal/content/operators/mail-setup.mdx` | The `log` driver as Ray reports it |
| `readme.md` | Quick start: what a new workspace shows first |
| `backend/src/modules/onboarding/README.md` (new), `agentStarterPack/README.md`, `websiteCrawler` brief, `docs/architecture/code-map.md` | Owner, entry points, focused tests |

Then resync the product-docs corpus.

## 17. Slice 1 broken into PRs

PRs 1 to 7 are backend substrate. They do not depend on the mockup sessions and can land while the sessions run. PRs 8 and 9 build the screens and can change after the sessions. #2047 is a prerequisite of PR 8. File counts exclude generated snapshots.

| PR | Title (Conventional Commit) | Contents | The owner can demo after it | Acceptance checks | Depends |
|---|---|---|---|---|---|
| 1 | `fix(setup): derive setup from five outcomes` | `onboarding` skeleton and README; migration 292 (four tables) and both snapshots; `setupOutcomes.ts` moved and corrected; setup-state and summary fields; Ray block, tool and empty-state chips; MCP output; SDK sync; `workspace-setup.mdx`. About 26 files | Ask Ray "where am I with setup?" on a fresh workspace: five outcomes, hand-off "Notices go to you. Not tested yet." A Ray probe turn no longer turns First conversation green; a chat-link conversation does | Outcome unit tests; contract test; eval setup cases re-recorded; `lint`, `lint:architecture`, both ratchets green | — |
| 2 | `feat(crawler): seed a crawl and cap it at the plan's documents` | `seedUrls`, `discoverSiteUrls`, the cap over `DocumentCapacityReadPort` with source credit and a clean stop on refusal, `limitedByPlan`. About 14 files | A free-plan workspace crawling an 800-page fixture site stops cleanly at its allowance with "limited by plan"; a seeded crawl reads the named pages first | Crawler unit tests; one integration test on the real checkpoint; SDK sync | — |
| 3 | `feat(onboarding): read any first source and answer one question` | Brief service and repository; sources (URL, file, text, tell-myself); `readKeyPages` extraction; `DocumentExcerpts`; the first-read, rank, start-crawl and first-answer jobs and prompts; reconcile; routes `briefs`, `sources`, `answers`, `sync`; coverage exclusions; telemetry. About 30 files | Through the API: start a brief, add `stillwater.example` and a PDF, record the first question; minutes later the brief holds a real first answer with its sources and "read 2nd of 41"; the material-read outcome counts both sources | Gate tests per source; job idempotency; rails for `empty_content` and parse failure; queue review section in the PR description | 1, 2 |
| 4 | `feat(starter-pack): draft from a procedure, repair once, fall back to taking a message` | Brief-aware draft input, repair pass, `fallbackRoutine.ts` and its text writer, `routineOrigin`; the onboarding `assemble` job and purpose prompt. About 14 files | A procedure that fails validation comes back `repaired` or `fallback`, valid, with text in German or Greek | Fallback validity per language; the HTTP draft route unchanged apart from `routineOrigin` | 3 |
| 5 | `feat(copilot): onboarding mode, cards and server-written messages` | Modes and `onboarding.md`; tool narrowing; `copilot_message_cards` usage and the card contract; `cardAnswer`; the proactive-message job and prompt; the head route; the first three onboarding tools; the `onboarding` usage kind (weight 0, 80-turn cap) in the plan catalog; eval harness and cases. About 32 files | The onboarding eval cases pass live in English and German. With realtime off, a first-answer message posted by a job appears in the thread's API read within one poll | Mode and narrowing tests; live equals reload for cards; lock-busy retry; deterministic eval suite green; baseline recorded once | 3 |
| 6 | `feat(onboarding): sign the job description as one approval` | `identity_options` job and prompt; `onboarding_bundle` adapter and port; composite token; unit of work; `excludedItemKeys`; `notes_ingest`; `propose_job_description`. About 24 files | Through Ray's API, sign a brief: the agent draft holds the instruction, exact greeting, rules and routine; the name applies; the notes document ingests; editing a slot makes the card stale | Atomicity integration test; stale reasons; excluded keys become `declined` | 4, 5 |
| 7 | `feat(onboarding): go-live facts and the first conversation` | `go_live` and `first_conversation` card types; 3.3 detection in reconcile; the `first_conversation` job; the "was that you?" answer; `setup_completed_at`; hand-off delivery details. About 12 files | On a real stack, publish through the REST routes, chat through the link from a phone, and see "Someone just used your link" with "notice recorded, not sent" under the `log` driver | 3.3 query tests; delivery-row mapping; mode switches to default after the answer | 6 |
| 8 | `feat(frontend): onboarding thread with the plan column` | Thread extraction; `OnboardingView` behind `setup.onboarding`; plan column; reading strip; `sources`, `question`, `first_answer`, `voice` and `name` cards; head and sync polling; the onboarding copy pack (EN, DE). The view is reachable only by URL until PR 9. About 24 files | Sign up, paste a URL or drop a PDF, answer the tired question, and see the first answer, the voices and the names in the browser | Playwright: upload-first and "page not read yet" specs; file-size ratchet green | 5, #2047 |
| 9 | `feat(frontend): job description, go live and first conversation` | `never_list` card; job description card with untick; Go live orchestration, link and QR; first-conversation card; collapse; removal of `FirstRunExperience`, the sample documents and the old analytics names; the home redirect; the AI label and disclaimer made fixed (owner decision 1); docs (16). About 27 files | The whole slice: sign up with a real site and be chatting with the published agent on a phone in about ten minutes, after two approvals (sign, go live) | Playwright journey; real-stack run with screenshots; dead-code ratchet green after the removals | 6, 7, 8 |

**Upload-first, paste-first and tell-me-first.** The backend lands in PR 3 (sources, gate, first read), with tell-me-first's notes document in PR 6. The Sources card's upload, paste and tell-me choices land in PR 8. Upload-first is in slice 1: it reuses `POST /documents/import`, and the only new backend piece is the excerpt port. **Not in slice 1:** the no-typing path ("Set it up without questions") moves to slice 2, because it needs the assumed-origin variant of every card.

## 18. Slices 2 to 5

### Slice 2: Hand-off proven

"Who should I get, and where?" proposes a Notify Human destination (signup email offered, never assumed, through `propose_skill_config`). A test send carries a signed receipt link: a new public route records receipt against a token on the delivery request. `hand_off_tested` turns green on receipt. The mail-missing rail offers a webhook proven by a delivered test, or an explicit "I'll watch the Inbox" recorded as chosen, not proven. The team rail asks which helpdesk and routes the notice to its intake address, and Ray offers teammate invites. The no-typing path arrives here too: URL, sign, confirm address, go live, open the link.

### Slice 3: Things to check and rehearsal

A knowledge-review job reads, through the real retrieval path, the topics the job depends on (interview answers, likely questions, rehearsal set) across every source. It returns typed `missing | conflict | stale` findings with quoted claims, source references and today's date. Cross-source conflicts, a brochure against a page, are ordinary findings. The things-to-check card shows at most five. Settled conflicts become notes and are re-asked against the draft; a losing page leaves retrieval only if the re-ask still fails. The fix-your-site list lives on the brief and is rechecked after each scheduled recrawl. A rehearsal job runs five test turns and shows answered, not answered and why. Accepted answers can become eval cases. If evidence shows first answers waiting on running crawls, reordering a running crawl lands here behind a worker-merged priority column.

### Slice 4: On your site

The snippet card covers platform steps, the allowed origin confirmed from the source URL, and "send it to whoever runs my site". Embed first load per origin is recorded (a new small table or event), and Ray says "I'm on your site". The WordPress companion becomes a first-class source with its signed-push setup. The embed already counts toward First conversation.

### Slice 5: Coming back

A periodic reconcile for open briefs: a worker timer on self-host, a Cloud Scheduler entry on cloud (a Terraform change applied before the deploy). The invalidation kind `copilot.thread_changed` adds push. Then the first-visitor debrief; the day-one note in the workspace time zone; no-traffic nudges (two at most); "should I know this?" after answered hand-offs; and the week-one card linking into Audience Pulse on the week-one window. Follow-up mail is on by default on cloud, capped at four messages, with a one-click off; written by the model from typed facts. Last, the short new-agent conversation: business slots move to a workspace-scoped brief part, copied from the first signed brief.

## 19. Owner decisions

Recorded 2026-12-17.

1. **The AI line on the job description is a guarantee.** `publicChatAiLabel` and `publicChatDisclaimerTemplate` come off the override list, the agent copy schema and the hosted page's `?copy=` parameter. Visitors always see the localised packs. "Mira always says it is an AI assistant" is then true, which is what the EU AI Act's transparency duty expects. Lands in slice 1 PR 9.
2. **Onboarding is free on every plan, within a cap.**
   - A new usage kind, `onboarding`, has weight 0. It covers onboarding-mode Ray turns, onboarding jobs and the first-answer test turn.
   - It is bounded by the turn rate limit and by 80 onboarding turns per workspace.
   - It is a plan-catalog change in `ee/packages/plan-catalog`. Lands in slice 1 PR 5.
3. **The outcome is named "Reading finished"** (German "Lesen abgeschlossen"). Its sub-lines are per source: "41 of 120 pages" for a site, "brochure.pdf read" for a file. "Your material read" was rejected because it can be read as an instruction.
4. **Scanned PDFs get an honest rail in slice 1.** A separate documents issue lets page reading supply the text when the text layer is empty. It is scheduled after the mockup sessions show how often first sources are scans, because every page becomes a paid page read.
5. **Onboarding card controls come in English and German** through an onboarding copy pack of about 60 keys, in the `embed-locale-packs.ts` pattern, with English as the fallback. Lands in slice 1 PR 8. Dashboard-wide localisation stays a separate decision.
6. **The crawl waits for the first question,** at most 60 s after the URL, so it starts seeded (D7).

Uploaded files become usable only as whole documents (D9). The mockup shows this: the first answer on the files path appears once the brochure is read in full.
