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
  `HandOffDestinationPort` asks whether a hand-off would reach anyone.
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
  `DraftAnswerProbe` over Test Chat's keyed turns (`createKeyedTestTurns`), and
  `OnboardingModelCalls` and `LanguageDetector` on the rewrite tier.
  `app/composition/onboarding.ts` adapts each of them.
- **It imports only `shared/` and its own contracts.** Ray renders the outcomes
  through `deriveSetupGuidance`; the onboarding routes reach the brief through
  `OnboardingService`.

## The brief

`briefService.ts` is the service the onboarding routes call:

- `startBrief` opens the agent's brief, bound to the teammate who starts it; one
  brief per agent.
- `addSource` takes a public site, uploaded files, pasted text, or `tell_myself`.
  A site is registered as a document source at once through the crawler's
  `registerSource`, so its address lives on the source; a site the workspace
  already has is reused as it is. Three sites an hour per brief.
  A new site is refused with `usage_limit_exceeded` when the plan has no document
  left beyond the ten it holds back for uploads, and with
  `website_crawling_disabled` when `WEBSITE_CRAWLER_ENABLED` is off. Giving a site
  again whose crawl start gave up starts it again.
- `recordAnswer` records `first_question`, `procedure` or `notes`, or skips one.
  An answer longer than its slot stores (2,000 characters, 1,000 a note) or a 51st
  note is refused with a 400.
- `sync` reconciles the brief with what the workers read: it enqueues the first
  read for newly ready files and the first answer once the gate opens, and emits
  `onboarding.outcome_changed` once per outcome change (the snapshot lives in
  `onboarding_briefs.observed`). A brief's view carries the setup outcomes only
  while the workspace's setup reads this brief.

## The jobs

Five kinds on the shared `background_jobs` table (`jobs.ts`), each payload ids and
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

- `onboarding.assemble` (one key per procedure) runs after the operator records a
  procedure. It writes the `purpose` slot (at most 600 characters, in the operator's
  language, from `prompts/onboarding/purpose.md`), then asks `PackDrafter`
  (`contracts/reading.ts`, over `agentStarterPack`) to draft from the procedure and
  the brief's facts in the visitors' language. The `routine` slot holds the draft,
  its validation and `routineOrigin` (`drafted`, `repaired` or `fallback`, see
  `../agentStarterPack/README.md`); it is `skipped` when not even the fallback
  routine could be written. The `never_list` slot holds the drafted rules, each kept
  by default. A job never replaces a slot the operator shaped, and it writes nothing
  when the procedure changed while it ran. It counts
  `radioso_onboarding_routine_origin_total{origin}`.

`domain/firstAnswerGate.ts` decides when the first answer runs: after the question,
once each site has its ranked pages ready (or twenty pages, or a finished crawl)
and every file given before the question is read. It closes with a reason when the
question is skipped or nothing is readable. A file with no text layer, such as a
scanned PDF, fails as `empty_content`.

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
- `hand_off_tested` reaches `in_progress` at most. Its detail reports the latest
  production notice (`notice_sent`, `mail_not_sent` for the `log` driver's
  `not_dispatched`, `notice_refused`).
- `onboarding.state` is `eligible` (no brief, not dismissed, nothing published,
  nothing counted), `open`, `done` or `ineligible`.

## Observability

Every job runs under the `onboarding.job` span and counts
`radioso_onboarding_jobs_total{job,outcome}` and
`radioso_onboarding_job_duration_seconds{job}`; a model failure counts
`radioso_onboarding_model_failures_total`, and the time from the first question to
its answer is `radioso_onboarding_first_answer_seconds`. Telemetry events
(`onboarding.brief_started`, `onboarding.source_added`, `onboarding.answer_recorded`,
`onboarding.outcome_changed`, `onboarding.job_finished`) carry ids, counts and enums:
never page or document text, a prompt, a completion, an answer or a slot value.

## Public Surfaces

- `public.ts`: the contract types, `SetupOutcomesService`, `deriveSetupOutcomes`,
  `deriveSetupGuidance`, `OnboardingService`, the five job handlers.
- `contracts/`: the outcome, brief and reading ports.
- HTTP: `app/http/routes/onboardingRoutes.ts` (`/api/v1/onboarding/briefs`,
  session-only).

## Tests

- `cd backend && pnpm exec vitest run tests/unit/onboarding` (outcomes, the gate, the service, the five jobs)
- `cd backend && pnpm exec vitest run tests/contract/onboarding-briefs.contract.test.ts` (the routes)
- `cd backend && pnpm exec vitest run tests/unit/workspace-summary-setup-signals.test.ts tests/unit/operatorCopilot/copilot-setup-context.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/setup-outcomes.integration.test.ts tests/integration/onboarding-briefs.integration.test.ts` (needs `INTEGRATION_DATABASE_URL`)
