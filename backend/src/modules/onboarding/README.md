# Onboarding Module

Onboarding owns what "set up" means for a workspace and the brief an operator fills
to get there. It derives the five setup outcomes (job description signed, reading
finished, hand-off tested, live, first conversation) and the onboarding state, and
it keeps the brief: the operator's sources, the typed answers the interview
settles, and the draft's first answer to the operator's own question. Start here
when a change alters how an outcome is derived, what a brief holds, or when its
material is read.

For the broader repository map, see
[`docs/architecture/code-map.md`](../../../../docs/architecture/code-map.md).
The design is in `specs/1153-colleague-onboarding/spec.md`. The setup API is
documented in `docs-portal/content/api/workspace-setup.mdx`.

## Boundaries

- **Rules live here, rows do not.** `setupOutcomes.ts` and
  `domain/firstAnswerGate.ts` are pure functions over typed facts. Every table
  read sits behind a port in `contracts/`.
- **The setup outcomes take two ports in and give one out**
  (`contracts/setupOutcomes.ts`). `SetupOutcomeFactsStore` answers with the facts
  of one workspace's setup agent (`src/db/repositories/setupOutcomeFactsRepository.ts`);
  `HandOffDestinationPort.describe` says where an agent's hand-offs go now (addresses,
  the webhook's host, when the resolving skill last changed, and which route resolved it).
  `SetupOutcomesReader` is what the workspace summary, the setup-state route, Ray's
  context and the brief read.
- **The brief has one store.** `BriefStore` (`contracts/briefs.ts`) is the one port
  onto `onboarding_briefs`, `onboarding_brief_sources` and `onboarding_brief_slots`;
  `src/db/repositories/onboardingBriefRepository.ts` implements it. The slot keys and
  each value's schema live in `contracts/slots.ts`: every slot write is checked
  against its key's schema (`slotValueToStore`), every slot or source write bumps the
  brief's version, and a job's write never replaces a slot an operator gave.
- **Reading the material goes through one port per need** (`contracts/reading.ts`):
  `SourceProgress` and `DocumentExcerpts` over documents, chunks and crawls
  (`onboardingMaterialRepository.ts`), `KeyPageReader` over the wizard's
  `readKeyPages`, `SiteUrlDiscovery` and `WebsiteSources` over the crawler's
  discovery, `registerSource` and `enqueue`, `DocumentIntake` for pasted text,
  `DraftAnswerProbe` over Test Chat's keyed turns (`createKeyedTestTurns`) and
  the stored reply it reads back, and
  `OnboardingModelCalls` on the rewrite tier.
  `app/composition/onboarding.ts` adapts each of them. The `LanguageDetector`
  is the module's own (`languageDetection.ts`): `prompts/onboarding/detect-language.md`
  answers a BCP 47 tag through its schema, kept only when `Intl.getCanonicalLocales`
  reads it as one. The job description passes over a stored language that is no
  tag, to the agent's locale and then the operator's language.
- **The job description signs through two ports** (`contracts/jobDescription.ts`).
  `JobDescriptionAgentFacts` reads the agent's name, locale, publication and the
  token's agent members. `JobDescriptionUnitOfWork` makes every write of a signing in
  one transaction. `app/composition/onboardingBundleApply.ts` implements both, over
  the agent repository, the starter pack and `OnboardingBriefRepository.sign`.
- **Ray's thread is a port too.** `OnboardingMessages` (`contracts/briefs.ts`) opens
  a Ray conversation for the brief, posts a line about a brief event into it, and
  offers the job description there as Ray's proposal;
  `app/composition/onboardingCopilot.ts` implements it over Ray's conversations,
  proposals and proactive messages, and implements Ray's mode, context, tool, card
  and proposal ports over `OnboardingInterview` and `JobDescriptionService`.
  Ray's context lists each slot with `answered`, true for a settled or a skipped
  slot; a skipped slot carries no value, so Ray never asks for it again.
- **The first conversation has three ports** (`contracts/firstConversation.ts`).
  `FirstConversationSource` finds the earliest visitor conversation since the brief
  began and reads the facts of one (`src/db/repositories/firstConversationRepository.ts`,
  over the one definition of a counted conversation in `visitorConversations.ts`, which
  the setup outcome reads too, without the brief's lower bound). `AgentLiveSurface` (`contracts/setupOutcomes.ts`, one `LiveSurface` type shared with the
  `live` outcome) says whether an agent is published with a public door
  (`src/db/repositories/agentLiveSurfaceRepository.ts`); the interview and `LaunchCards` both read it. `FirstConversationAudit`
  records the operator's answer, content-free, in the audit log.
- **It imports only `shared/` and its own contracts.** Ray renders the outcomes
  through `deriveSetupGuidance`; the onboarding routes reach the brief through
  `OnboardingService`, and Ray reaches it through `OnboardingInterview`.

## The brief

`briefService.ts` is the service the onboarding routes call:

- `startBrief` opens the agent's brief, bound to the teammate who starts it; one
  brief per agent. For that teammate it also opens the brief's Ray conversation and
  binds it (`copilot_conversation_id`); a brief whose conversation was deleted gets
  a new one on its next start. Every start by that teammate posts
  `onboarding.opened` with the sources card and, once the brief holds it, the first
  answer (`threadPosts.ts`). Each post is keyed by its conversation and event, so a
  post already there adds nothing and one a stop or a deleted thread lost arrives.
- `addSource` takes a public site, uploaded files, pasted text, or `tell_myself`.
  A site is registered as a document source at once through the crawler's
  `registerSource`, so its address lives on the source; a site the workspace
  already has is reused as it is. Three sites an hour per brief.
  A new site is refused with `usage_limit_exceeded` when the plan has no document
  left beyond the ten it holds back for uploads, and with
  `website_crawling_disabled` when `WEBSITE_CRAWLER_ENABLED` is off. Giving a site
  again whose crawl start gave up starts it again. Pasted text is stored under a key
  of the brief and its words (`documentKeys` reads it back), so the same words given
  again, however they are spaced, return the source the brief holds and leave its
  document as it is; a file already on the brief is kept once the same way. Ray's
  `add_brief_source` reads `alreadyOnBrief` then.
- `recordAnswer` records `first_question`, `procedure` or `notes`, or skips one.
  An answer longer than its slot stores (2,000 characters, 1,000 a note) or a 51st
  note is refused with a 400.
- `sync` reconciles the brief with what the workers read: it enqueues the first
  read for newly ready files, the first answer once the gate opens, and the identity
  options (see below), and emits
  `onboarding.outcome_changed` once per outcome change (the snapshot lives in
  `onboarding_briefs.observed`). A brief's view carries the setup outcomes only
  while the workspace's setup reads this brief.

## The jobs

Nine kinds on the shared `background_jobs` table (`jobs.ts`), each payload ids and
enums only. A job whose precondition is gone is skipped with a typed reason.

- `onboarding.first_read` (rerun mode, one key per brief) reads each site's key pages
  on its own 30-second budget, the first chunks of ready files and the notes,
  detects the material's language, and writes proposed slots (`business_name`,
  `contact_email`, `likely_questions`, `needs_person`, `voice_samples`) from
  `prompts/onboarding/first-read.md`. A site that fails or times out gives no pages
  and is logged by error class; the other sources' findings still land. The files
  it read go in `observed.firstReadDocumentIds`, so sync asks for no second read.
- `onboarding.rank_pages` picks up to three of a site's discovered pages that answer
  the first question (`prompts/onboarding/rank-pages.md`) and stores them in
  `ranked_pages`, which keeps up to 20 sites. A page whose URL runs past the slot's
  2,048 characters is not offered, and is counted in
  `onboarding_urls_dropped_total`.
- `onboarding.start_crawl` starts a site's crawl once through the crawler's
  `enqueueOnSavedSettings`: the crawl runs on the source's saved page limit and URL
  patterns, so a site the workspace already crawls keeps its own, and takes the
  ranked pages as seeds and `reserveDocuments: 10` for this run only. The crawl stops
  ten documents short of the plan's room, so uploads still fit, writes nothing to
  the source, and reads `limitedByPlan` when the plan's cap binds. Its triggers
  (60 seconds after the site, the question skipped, the ranking stored, the operator
  giving the site again) each have their own key; the first one starts the crawl.
  When a question is recorded and its ranking is not stored, the timer asks for the
  ranking instead, which then starts the crawl; a ranking that gives up starts the
  crawl unranked.
  When the plan leaves no room, the source reads `limited_by_plan`; when the start
  gives up, `onDeadLetter` records it in `observed.crawlStartFailedSourceIds` and
  the source reads `failed`.
- `onboarding.first_answer` (one key per question) asks the draft the first question
  through a keyed Test Chat turn, skill effects suppressed, and stores the turn,
  what was read so far, and each cited source with its page and read position in
  `first_answer`; a cited source whose URL runs past 2,048 characters is kept
  without its URL and counted. A retry reads a completed turn back, waits on a
  running one, and retries a failed one: the first retry comes after 20 seconds,
  the second after 330, past Test Chat's 300-second lease. A usage-limit refusal or
  a dead letter records `observed.firstAnswerEnded` for the question it ran, and
  only while that question is still the brief's; the gate then reads closed with
  `usage_limit` or `answer_failed` until the operator records the question again,
  the same words included, or adds a source.

- `onboarding.assemble` (one key per procedure, and `skipped` for a skipped one) runs
  after the operator records or skips the procedure. It writes the `purpose` slot (at most 600 characters, in the operator's
  language, from `prompts/onboarding/purpose.md`), then asks `PackDrafter`
  (`contracts/reading.ts`, over `agentStarterPack`) to draft from the procedure and
  the brief's facts in the visitors' language. The procedure answers what should
  happen when a visitor needs a person, so the job requires the routine to hand off
  (`requiresHandOff`): a draft that ends without one is repaired, or replaced by the
  message-taking routine. A skipped procedure counts as answered: the job drafts with
  no procedure (`PackDrafter.procedure` is absent, and `purpose` carries the business
  facts as text), the purpose prompt is told there is none, and the routine is the
  message-taking one (`messageTakingRoutine` on the starter pack's brief input), which
  hands off. The job is stale if the operator types a procedure meanwhile. The `routine` slot holds the draft,
  its validation and `routineOrigin` (`drafted`, `repaired` or `fallback`, see
  `../agentStarterPack/README.md`); it is `skipped` when not even the fallback
  routine could be written. The `never_list` slot holds the drafted rules, each kept
  by default. A job never replaces a slot the operator shaped, and it writes nothing
  when the procedure changed while it ran. It counts
  `radioso_onboarding_routine_origin_total{origin}`, with `message_taking` for the routine a skipped procedure gets.

- `onboarding.identity_options` (one key per question, or one for a brief with no
  answer) writes `voice_options`: three voices and three names from
  `prompts/onboarding/identity-options.md`, each field clipped at a sentence to its
  budget, with a sample reply only when there is an answer. The first answer's job
  asks once it stores its answer. Sync asks when no answer will come, once the first
  read has landed or no source is still being read. With no answer, voice sample or
  business name, the slot is skipped as `nothing_to_suggest_from`, and sync asks
  again once a first read lands. A dead letter skips it as `options_failed`. The
  output budget is a token per requested character, so a script that spends a token
  on every letter or two never cuts the JSON short.
- `onboarding.offer_job_description` (one key per brief, rerun when asked again
  while it runs) is asked for after any answer while the brief awaits its job
  description (`requestJobDescriptionOffer`): the drafts often finish before the
  voice and the name are chosen, so the last card's answer is what the
  description waited for. It runs the same offer the drafting jobs run.
- `onboarding.notes_ingest` (one key per brief) is enqueued inside the signing's
  transaction. It stores the signed notes as one text document, "Notes from you" in
  the operator's language, under the external id `onboarding-notes:<briefId>`, so
  signing again revises the same document. When the plan has no room for it, it
  records `observed.notesIngestEnded: limited_by_plan` and is skipped; a dead letter
  records `failed`. The `tell_myself` source then reads `limited_by_plan` or
  `failed`.

- `onboarding.go_live` (one key per brief) is enqueued inside the signing's transaction and
  posts the go-live card with Ray's line (`onboarding.go_live_ready`), keyed by the brief, so
  the card does not wait for Ray's next turn. It skips a brief that is unsigned, completed or
  without a thread, and an agent already published.
- `onboarding.first_conversation` (one key per conversation) posts the first-conversation
  card into the brief's thread (`threadPosts.ts`, `announceFirstConversation`). Its facts
  for Ray's line are enums: the channel, what the hand-off came to, and whether a routine
  ran. A job for a conversation the brief no longer holds, a brief the operator answered,
  or a conversation erased since is skipped; a brief with no thread yet gets the card when
  its operator next opens the thread.

Once the first answer is on the brief, `onboarding.first_answer` posts
`onboarding.first_answer_ready` with the `first_answer` card to the brief's Ray
conversation, keyed by the question, so a retry that finds the answer stored posts it
again and the post lands once.

`domain/firstAnswerGate.ts` decides when the first answer runs: after the question,
once each site has its ranked pages ready (or twenty pages, or a finished crawl)
and every file given before the question is read. It closes with a reason when the
question is skipped or nothing is readable. A file with no text layer, such as a
scanned PDF, fails as `empty_content`.

## The job description

`jobDescription.ts` (`JobDescriptionService`, the `OnboardingBundle` port) reads the
brief as the job description Ray proposes and the operator signs. `draft` answers
`ready` with the payload (`presentation.routineDrafted` is false when no routine was written, so the card says none takes a message) and its version token, `not_ready` with what it waits for
(`procedure`, `assemble`, `purpose_missing`, `identity_options`, `name`; a
skipped procedure is answered, so it waits on `assemble`), or
`signed`. `domain/jobDescription.ts` holds the rules, pure:

- Every item has a lifecycle. `draft` items ship with Go live: the instruction
  (purpose, voice and the operator's adjustment, within the agent's 2,000
  characters), the greeting, the rules and the routine. `live` items apply when the
  description is signed: the name and the language. `fixed` items are product
  defaults that signing writes nothing for: the AI disclosure and the hand-off.
- The greeting, the rules, the routine and the notes can be unticked. An unticked
  rule is kept on the brief as `kept: false`; an unticked routine or notes slot, and
  a never list with no rule left, are `declined`. An unticked greeting is
  `greetingKept: false` on the voice, and a reopened brief never offers it again.
- A skipped `voice_options` slot leaves the description without a voice: the
  instruction is the purpose, there is no greeting, and the name falls back to the
  business's or the agent's own.
- The greeting is offered only when the exact-content rules accept it for the
  agent's locale. A rule or routine whose name the agent already has is marked
  `nameTaken` and signing leaves it out.
- The version token is `jd1.<brief>.<draft>.<agent>`, one digest per member, so a
  stale apply names what moved: `brief_changed` for any slot or source write,
  `agent_draft_changed` for the draft generation or the directive and routine names,
  `agent_changed` for the agent's `updated_at` or name.
- A brief keeps the proposal that signed it (`signedProposalId`). Applying a
  proposal that is no longer pending, the signing one included, is refused by the
  copilot's apply claim with 409 `conflict` before signing runs. Only an apply
  whose earlier claim was interrupted after its signing committed, and reclaimed
  once its lease lapsed, reaches signing again: that same proposal returns
  `applied` with `{briefId, agentId, alreadySigned: true}` and writes nothing, and
  any other proposal is stale.

Signing (`app/composition/onboardingBundleApply.ts`) runs the rules' coherence calls
first, with no lock held. It then takes the agent's draft lock and its row lock
(`lockAgentForWrite`), checks the token again, and writes, all on one transaction:

- the brief marked signed with its settled or declined slots;
- the rules and the routine through the starter pack;
- the draft instruction and greeting;
- the live name and locale;
- the setup purpose, for the workspace's default agent;
- the notes job.

Ray proposes the description as one `onboarding_bundle` proposal
(`operatorCopilot/onboardingBundleProposalAdapter.ts`), whose token is read through
`versionToken` on every card load, and signs it by applying that proposal with the
item keys the operator unticked. A proposal pending in the thread at the same
version is handed back rather than drafted twice; the store finds or creates it
under an advisory lock on the brief, so a turn and an offer make one. A proposal
stays on the first message that carries it: the propose tool answers
`already_proposed` for one already in the thread, and the offer posts nothing for
it. Recording or skipping the procedure, or Ray
asking while the description still waits, marks the wait on
`observed.jobDescriptionAwaited` (`jobDescriptionOffer.ts`). The assemble and
identity-options jobs, finishing or giving up, and the offer job an answer asks
for, run `createJobDescriptionOffer`,
which composition wires: it claims the mark, drafts the description, and offers it
through `OnboardingMessages.offerJobDescription` only between cards (the
interview's `openCard` is null), under the event
`onboarding.job_description_ready:<briefId>:<versionToken>`, so a retried job posts
the same proposal once. A description still waiting, a card still open, or an offer
that fails puts the mark back for the next job or Ray's next turn, and a failed
offer never fails the job. A description that was not ready is drafted once more
after the mark is back, since a job that ended the wait meanwhile found no mark.

A failure anywhere rolls all of it back. A name the agent took after the
description was drafted refuses the signing with `name_taken`, and nothing is
written. The agent's live-write side effects (`AgentService.completeExternalWrite`)
and the starter pack's audit run after the commit. One that fails is logged and
the result carries `followUp: "side_effects_incomplete"`.

## The interview in Ray's thread

`interview.ts` is the brief as its Ray conversation works it. A turn runs in the
onboarding mode while an open brief is bound to that conversation and to the
operator taking the turn; the mode carries every onboarding conversation of the
workspace, which the onboarding turn cap counts across. Each turn reads
`OnboardingRayContext`: the brief's outcomes, sources and their reading states,
slot summaries (300 characters at most), the first-answer gate, the card the brief
waits on (`openCard`), the cards Ray may show next (`allowedCards`), the name the
operator chose (`assistantName`), and whether the job description is ready
(`jobDescription`, with what it waits for). `jobDescription.next` is what Ray does
about it: `propose` once it is ready, no card is open and no proposal of it is
pending in the thread at its version token (`JobDescriptionProposals`, a port
composition implements over Ray's proposals); `proposed` while one is;
`dismissed` once the operator dismissed the proposal at that version, which Ray
proposes again only when asked; `wait` while it is not ready; `none` while a card
is open or the brief is signed.
`recordAnswer` returns the plan's next `openCard` and `jobDescription.next` with
the slot it recorded. The voices and names stay out of the slot summaries, so Ray
shows their cards rather than retelling them.

`domain/interviewCards.ts` plans the interview as a pure function: material first,
then the operator's own question, then the verdict on the first answer, then the
voice and the name once `voice_options` holds them, then the procedure. Ray shows the question cards the plan allows and the sources card until
the brief is signed, so files can follow a site; the first-answer card arrives with
the event that reports it. Once a card is answered, `cardAfterAnswer` names the
card the plan asks now, when Ray may show it, and the turn carrying the answer
shows it with Ray's reply, or points to it while it is still open above. Ray's tools record through the same service the routes
call: `addSource` for a site, pasted text or `tell_myself`, and `recordAnswer` for
`first_question`, `procedure` and `notes`. `voice_adjustment` keeps the operator's
own words on the voice they chose or skipped (300 characters at most), and a skip clears them. Ray records the operator's verdict on
the first answer as `first_answer`, `right` or `not_quite` with an optional
correction, which is also kept as a note once. `first_answer_verdict` holds the
digest of the question its answer was to; a verdict on an earlier question's answer
is no verdict on the current one, so the plan asks again.

A card's answer is the click on it: a site, files, text or `tellMyself` on the
sources card, a guess by its place and its words or a skip on a question card, a
verdict and an optional correction on the first-answer card, a voice by its place
with an optional adjustment or a skip on the voice card, and a name picked or typed
or a skip on the name card. A skipped voice settles as the first voice, origin
`assumed`, so a later `voice_adjustment` is kept on it; a skipped name leaves the
choice to the job description, which takes the brief's name, marked `assumed`.
The voice and name cards carry the digest of the options they show. A card the
brief no longer asks is refused with `card_stale` before anything is kept: a
question answered since, a guess whose words at that place changed, a first answer
to an earlier question, a voice or name card whose options were drafted again or
whose choice is made, or any card on a signed or completed brief. A voice at a
place the card does not offer, or a picked name it does not offer, is refused with
400 `invalid_card_answer`. Each card takes one
answer: `claimCardAnswer` stores the answer's digest under the card in
`onboarding_briefs.observed.cardAnswers` in one update, a different answer reads
`already_answered`, and a repeat of the same one is applied again, because the first
try may have stopped between claiming and recording. An answer that fails to apply
gives the card back. The turn that carries a card's answer records nothing more: its
message is only the card's label, so `add_brief_source` and `record_brief_answer`
(descriptors marked `recordsOperatorWords`) stay offered, change nothing on it and
complete as `{ alreadyRecorded: true }`, so the activity reads as done.

## Going live and the first conversation

`launchCards.ts` (`LaunchCards`) holds the two cards that close the interview;
`domain/launchCards.ts` holds their references, answers and what guests get. Neither
reads a visitor's words.

- **`go_live`** is posted when the job description is signed, and Ray shows it again when asked, once the job description is signed and the agent is not
  published (`planInterview` asks for it, the published state read live). It presents the
  agent's id and name, whether it is published and has a public door, the link switch's
  default (on), and what guests get: the kept rules, the routine's name and whether the
  greeting is kept; rules and the routine count while their slot is `proposed` or `settled`
  (signing writes only what the operator unticked, as `declined` or `kept: false`). The operator publishes through the agent's own routes; the click is
  the card's answer `{published: true, linkEnabled}`, and it is taken only against the
  agent's real state: `go_live_not_published`, or `go_live_link_off` when the link is
  reported on with no door. The answer writes nothing on the brief.
- **Detection** runs in `sync`, once the job description is signed (setup cannot complete
  before it). While the brief holds no first conversation, reconcile
  asks `FirstConversationSource.findFirst` for the earliest conversation since the brief
  began (spec 3.3 with a lower bound, so an older conversation is never announced as "just
  used"), stores it on the brief (`recordFirstConversation`, once), and enqueues
  `onboarding.first_conversation`, only when that update newly sets the id, so later syncs
  enqueue nothing. An announcement lost between the two writes arrives when the operator next
  starts the brief, which posts the card again.
- **`first_conversation`** is posted by the job and presents the conversation's time,
  channel, the routine that last ran (id and outcome) and the hand-off's result, read
  from the delivery rows each time the card is shown (`domain/handOffDelivery.ts`, the
  one reading the setup plan uses too): `handoff_sent`, `mail_not_sent` (the `log` or `noop`
  driver recorded the notice), `notice_refused` with its reason, `notice_queued` (a
  routine handed off and dispatch has recorded nothing yet), `routine_running` (a run is
  still open) or `answered` (no hand-off so far). Both repositories return the delivery's
  stored outcome, read across both channels with `latestNoticeOf` (a notice leaves a row
  per address and one for its webhook, and counts as sent when any of them went out; a
  webhook's host stands in for the recipient), and `domain/handOffDelivery.ts` maps it. Ray's line gets the same state
  so far, worded as such, and never a final outcome. For `handoff_sent` the card also
  carries `recipient`, the operator's own notice destination from the delivery row
  (`handOffRecipientOf`); Ray's line never gets it.
- **"Was that you?"** takes `{by: "operator" | "visitor"}`. `markFirstConversation`
  writes `first_conversation_by`, `first_conversation_answered_at` and
  `setup_completed_at` in one statement, once; the same answer again is recorded again
  without a second audit event, another answer reads `already_answered`, and an answer
  about a conversation the brief does not hold, or on an unsigned brief, is `card_stale`. With `setup_completed_at`
  set, `OnboardingInterview.modeFor` answers null and the thread runs in Ray's default
  mode. The turn that carries the answer decides its mode again once the answer settles, so
  it runs in the default mode with the default prompt and tools and is told that setup is
  complete; it stays priced as the onboarding turn it was admitted as. The audit event `onboarding.first_conversation_marked` (recorded only while the
  conversation exists) and the telemetry event of the same name carry ids and `by`.

## What the outcomes mean

- The setup agent is the agent of the workspace's open brief, else the default
  agent, else none (every outcome `todo`).
- `material_read` is `in_progress` with `reading` while a crawl runs or a site waits
  for its crawl to start, `done` once anything is ready, `limited_by_plan` when
  the plan's documents left a site's crawl no room and nothing else was read, and
  `crawl_failed` when a site's crawl start gave up and nothing else was read.
- `first_conversation` counts a production conversation on `anonymous` or
  `website_embed` with an assistant message that is not a teammate's takeover
  reply. Test Chat, Ray's probe turns and API channels never count.
- `hand_off_tested` follows one rule in `setupOutcomes.ts`, first match wins: no destination
  and no Inbox choice is `todo` (`no_hand_off`); a received test copy to an address in the
  current destination is `done` (`received`); a delivered webhook notice (test or real) to the
  current webhook host, created after the destination's skill last changed, is `done`
  (`webhook_delivered`); the Inbox choice is `in_progress` (`inbox_only`, which guidance
  reports as `skipped`); then the latest test or real notice (`notice_sent`, `mail_not_sent`
  for the `log` driver's `not_dispatched`, `notice_refused` with its `reason`); else
  `destination_only` (with `to`: `owner` or `recipients`, each with `_and_webhook`, or `webhook`; the owner's mail is told apart from set recipients by `HandOffDestination.emailsFromOwner`). The facts
  (`SetupOutcomeFacts.handOff`) are read for the destination the agent has now: mail rows to its
  addresses and webhook rows to its host only, so a notice sent before the destination changed is
  neither the latest notice nor proof. A real notice's webhook proof is also bounded by the release
  its conversation is pinned to. The reads start at `notification_deliveries_agent_idx` (real
  notices through their production conversation, test notices without it); the walk over one
  agent's rows is unbounded, and a partial index on `(agent_id, created_at DESC, id DESC) WHERE
  kind = 'test' OR channel = 'webhook'` is the follow-up that bounds it. `deriveSetupOutcomes` takes the Inbox choice as an
  optional input; the brief has no slot for it yet, so every caller leaves it off.
- The job description's hand-off item lists where notices go (addresses and the webhook's
  host, never its URL) and whether setup called the hand-off tested, with the day it checked,
  read through `JobDescriptionHandOffReader` when a ready draft is proposed or offered. A
  failing read leaves the line out. It is display only: it is not in the
  version token and the signing never reads it.
- `onboarding.state` is `eligible` (no brief, not dismissed, nothing published,
  nothing counted), `open` (a brief in progress), `done` or `ineligible`. A dismissal
  (`workspace_setup_state.dismissed_at`) holds with a brief in progress, so the operator
  can always leave; a completed brief stays `done`.

## Observability

Every job runs under the `onboarding.job` span and counts
`radioso_onboarding_jobs_total{job,outcome}` and
`radioso_onboarding_job_duration_seconds{job}`; a model failure counts
`radioso_onboarding_model_failures_total`, and the time from the first question to
its answer is `radioso_onboarding_first_answer_seconds`. Telemetry events
(`onboarding.brief_started`, `onboarding.source_added`, `onboarding.answer_recorded`,
`onboarding.outcome_changed`, `onboarding.job_finished`, `onboarding.bundle_applied`,
`onboarding.card_answered`, `onboarding.first_conversation_marked`) carry ids, counts and enums:
never page or document text, a prompt, a completion, an answer or a slot value. An
offered job description counts `radioso_onboarding_job_description_offers_total{outcome}`
(`posted`, `not_ready`, `card_open`, `failed`), and a failed offer logs
`onboarding_job_description_offer_failed` with the error's class. A failed audit of the first-conversation answer logs `onboarding_first_conversation_audit_failed` with the error's class and never undoes the answer.

## Public Surfaces

- `public.ts`: the contract types, `SetupOutcomesService`, `deriveSetupOutcomes`,
  `deriveSetupGuidance`, `OnboardingService`, `JobDescriptionService`,
  `OnboardingInterview`, `LaunchCards` and the card answer schemas, the nine job handlers.
- `contracts/`: the outcome, brief, reading and job description ports.
- HTTP: `app/http/routes/onboardingRoutes.ts` (`/api/v1/onboarding/briefs`,
  session-only).

## Tests

- `cd backend && pnpm exec vitest run tests/unit/onboarding` (outcomes, the gate, the service, the nine jobs, the job description, the interview in Ray's thread, the launch cards and the hand-off reading)
- `cd backend && pnpm exec vitest run tests/unit/operatorCopilot/copilot-onboarding-tools.test.ts tests/unit/operatorCopilot/copilot-onboarding-bundle.test.ts` (Ray's onboarding tools, cards and job description proposal as composition wires them)
- `cd backend && pnpm exec vitest run tests/contract/onboarding-briefs.contract.test.ts` (the routes)
- `cd backend && pnpm exec vitest run tests/unit/workspace-summary-setup-signals.test.ts tests/unit/operatorCopilot/copilot-setup-context.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/setup-outcomes.integration.test.ts tests/integration/onboarding-briefs.integration.test.ts tests/integration/onboarding-bundle-apply.integration.test.ts tests/integration/onboarding-thread.integration.test.ts tests/integration/first-conversation.integration.test.ts` (needs `INTEGRATION_DATABASE_URL`)
