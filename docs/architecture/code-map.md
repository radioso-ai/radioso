---
title: "Code Map"
description: "Navigation map from product areas to public surfaces, owners, tests, and related docs for focused feature work."
last_updated: 2026-12-18
---

# Code Map

This map is a starting point for feature work. It is not a generated inventory.
Use it to find the right owner, public surface, tests, and docs before reading
large parts of the repository.

## How To Use This Map

Start with the user-facing surface, then follow the ownership boundary:

1. Find the product area below.
2. Read the public entry points and contracts before internals.
3. Check the linked docs or specs for product decisions.
4. Use the suggested searches to find current call sites.
5. Run the focused tests before broader CI.

If a feature needs several unrelated areas, write a short feature brief in
`.context/` first. See [Agent Context Workflow](../agent-context-workflow.md).

## Integration Test Database Safety

PostgreSQL-backed integration tests change database contents. The Vitest guard runs before integration files load and accepts only a database whose name ends in `_test`, carries the disposable-test marker, and resolves to a different live PostgreSQL database than `DATABASE_URL`. Local and GitHub CI provision and mark fresh databases through `backend/scripts/prepareIntegrationDatabase.ts`; application startup does not set `INTEGRATION_DATABASE_URL`. The Enterprise Edition test lane uses the same marked database boundary.

For a focused run outside the CI harness, create a disposable PostgreSQL database first, then acknowledge and mark that exact database:

```bash
cd backend
export INTEGRATION_DATABASE_URL=postgres://postgres:postgres@127.0.0.1:55432/radioso_test
export RADIOSO_INTEGRATION_DATABASE_NAME=radioso_test
pnpm run test:integration:prepare
unset RADIOSO_INTEGRATION_DATABASE_NAME
pnpm exec vitest run tests/integration/<focused-test>.test.ts --no-file-parallelism
```

The preparation command writes the marker but does not create the database. Keep the test database on a disposable server or container because migration suites create and drop generated databases and extensions as part of their coverage. The automated harness creates a cluster-privileged runner inside that throwaway container; its credential is not used for application databases.

Primary paths:

- `packages/integration-test-support/src/index.ts`
- `backend/tests/support/integrationDatabaseSafety.ts`
- `ee/packages/backend-module/integrationDatabaseGlobalSetup.ts`
- `backend/tests/support/integrationDatabaseGlobalSetup.ts`
- `backend/scripts/prepareIntegrationDatabase.ts`
- `scripts/local-ci-checks.sh`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/integrationDatabaseSafety.test.ts tests/unit/integrationDatabaseCleanupPolicy.test.ts`
- `node --test tests/bootstrap/integration-database-safety.test.mjs`

## Local Development Bootstrap

Owns host-side environment generation, prerequisite checks, local port allocation,
Docker Compose startup, and readiness reporting. The Node launcher is the shared
implementation; platform wrappers only locate and invoke it.

Should not own application behavior, container dependency installation, database
migrations, or service lifecycle rules inside the containers.

Primary paths:

- `scripts/run-dev.mjs`
- `scripts/bootstrap/`
- `run-dev.sh`
- `run-dev.cmd`
- `docker-compose.yml`
- `docker-compose.dev.yml`
- `.gitattributes`

Focused checks:

- `node --test tests/bootstrap/*.test.mjs`
- `docker compose -f docker-compose.yml -f docker-compose.dev.yml config --quiet`

Related docs:

- [Run locally](../../docs-portal/content/quickstarts/run-locally.mdx)

## Backend HTTP Surface

Owns request validation, authentication middleware, response presentation, and
OpenAPI registration.

Should not own domain decisions, queue selection, provider behavior, retrieval
ranking, or storage-specific logic.

Primary paths:

- `backend/src/app/http/README.md`
- `backend/src/app/http/routes/`
- `backend/src/app/http/schemas/`
- `backend/src/app/http/presenters/`
- `backend/src/app/http/middleware/`
- `backend/src/app/http/openapi/`
- `backend/src/app/http/routes/replyImageRoutes.ts` — the unauthenticated
  `GET /api/v1/public/reply-images/{imageId}/{width}`, serving a reply block's
  stored image by its capability id through `AppDependencies.replyImageObjectLookup`,
  within each calling source's budget of public reads (`public.reply_image`);
  `replyImageAddress.ts` beside it owns the path, the served widths (spelled from
  the documents contract's `DOCUMENT_IMAGE_RENDITION_WIDTHS`), the URL builder and
  the lookup port, which has the documents lookup's shape under the route's name;
  `src` names `DOCUMENT_IMAGE_DEFAULT_WIDTH`, `srcSet` the card widths, `fullSizeSrc` the full-size width, and a lookup answers a width with the widest
  stored copy no wider (`backend/src/shared/domain/widestRenditionWithin.ts`)

Useful searches:

- `rg "router\\." backend/src/app/http/routes`
- `rg "register.*Path|openApi" backend/src/app/http`
- `rg "z\\.object|validate" backend/src/app/http`

Focused checks:

- `cd backend && pnpm run test:contract`
- `cd backend && pnpm run test:integration`
- `pnpm run check:api-contracts` when public API contracts change

Related docs:

- [API Contract Workflow](../api-contract-workflow.md)
- [Architecture Extension Points](../architecture-extension-points.md)

## Application Composition

Owns default wiring for adapters, registries, capability policies, storage,
dispatchers, providers, sinks, and optional modules.

Should not own product rules. Domain behavior belongs in modules. Composition
assembles implementations.

Primary paths:

- `backend/src/app/composition/README.md`
- `backend/src/app/composition/defaultComposition.ts`
- `backend/src/app/composition/applicationModule.ts`
- `backend/src/app/composition/builtIn/`
- `backend/src/modules/*/composition.ts`
- `backend/src/modules/connectors/services/public.ts` — the connector host
  services application wiring builds: the chat and ingestion ports, the
  registry, the management service, and the chunk ids a review draft drew on

Useful searches:

- `rg "register|create.*Composition|Capability" backend/src/app/composition backend/src/modules`
- `rg "composition" backend/tests backend/src`

Focused checks:

- `cd backend && pnpm run build`
- `cd backend && pnpm run test:composition`

Related docs:

- [Architecture Extension Points](../architecture-extension-points.md)

## Persistence And Data Access

Owns the Postgres implementations of persistence ports: queries, row→record mapping,
migrations, and the generated schema snapshot. Data access goes through **Kysely** (the
typed query builder) on the shared `pg.Pool`; Postgres-specific fragments live in
`shared/infra/kysely/sqlHelpers.ts`, and the `DB` type is generated from the migrations
(`pnpm run db:types`). Raw `pg` SQL is confined to a small allowlist — the migration runner,
the `Database` pool wrapper, the pgvector/full-text adapters, and the connector files bound to
the published `@radioso/connector-api` contract — enforced by `pnpm run lint:no-raw-sql`
(`backend/scripts/checkNoRawSql.mjs`). Migrations themselves stay raw `.sql`.

`pnpm run lint:unbound-methods` (`backend/scripts/checkUnboundMethods.mjs`) catches a class or
interface method being passed or stored without its receiver, including first-party
workspace packages. Bind the method or pass an arrow that calls it with its owner;
reviewed structural-port exceptions use a path, member, and receiver fingerprint in
the allowlist beside the script. Backend CI and `pnpm run ci:local` run the complete
backend lint chain.

Should not own product rules. Domain modules depend on a `*RepositoryPort` (a
type) and never import `pg`, Kysely, the `Database` class, or a concrete repository.

Primary paths:

- `backend/src/db/repositories/README.md` — start here; worked example for adding
  an entity (migration → port → row mapper → repository → composition wiring)
- `backend/src/db/repositories/` — repository adapters and row mappers
- `backend/src/db/migrations/` — schema; system of record, applied in order
- `backend/src/db/schema.sql` — generated read-only snapshot of the full schema
- `backend/src/shared/infra/database.ts` — the pg Pool wrapper; exposes `.kysely` (the
  shared `Kysely<DB>`) plus the legacy `query`/`queryOne`/`withTransaction` used by the
  migration runner and allowlisted raw-SQL adapters
- `backend/src/shared/infra/databaseConnectionFailure.ts` — names a failure to get a database
  connection: an unreachable database or an exhausted pool. `Database`'s pool marks failures
  raised while borrowing a connection. `backend/src/shared/errors/databaseFailureReport.ts` turns
  either kind into its report (`database.unavailable` or `database.pool_exhausted`), which the
  HTTP error handler (with a 503) and a failed chat turn's report both use
- `backend/src/shared/infra/kysely/` — `kyselyDatabase.ts` (builds Kysely on the pool),
  generated `schema.ts` (the `DB` type), and `sqlHelpers.ts` (the only home for
  Postgres-specific fragments: pgvector, jsonb, `now()`, etc.)
- `backend/src/app/server/builders/infra.ts` — where repositories are wired (`database.kysely`)

Credentials encrypted under `CONNECTOR_ENCRYPTION_KEY`:

- `backend/src/shared/infra/crypto/fieldEncryption.ts` — the cipher. It reads two stored forms, keyed
  (`v1.<key id>.` header bound as AAD) and unkeyed, under any key in a ring whose previous keys only
  decrypt. `FIELD_ENCRYPTION_WRITE_FORMAT` decides what `encryptField` writes: `unkeyed`, the form
  the release before #1610 reads, until a later release flips it to `keyed`. Composition passes
  services the ring from `connectorEncryptionKeys(env)` (`app/config/env.ts`), never the raw key;
  application modules get it as `credentialKeys` in their action handler factory context.
- `backend/src/db/repositories/encryptedFieldRepository.ts` — `ENCRYPTED_FIELD_LOCATIONS`, every
  encrypted column. A new encrypted column adds an entry there; name it `*_ciphertext` and
  `backend/tests/unit/encrypted-field-locations.test.ts` checks the schema against the list (any column
  named `*ciphertext*`, `*sealed*` or `*encrypted*`, less the commented exclusions).
- `backend/src/credentialReencryption.ts` and `app/cli/credentialReencryptionCommand.ts` — the key
  rotation CLI (`pnpm run credentials:reencrypt`). A deploy-time CLI with no HTTP route, so it sits
  outside the copilot coverage map. Procedure: `docs-portal/content/operators/self-hosting-operations.mdx`.
  Focused tests: `fieldEncryption.test.ts`, `credential-reencryption-command.test.ts`,
  `encrypted-field-repository.integration.test.ts`.

Useful searches:

- `rg "implements .*RepositoryPort" backend/src/db/repositories`
- `rg "new .*Repository\(database.kysely" backend/src/app/server/builders/infra.ts`

Focused checks:

- `cd backend && pnpm run db:schema:check` (drift gate; runs in CI + `ci:local`, needs Docker)

## Audit

Owns durable audit-event persistence and the shared metadata shape a write path
attaches to a logged event (retrieval diagnostics, product analytics, errors).
Other modules call into it to record an actor-attributed event; it does not
decide what is audit-worthy.

Public surfaces and key files:

- `backend/src/modules/audit/contracts/index.ts`
- `backend/src/modules/audit/composition.ts`
- `backend/src/modules/audit/services/auditService.ts`
- `backend/src/modules/audit/requestAuditContext.ts`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/audit-event-log-line.test.ts tests/unit/audit-analytics-sink.test.ts tests/unit/audit-event-retention.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/audit-event-repository.integration.test.ts`

## Security

Owns abuse-control rate limiting (sliding-window attempt counters, with Redis
and in-memory fallback adapters) and encrypted workspace provider credentials
for bring-your-own model and provider API keys.

Public surfaces and key files:

- `backend/src/modules/security/contracts/abuseControl.ts`
- `backend/src/modules/security/services/abuseControlService.ts`
- `backend/src/modules/security/infrastructure/redisAbuseControlRepository.ts`,
  `fallbackAbuseControlRepository.ts`
- `backend/src/modules/security/domain/slidingWindowReadmission.ts` (when a
  refused caller is admitted again, which a `429` reports)
- `backend/src/modules/security/credentials/services/workspaceProviderCredentialsService.ts`

The sliding window itself runs in three places that must agree:
`consumeAbuseControlEntry` in `backend/src/shared/infra/kysely/sqlHelpers.ts`,
the Redis consume script, and `InMemoryAbuseControlRepository` in
`backend/tests/support/fakes.ts`.

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/abuse-control-service.test.ts tests/unit/abuse-control-composition.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/abuse-controls.integration.test.ts tests/integration/abuse-control-repository.integration.test.ts tests/integration/redis-abuse-control-repository.integration.test.ts`
  (the Redis suite needs `ABUSE_CONTROL_TEST_REDIS_URL`)

## Machine Access

Owns personal API credentials and service accounts for the Agent API and MCP:
credential issuance, expiry and tenure policy, and the principal authenticator
that resolves a presented credential to a caller.

Public surfaces and key files:

- `backend/src/modules/machineAccess/public.ts`
- `backend/src/modules/machineAccess/services/apiPrincipalAuthenticator.ts`
- `backend/src/modules/machineAccess/services/personalCredentialService.ts`,
  `serviceAccountService.ts`, `credentialExpiryWarningService.ts`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/machineAccess/personal-credential-service.test.ts tests/unit/machineAccess/service-account-service.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/machine-access-repository.integration.test.ts tests/integration/personal-credential-lifecycle.integration.test.ts`

## Access Grants

Owns the credential a visitor-facing surface (embed widget, public link, MCP
Converse, Agent API) presents to reach an agent: origin constraints, role,
expiry, revocation, and evaluation of a presented grant against its
constraints.

Public surfaces and key files:

- `backend/src/modules/accessGrants/public.ts`
- `backend/src/modules/accessGrants/domain.ts`
- `backend/src/modules/accessGrants/originMatcher.ts`
- `backend/src/modules/accessGrants/services/accessGrantService.ts`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/access-grant-service.test.ts tests/unit/access-grant-evaluate-origin.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/access-grant-repository.integration.test.ts`

## Customer Email

Owns workspace customer email connections backed by authorized OAuth
credentials. It does not own Radioso transactional email; password reset and
email verification stay in `backend/src/modules/mail/` and auth services.

Public surfaces and contracts:

- `backend/src/modules/customerEmail/public.ts`
- `backend/src/modules/customerEmail/domain.ts`
- `backend/src/modules/customerEmail/services/customerEmailConnectionService.ts`
- `backend/src/db/repositories/customerEmailConnectionRepository.ts`
- `backend/src/app/http/routes/customerEmailConnectionRoutes.ts`
- `backend/src/app/http/openapi/paths/customerEmailPaths.ts`

Useful searches:

- `rg "CustomerEmail|customerEmail|email-connections" backend/src frontend`
- `rg "oauth-connections" backend/src/app/http frontend/lib/api-customer-email.ts`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/customerEmail/customer-email-connection-service.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/customerEmail/customer-email-connection-repository.test.ts`
- `cd backend && pnpm exec vitest run tests/contract/customer-email-connections.contract.test.ts`

Related docs:

- [Customer Email Connections](../customer-email-skills.md)

## Slack Channel

Owns Slack app installation, the inbound Slack Events API connector, Slack
conversation mapping, generated self-host manifests, and Slack outbound posts
used by channel escalation and Slack skills.

Should not own assistant turn behavior, retrieval behavior, or routine
selection. Slack enters the chat path as `sourceChannel: "slack"` and uses the
shared Slack Web API client for posts.

Public surfaces and key files:

- `backend/src/app/http/routes/slackConnectionRoutes.ts`
- `backend/src/app/http/openapi/paths/slackPaths.ts`
- `backend/src/modules/slack/public.ts`
- `backend/src/modules/slack/manifest/slackManifest.ts`
- `backend/src/modules/connectors/plugins/slack/` (`slackChannelMessageDisposition.ts` is the pure speak/skip rule for un-mentioned channel messages; `slackInboundEventJob.ts` defines the `slack.inbound_event` background job the worker dispatches through — the webhook only verifies, dedupes, and enqueues; `slackInboundJobComposition.ts` builds the worker-side `SlackMessageHandler`, re-exported through `plugins/index.ts` since composition outside `plugins/` may not import plugin internals directly)
- `frontend/lib/api-slack.ts`
- `frontend/components/dashboard/settings/slack-channel-card.tsx`

Useful searches:

- `rg "slack/manifest|slack/install|slack/binding" backend/src frontend`
- `rg "app_mention|message.im|message.channels|slack_conversation_links|respond_mode" backend/src backend/tests`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/slack tests/unit/app-composition/slack-inbound-job-composition.test.ts tests/contract/slack-admin.contract.test.ts tests/contract/slack-webhook.contract.test.ts tests/integration/slack`
- `cd frontend && pnpm exec vitest run tests/unit/api-slack.test.ts`
- `cd frontend && pnpm exec playwright test tests/e2e/slack-channel.spec.ts`

Related docs:

- [Slack Channel](../slack-channel.md)
- [Slack Skills](../slack-skills.md)
- `specs/092-slack-channel/`

## Email Channel

Owns sending and receiving domains, mailboxes and their relay tokens,
engagement modes and budgets, inbound event classification and thread
resolution, the mailbox event log, and raw-message access for a
customer-owned mailbox forwarded to a Radioso-operated relay address. A
mailbox's engagement mode gates whether an agent ever runs a turn on its
mail, and whether that turn's reply is held for an operator or sent on its
own. `operator_only`, `draft` and `auto` all run: `draft` is the default
for a new mailbox, and `auto` sends on its own only on a mailbox an operator
opted in, when the publication decision allows. The deployment's
`supportedModes` (`backend/src/app/composition/emailChannel/index.ts`) also
decides whether automatic sending is granted to the held-reply scope.

A `draft` mailbox's inbound stage 2 (`emailReviewRunner.ts`) runs one
coalesced turn per thread revision through `ConnectorChatPort.respond`
(`connectorChatPort.ts`, which calls `ChatService.review` in `review`
execution mode — see [Assistant Turn Spine](assistant-turn-spine.md#execution-modes)),
asks the pure `emailPublicationDecision.ts` what to do with the result, and
hands it to the channel-neutral held-reply module below. Every automatic
step is bounded: the mailbox generation budget (`generationBudget.ts`, a
fixed one-hour window reserved once per review revision), the thread send
budget, the coalescing window (`EMAIL_COALESCE_SECONDS`, 60s,
`emailInboundProcessor.ts`), the review's thread-context limit
(`EMAIL_REVIEW_HISTORY_MESSAGES`, 10 messages, `emailReviewRunner.ts`), and
`effectiveMode.ts`, which runs accepted mail under the lower-autonomy of
its accepted and current policy. Tests and the behaviour harness override
the coalescing window, the raw-MIME cap, event retention, the review retry
limit and the local spool directory through `EmailChannelOptions`
(`backend/src/app/composition/emailChannel/index.ts`), not env.

Should not own conversation or routine behavior, and does not reuse
`backend/src/modules/customerEmail/` — that module sends through a
workspace's own OAuth-connected mailbox as an agent skill, a different
product surface documented separately.

Public surfaces and key files:

- `backend/src/modules/mail/public.ts` — provider-neutral ports:
  `EmailDriver`, `InboundEmailReceiver`, `EmailDomainProvisioner`, and the
  Resend, Lettermint, and `local` adapters composition selects between
  (their code lives in `backend/src/modules/mail/adapters/`).
- `backend/src/app/composition/emailChannel/` — the channel's wiring, one
  file per concern: `index.ts` (`createEmailChannelComposition`, the
  `email.send` application module, the deployment's `supportedModes`),
  `adapters.ts` (provider selection), `inbound.ts` (the thread-protocol unit
  of work and the sweep), `outbound.ts` (the send path, the worker's
  `email.send` handler, delivery-failure resolution), `review.ts` (the
  review checks and ports over Postgres, and email's held-reply
  registration, `createEmailHeldReplyChannelRegistration`) and `operator.ts`
  (the settings, event log and inbox-facts services). The channel-neutral
  delivery-failure store is wired in `backend/src/app/composition/deliveryFailures.ts`.
- `backend/src/modules/emailChannel/public.ts` — `MailboxService`,
  `SendingDomainService`, `EventLogReader`, `ConversationEmailFactsReader`,
  `EmailChannelCopilotView`, and the `email_domains` / `email_mailboxes` /
  inbound / thread repositories.
- `backend/src/modules/emailChannel/mailboxes/` — `mailboxService.ts`
  (settings, defaults, and bounds), `generationBudget.ts`,
  `effectiveMode.ts`, `mailboxPolicyChangeUnitOfWork.ts`, routing, relay
  tokens, and receiving state.
- `backend/src/modules/emailChannel/outbound/` — the `email.send` outbox
  handler, send intents, authority checks, outbound headers, and
  reconciliation.
- `backend/src/modules/emailChannel/persistence/` — the channel's
  repositories, including `emailBacklogRepository.ts`, which counts overdue
  inbound events, thread reviews and queued sends across workspaces for the
  `email_backlog` gauge. The API samples it when `/metrics` is scraped, at
  most every 30 seconds (`backend/src/app/composition/emailChannel/backlogSampler.ts`).
- `backend/src/app/composition/conversationLockOrder.ts` — the conversation
  lock protocol every held-reply, ingest, ownership and mailbox-policy unit
  of work follows (conversation, ownership, channel policy, held reply,
  message, delivery), with the bounded deadlock-victim retry those units
  run under.
- `backend/src/modules/connectors/plugins/email/` — the pure decisions
  `emailInboundClassification.ts` (RFC 3834 and delivery-status headers),
  `emailEngagementDisposition.ts`, `emailThreadResolution.ts`, and
  `emailPublicationDecision.ts` (FR-020: what a review's typed result does
  next — publish, hold with a reason, check completeness, or no draft);
  the two review model checks, `emailReplyTriage.ts` (FR-017a, prompt
  `backend/prompts/email-reply-needed.md`) and `emailReplyCompleteness.ts`
  (prompt `backend/prompts/email-reply-completeness.md`, a per-ask verdict
  the pure `emailCompletenessDecision.ts` decides on), built on the
  shared `emailReviewChecks.ts`, which also owns the transcript the checks
  read (the customer's and the business's messages over the host's message
  store, system rows left out); and the orchestration around them:
  `emailWebhook.ts` (verify and persist), `emailInboundProcessor.ts`
  (stage 1), `emailReviewRunner.ts` (stage 2: claims a due thread revision
  under a lease, reserves a generation, runs the reply triage, the
  review, and the completeness check before an automatic send, decides
  publication, schedules retries and wakeups), `emailChannelWorker.ts`,
  and `emailPlugin.ts`.
- `backend/src/modules/handoff/heldReplies/` — `heldReplyService.ts` and
  `heldReplyState.ts`: the channel-neutral held reply, its release,
  discard, and supersede rules. The machine's events and refusals stay
  inside handoff; `handoff/public.ts` exports the service, its ports and
  views, `HELD_REPLY_STATES`, and the ownership readers the channel's
  composition binds (`ownershipVersionOf`, `readConversationOwnershipState`).
- `backend/src/modules/emailChannel/README.md`

Useful searches:

- `rg "EmailChannel|email-channel|EMAIL_CHANNEL" backend/src backend/tests`
- `rg "emailEngagementDisposition|emailInboundClassification|emailThreadResolution|emailPublicationDecision|emailReviewRunner" backend/src backend/tests`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/email-channel tests/unit/mail`
- `cd backend && pnpm exec vitest run tests/integration/email-channel-persistence.integration.test.ts tests/integration/email-channel-schema-migrations.integration.test.ts`
- `cd backend && pnpm exec vitest run tests/unit/email-channel/review-runner.test.ts tests/integration/email-review-revision.integration.test.ts tests/unit/eval-suite/email-outcome-table.test.ts`
- `cd backend && pnpm exec vitest run tests/unit/email-channel/protocol-corpus.test.ts tests/integration/email-channel-budgets.integration.test.ts tests/integration/email-channel-flood.integration.test.ts tests/integration/email-policy-acceptance.integration.test.ts`

Related docs:

- [Email Channel](../email-channel.md)
- [Human Takeover](../human-takeover.md#held-replies)
- [Customer Email Connections](../customer-email-skills.md)
- `specs/1403-email-channel/`

## Voice Channel

Owns voice sessions (a vendor's opaque session key mapped to one
conversation), the vendor-neutral turn port that runs one caller utterance as
a streaming chat turn and re-cuts the reply into sentence-sized speech, the
turn policy that covers the wait with the agent's authored bridge and fallback
lines read from the agent's `voice` settings block (which the agents module
owns, stores and serves), the turn's outcome (`continue`, or
`callback_requested` after a hand-off whose routine collected something),
the session start that opens a vendor session for a page on the workspace's
own vendor key and mints its session key, and the vendor adapters that bind
those ports to a wire or a vendor API.
Voice enters the chat path as `sourceChannel: "voice"` with a `voice` channel
context and the `latest_input_wins` supersession mode, which the chat turn
registry and lifecycle implement (`chat/contracts/interruption.ts`), hands
chat a `deliveredReply` reader (`DeliveredReplyReader`, same file) through which
chat keeps the heard part of a reply cut off mid-stream, asks for the turn's
response language as a `language` stream event (`reportResponseLanguage`, the
planner's `responseLanguageTag`) so a turn can switch an ElevenLabs call's
language before it speaks, and reads the `handoff` report (`ChatTurnHandoff`)
chat puts on a hand-off turn's `done` event; the chat turn is otherwise
unchanged. A teammate's Inbox reply on a call
is stored as pending speech and spoken once, on the caller's next turn, through
chat's `OperatorReplySpeechClaims` port (`chat/contracts/operatorReplySpeech.ts`);
`voiceChannel/services/operatorReplySpeaker.ts` claims, speaks and settles a
turn's replies.

Should not own planning, retrieval, routines, or any vendor's field names
outside `adapters/`. The domain names no vendor.

Public surfaces and key files:

- `backend/src/modules/voiceChannel/public.ts`
- `backend/src/modules/voiceChannel/domain.ts` — `VoiceTurnPort`, `VoiceTurnInput`, `VoiceTurnEvent`, `VoiceTurnOutcome`; `VoiceSessionStartPort`, `VoiceSessionStarter`, `VoiceVendorCredentialReader`
- `backend/src/modules/voiceChannel/services/voiceSessionStartService.ts` and `adapters/elevenlabs/sessionStarter.ts` — the session start and the ElevenLabs signed-URL client; `backend/src/app/http/routes/publicVoiceSessionRoute.ts` mounts it at `POST /api/v1/public/chat/:token/voice/sessions` behind `middleware/publicVoiceSessionRateLimiter.ts`, and `frontend/app/api/public/chat/[token]/voice/sessions/route.ts` relays it cross-origin; started sessions wait for their first turn in `voice_sessions` (migration `227_voice_session_starts.sql`)
- `backend/src/shared/domain/voiceVendor.ts` — `VOICE_VENDORS`, shared by the `voice.runtime` binding, the workspace credential store (`settingsCredentialsRoutes.ts`, migration `226_workspace_provider_credentials_voice_vendors.sql`) and the starters
- `backend/src/modules/voiceChannel/services/voiceTurnService.ts` and the pure `speechSegmenter.ts`, `speechText.ts`, `voiceTurnPolicy.ts` (bridge and turn limit, `VOICE_BEHAVIOR`), `voiceTurnOutcome.ts` (outcome from chat's `done` event) and `voiceLines.ts` (the turn's language and its lines); `voiceSessionMemory.ts` (in-process per-session memory: newest request, last bridge, replayable exchange); `languageSwitchFollowUp.ts` (a turn's switch of the call's language and the runtime's follow-up after it), `switchedTurns.ts` (the switched turn, held with its running reply) and `voiceTurnRecord.ts` (the turn record, speech helpers and the switch's pairing)
- `backend/src/modules/voiceChannel/services/voiceCallMeter.ts` and `persistence/voiceCallMeterRepository.ts` — each caller turn charges its call's time (`voice_call_meters`, migration `289_voice_call_meters.sql`) through `UsageLimitPolicy.recordVoiceTime` before chat runs; `app/http/middleware/agentChannelRateLimiter.ts` (`agentChannelVoiceRateLimiters`) is the voice door's per-workspace turn budget
- `backend/src/modules/agents/voiceSettings.ts` — the agent's `voice` block on `GET`/`PUT /api/v1/agents/:agentId`, read by the voice services as types from `agents/public.ts`
- `frontend/components/dashboard/settings/voice-channel-card.tsx` (with `locale-lines-editor.tsx` and `frontend/lib/voice-settings-form.ts`) — the Voice card on the agent's Channels → API page, which saves the `voice` and `mechanicsReplies` blocks together, carrying `runtime` over as stored; its runtime section `voice-runtime-connection.tsx` (over `frontend/lib/api-agent-voice-connection.ts`) holds the **Voice channel** switch (saved at once through `PUT /api/v1/agents/:agentId/voice/channel`, which connects the ElevenLabs agent first when none is bound, and asks for the workspace's ElevenLabs key in place when the connect needs one), Reconnect and Disconnect of the ElevenLabs agent Radioso maintains (`/api/v1/agents/:agentId/voice/connection`), and hands the binding and `enabled` each answer carries to the form; the ElevenLabs key is the **Voice runtime keys** card in `providers-panel.tsx`
- `frontend/lib/use-voice-session.ts` (a surface hands it its own `VoiceSessionCalls`: `publicVoiceSessionCalls` from `api-public-voice.ts` for the embed, Test Chat's start for Test Chat) with the pure `voice-session.ts` (call states, transcript lines), `voice-call.ts` (the vendor client, then the start, then the vendor's session and its microphone prompt, with `VOICE_CALL_BEHAVIOR.connectTimeoutMs`), `api-public-voice.ts` (the session start through the relay) and `voice-runtime.ts` (the vendor port; `voice-runtime-elevenlabs.ts` loads `@elevenlabs/client` when a call starts, or when Talk is offered on iOS) — the website embed's Talk button, shown when the embed config's `voice.available` (`VoiceSessionAvailabilityPort`) is true; `frontend/components/chat/voice-call-controls.tsx` draws it, and `frontend/app/voice-worklets/[name]/route.ts` serves the client's audio worklets from the app host. The operator's switch is `surfaceSettings.websiteEmbed.voiceCallsOffered`, edited by `frontend/components/dashboard/settings/website-voice-calls-setting.tsx`, which does the voice setup that is missing (the voice channel, the ElevenLabs agent, the key) when it turns on (readiness from `voiceCallReadiness` on `GET /api/v1/agents/:agentId`, hint text and its re-reads from `frontend/lib/voice-call-readiness.ts`, which the Voice card also uses to name the `publication` gap). A public chat session for an agent nobody published is refused with `agent_not_published`; `frontend/lib/public-chat-unavailable.ts` maps that code and `not_found` to what the public chat page and the embed frame say
- `backend/src/modules/voiceChannel/services/voiceRuntimeConnectionService.ts`, `adapters/elevenlabs/runtimeProvisioner.ts`, `persistence/voiceRuntimeConnectionRepository.ts` and `persistence/voiceRuntimeConnectionLock.ts` (one change per agent at a time, a Postgres session advisory lock) — the ElevenLabs agent Radioso creates and maintains for an agent (`VoiceRuntimeProvisioner`; `agent_voice_runtime_connections`, migration `249_agent_voice_runtime_connections.sql`), mounted at `GET|POST|DELETE /api/v1/agents/:agentId/voice/connection` and `PUT /api/v1/agents/:agentId/voice/channel` (`switchChannel`: on connects first when no runtime is bound, off keeps the runtime) by `backend/src/app/http/routes/agentVoiceConnectionRoutes.ts`; composition (`createVoiceRuntimeConnectionComposition`, `keepVoiceRuntimesInStepWithAgents`) issues its `Voice calls` REST credential through the access grants, writes `voice.runtime` through `AgentService`, and follows the agent service's default-locale and before-delete hooks; `voiceRuntimeCompletionsAddress.ts` builds the vendor's completions address under `APP_BASE_URL`'s `/backend` proxy path, null when it is unset or not reachable from the public internet
- `backend/src/shared/domain/voicePlatformPolicy.ts` and `voicePlatformOffer` in `backend/src/app/composition/voiceChannel.ts` — calls on Radioso's own voice vendor account: the `VoicePlatformPolicy` an application module registers (`registerVoicePlatformPolicy`; `NoopVoicePlatformPolicy` otherwise) says who may connect and start one, and `voicePlatformOffer` tells every module, through the registration context's `voicePlatform`, whether any runtime wired here runs one (none does). The call's own account is `voice_sessions.vendor_credential` (migration `290_voice_vendor_accounts.sql`), which the call meter takes at its first advance.
- `backend/src/modules/voiceChannel/persistence/voiceSessionRepository.ts` (`voice_sessions`, migration `214_voice_sessions.sql`; the recording's region and vendor conversation id, migration `230_voice_session_recordings.sql`)
- `backend/src/modules/voiceChannel/services/voiceRecordingService.ts`, `voiceRecordingErasureService.ts`, `voiceRecordingErasureJob.ts` and `adapters/elevenlabs/recordingSource.ts` — a call's recording, kept by the vendor: the embed's report (`POST /api/v1/public/chat/:token/voice/sessions/:sessionKey/vendor-conversation`, relayed by `frontend/app/api/public/chat/[token]/voice/sessions/[sessionKey]/vendor-conversation/route.ts`), `recording.available` on the history detail (`historyRoutes.ts`), playback at `GET /api/v1/conversations/:conversationId/recording` (`conversationRecordingRoutes.ts`), and deletion with the conversation, visitor, workspace or organization through `VendorHeldConversationDataEraser` in `shared/domain/conversationDataErasure.ts`: the deletion's transaction hands each recording and the sealed vendor key to the erasure backlog (`persistence/voiceRecordingErasureRepository.ts`, migration `245_voice_recording_erasures.sql`), and the `voice.recording_erasure` background job deletes them at the vendor, retrying each recording for about a day, with a `voice-recording-erasure-recovery` periodic task for erasures no job is working on (`persistence/voiceSessionEraser.ts` is the `voice-channel` eraser); what is left at the vendor is listed for the organization's owners and admins at `GET /api/v1/account/voice-recordings/left-at-vendor` (`accountVoiceRecordingRoutes.ts`); the Inbox's Listen is `frontend/components/dashboard/inbox/conversation-recording.tsx`
- `backend/src/modules/voiceChannel/adapters/openaiCompletions/` — dialects as data, request schema, SSE presenter (the `language_detection` tool call of a switching turn), route (the switch's follow-up), `languageSwitches.ts` (the vendor's switch calls and results in the replayed history)
- `backend/src/app/composition/voiceChannel.ts` and `backend/src/app/http/routes/agentVoiceRoute.ts` (mounted beside the REST agent channel); the port the adapters call is `services/voiceSessionTurnRouter.ts`, which runs a session started from Test Chat on its private test (`services/testChatVoiceTurns.ts` over `TestExecutionService.streamSpokenMessage`, wired by `createTestChatVoiceTurns`) and every other session as a conversation
- Test Chat's Talk: `backend/src/app/http/routes/testChatVoiceSessionRoute.ts` (`POST /api/v1/agents/:agentId/test-executions/:executionId/voice-sessions`, the session's binding in `voice_sessions.test_execution_id`, migration `255_voice_sessions_test_chat.sql`; its key `radioso-test-chat_` before a UUID, `testChatSessionDomain.ts`), and `frontend/components/dashboard/test-chat-composer.tsx` over `frontend/lib/api-test-chat-voice.ts`, which hands `useVoiceSession` Test Chat's own start
- `backend/src/modules/voiceChannel/README.md`

Useful searches:

- `rg "voiceTurns|VoiceTurn|voice_sessions|VOICE_SOURCE_CHANNEL" backend/src backend/tests`
- `rg "voiceSessionStarts|VoiceSessionStart|VOICE_VENDORS" backend/src backend/tests`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/voice-channel-*.test.ts tests/contract/test-chat-voice-session.contract.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/test-chat-voice.integration.test.ts --no-file-parallelism`
- `cd backend && pnpm exec vitest run tests/contract/agent-voice-settings.contract.test.ts tests/contract/public-voice-session.contract.test.ts tests/contract/voice-recording.contract.test.ts tests/contract/account-voice-recordings-left-at-vendor.contract.test.ts tests/contract/voice-operator-reply.contract.test.ts tests/contract/voice-cut-reply.contract.test.ts tests/contract/voice-turn-language.contract.test.ts`
- `cd frontend && pnpm exec playwright test tests/e2e/voice-settings.spec.ts tests/e2e/provider-settings.spec.ts tests/e2e/embed-voice-talk.spec.ts tests/e2e/test-chat-voice-talk.spec.ts tests/e2e/inbox-call-recording.spec.ts tests/e2e/inbox-voice-operator-reply.spec.ts tests/e2e/inbox-interrupted-reply.spec.ts`
- `cd frontend && pnpm exec vitest run tests/unit/voice-session.test.ts tests/unit/voice-call.test.ts tests/unit/api-public-voice.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/voice-session-repository.integration.test.ts tests/integration/voice-recording-erasure.integration.test.ts --no-file-parallelism`

Related docs:

- [Voice Channel](../voice-channel.md)
- `specs/voice-channel/`

## Agent Skill Definitions (shared spine)

External MCP skills (`externalSkills`), customer email skills (`customerEmail`),
webhook skills (`webhookSkills`), Slack skills (`slackSkills`), and API request skills (`apiRequestSkills`, capability `api_request`) share one persistence spine: `agent_skills`
holds the common columns, a single `@mention` namespace per agent enforced
**across kinds**, generic `target_type` / `target_id` references, and a JSON
`config` object. A target in use cannot be deleted: one SQL function,
`agent_skill_target_uses` (migration `276_skill_target_delete_checks_published_release.sql`),
lists the agents and skills that use an API connection, MCP connection, webhook
destination, customer email connection, or Slack installation, from the live
rows (the draft) and from each agent's published release snapshot. The per-kind
`BEFORE DELETE` triggers call it through `block_agent_skill_target_delete`, and
each target's service reads it through `SkillTargetUseReader`
(`backend/src/shared/domain/skillTargetUses.ts`, implemented by
`agentSkills/targetUses.ts`, wired in `app/server/builders/integrations.ts`) to
answer a `409` that names each agent and skill, and maps the trigger's refusal
with `isForeignKeyViolationOn` (`shared/infra/kysely/sqlHelpers.ts`). The MCP
connection's `usedByAgents` reads the same uses. A webhook destination is also
held by routine completion exports: `routine_export_destination_uses` (migration
`280_webhook_destination_delete_checks_published_routine_exports.sql`) lists the
enabled routines that export to it in each agent's draft and published release,
the destination's delete trigger refuses on it, and the webhook service reads it
through `RoutineExportUse` (`shared/domain/skillTargetUses.ts`, implemented by
`RoutineDefinitionRepository.listRoutineExportUses`). Each module's
repository port and record shape own kind-specific config validation, so future
config-backed skill kinds should not add a table or migration unless they need
genuinely relational state outside the shared skill definition.

OAuth connection/token lifecycle is provider-neutral in `integrationOauth` and is
consumed by both MCP and customer email.

Public surfaces and key files:

- `backend/src/modules/agentSkills/public.ts` (spine vocabulary + shared type, `AgentSkillTargetUses`)
- `backend/src/modules/agentSkills/turnPolicy.ts` (`AgentSkillTurnPolicy`: which skills a chat turn offers, the skill definition each runs as, and when a run is suppressed or needs a durable conversation) and `skillExecution.ts` (`agentSkillExecution`, the one parser for a skill's `config.execution` and its kind's default; `agentSkillRunDefinition`, the skill definition both a turn and a context-variable resolver run an agent skill as; `agentSkillCapabilityDenied`, the one fail-closed check of a kind's required capabilities that both ask; `contextResolverSkillRun`, which refuses a resolver skill whose kind's runtime does not declare `resolvesContextVariables` (`kind_not_resolvable`) or whose required capabilities the workspace denies (`capability_denied`))
- Each kind's runtime (executor adapter, required capabilities, durable-conversation need, whether it resolves context variables; type `AgentSkillKindRuntime` in `backend/src/shared/domain/agentSkillKindRuntime.ts`) is declared once beside its routine skill resolver, which reads it (`externalSkillRuntime`, `webhookSkillRuntime`, `notifySkillRuntime`, …), and assembled in `backend/src/app/composition/agentSkillKindRuntimes.ts`; chat's `services/repositoryAgentSkillTurnSkillProvider.ts` runs the turn side
- `backend/src/shared/domain/skillTargetUses.ts` (target-in-use port and the shared `409` message)
- `backend/src/modules/integrationOauth/public.ts` (OAuth lifecycle)
- `backend/src/modules/externalSkills/public.ts` (MCP skill executor and routine resolver)
- `backend/src/modules/webhookSkills/public.ts` (webhook skill executor and routine resolver)
- `backend/src/db/repositories/externalSkillDefinitionRepository.ts`, `emailSkillDefinitionRepository.ts`, `webhookSkillDefinitionRepository.ts`, and `backend/src/modules/slackSkills/repository.ts`
- `backend/src/db/migrations/099_agent_skills_spine.sql`, `100_email_skills_into_spine.sql`, `101_agent_skills_generic_targets.sql`

Focused checks (real Postgres via `INTEGRATION_DATABASE_URL`):

- `cd backend && pnpm exec vitest run tests/integration/externalSkills/repositories.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/customerEmail/email-skill-definition-repository.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/skill-target-published-release-guard.integration.test.ts` (every target kind, draft and published release)

## Integration Connections

Owns the generic record of an OAuth-backed integration connection's lifecycle
status (authorized, disabled, needs reauth, error) and health, independent of
which provider or skill kind uses it.

Public surfaces and key files:

- `backend/src/modules/integrationConnections/domain.ts`
- `backend/src/modules/integrationConnections/public.ts`
- `backend/src/modules/integrationConnections/repository.ts`
- `backend/src/modules/integrationConnections/stateMachine.ts`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/integrationConnections/integration-connection-state-machine.test.ts tests/unit/integrationConnections/integration-connection-provider-scope.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/integrationConnections/integration-connection-repository.test.ts`

## Webhooks

Owns outbound webhook destinations: signed delivery, destination CRUD, and the
adapter a routine's webhook action resolves a destination through.

Public surfaces and key files:

- `backend/src/modules/webhooks/public.ts`
- `backend/src/modules/webhooks/service.ts`
- `backend/src/modules/webhooks/delivery.ts`
- `backend/src/modules/webhooks/resolver.ts`, `adapters.ts`
- `backend/src/app/http/routes/settingsWebhookDestinationRoutes.ts`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/webhook-destinations-service.test.ts tests/unit/webhook-delivery.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/webhook-destination-repository.integration.test.ts`

## API Request Skills

Owns API connections (workspace-owned base URL and encrypted credential) and the
`api_request` skill: parameter placement, typed input resolution with the
verified-only gate, the executor, outcome mapping, and the connection test
request. Routines run these skills; the typed output contract is shared. The
routine resolver and the executor read the skill row from the conversation's
release (`app/composition/conversationSkills.ts`); the connection is read live.

Public surfaces and key files:

- `backend/src/modules/apiRequestSkills/public.ts`
- `backend/src/modules/apiRequestSkills/connections/apiConnectionService.ts`
- `backend/src/modules/apiRequestSkills/executor/apiRequestSkillExecutor.ts`
- `backend/src/modules/apiRequestSkills/routineSkillResolver.ts`
- `backend/src/db/repositories/apiConnectionRepository.ts`
- `backend/src/app/http/routes/settingsApiConnectionRoutes.ts`
- `backend/src/shared/domain/skillDataContract/` (typed contract, pure)
- `backend/src/shared/infra/http/publicHttpRequest.ts` (egress transport)
- `backend/src/db/migrations/269_api_connections.sql`
- Module brief: `backend/src/modules/apiRequestSkills/README.md`; docs: `docs/api-request-skills.md`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/apiRequestSkills tests/unit/skillDataContract tests/unit/public-http-request.test.ts tests/unit/release-pinned-skill-runtime.test.ts tests/contract/settings-api-connections.contract.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/api-connection-repository.integration.test.ts tests/integration/agent-revision-skill-draft.integration.test.ts`

## Notify

Owns the built-in operator-notification routine action: a skill-shaped adapter
and routine-skill resolver that let a routine step notify operators without a
webhook or email skill definition.

Public surfaces and key files:

- `backend/src/modules/notify/public.ts`
- `backend/src/modules/notify/notifyExecutor.ts`
- `backend/src/modules/notify/routineSkillResolver.ts`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/notify-executor.test.ts tests/unit/notify/notify-routine-skill-resolver.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/notify/notify-skill-routine-dispatch.test.ts`

## Customer Reply Delivery

Owns routing a composed reply to the customer-facing channel (email, Slack, web
chat) a conversation arrived on, and recording delivery failures for retry and
operator visibility.

Public surfaces and key files:

- `backend/src/modules/customerReplyDelivery/public.ts`
- `backend/src/modules/customerReplyDelivery/customerReplyDelivery.ts`
- `backend/src/modules/customerReplyDelivery/deliveryFailures.ts`,
  `deliveryFailureDecisions.ts`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/customer-reply-delivery.test.ts`

## Shared Agent Runtime

Owns the reusable in-repo substrate for tool-calling LLM agents: the typed tool
contract, model gateway port, run loop, budget enforcement, cancellation, and
trace events.

Should not own product behavior. Retrieval, documents, chat, assistants,
persona, and response policy belong in the domain module that supplies the
tools and consumes the trace.

Public surfaces and contracts:

- `backend/src/shared/agent-runtime/README.md`
- `backend/src/shared/agent-runtime/index.ts`
- `backend/src/shared/agent-runtime/types.ts`
- `backend/src/shared/agent-runtime/defaultAgentRuntime.ts`
- `backend/src/shared/agent-runtime/textRoutedGateway.ts`

Useful searches:

- `rg "AgentRuntime|AgentTool|AgentTraceEvent" backend/src backend/tests`
- `rg "ModelToolCallingGateway|TextRoutedToolCallingGateway" backend/src backend/tests`
- `rg "createToolCallingGateway|agent-runtime" backend/src`

Focused checks:

- `cd backend && pnpm test -- tests/unit/agent-runtime.test.ts tests/unit/text-routed-tool-calling-gateway.test.ts`
- `cd backend && pnpm run lint:boundaries`

Related docs and specs:

- `specs/065-agent-runtime-and-agentic-retrieval/`

## Operator Copilot (Ray)

Owns Ray's dashboard conversations, proposals, model-safe tool catalog, tool
permission declarations, bounded tool projections, and dashboard handoff links.
The module defines narrow consumer ports for the workspace capabilities Ray can
use. Application composition supplies their implementations.

Operator Copilot owns the triage digest that composes its family readers into
one ranked answer to "what needs my attention". The composition is the module's
own: each source reads under its own permission and reports whether it was read,
so an unauthorized or failed section stays distinguishable from an empty one.
The ranking rules live in `triageDigest.ts` as pure functions over already-read
items. Contributing modules own the reads themselves.

Operator Copilot owns its eval verification loop: capturing a turn as a case
runs through a copilot-owned capture service that audits the write, and suite
runs go through a probe service that bounds the selection and spends the
operator's expensive-operation budget. Eval owns the get-or-create and batch-run
paths themselves.

Operator Copilot owns agent-turn probe orchestration: operator provenance,
abuse controls, agent and draft-routine validation, input contract, all-of
permission gate, safe result projection, byte budget, and the link back to the
synthetic conversation. Chat exposes only a generic safe-test execution mode
and an internal persisted-turn receipt; it does not know about Ray or operator
identity.
Ray tools stay within the dashboard session surface; the standalone MCP server
does not expose this catalog.

Ray receives no authority of its own. The catalog uses the operator's current
workspace permissions to decide what it may show, then checks those permissions
again before an entity lookup, dynamic label, source read, proposal draft, tool
invocation, or proposal application can produce protected data or a mutation.
The triage digest checks each contributing source separately, so an unavailable
source is marked `unauthorized` rather than being presented as empty.

The assembled catalog carries a capability declaration for every descriptor.
It names the public operation or owning-module application primitive behind the
tool; a Ray-only composition also records why its bounded orchestration belongs
to Ray. Catalog construction verifies those identities against the generated
public contract and the owning-port registry. Proposal-specific optimistic
guards remain Ray safety measures, while routine and other domain services keep
their lifecycle and mutation authority. Reusing an internal service does not
establish parity for the standalone MCP surface.

Application modules contribute their own tools through
`registerCopilotTools`. A contribution carries its descriptors plus the operation
and application-primitive identities their capability declarations cite, because
the generated public contract and the owning-port registry describe only
first-party surfaces. Contributed descriptors merge into the catalog before
governance and enrichment, so duplicate names, permission parity, dashboard
handoffs, and per-turn permission filtering apply to them unchanged, and the
permissions a turn resolves are derived from the assembled catalog rather than a
list a contributing module cannot edit. Tool contributions supply reads, probes,
and acts.

A module contributes a proposal through `registerCopilotProposalAdapter`
(`operatorCopilot/proposalContribution.ts`): a target type the module owns, the
adapter that drafts, previews, and applies it, the read and manage permissions it
asks for, and the identity of the propose tool Ray offers for it.
`app/composition/copilotContributions.ts` resolves the contributions and
assembles the proposal target-type set, the first-party list plus each contributed
type, and boot fails when a contribution names a first-party type or one another
module already contributed. Every reader of a stored or streamed proposal narrows
against that set: the copilot repository's row mapping, the service's live card
and its permission checks, `proposal_detail`, and the availability route's
applyable targets. A stored type outside the set (a module removed or renamed, a
rollback, a rollout in progress) leaves its card out of the conversation with a
warning, while reading or claiming it by id refuses it. The
`copilot_proposals.target_type` column checks only the identifier syntax. Ray builds the propose tool itself
(`tools/contributedProposals.ts`): it drafts through the adapter, stores the
card's label, sentence, and `presentation` (the link label and a
workspace-relative dashboard path) beside the adapter's `change` on the payload,
and audits the draft. Apply runs through the same claim, reauthorization, and
interrupted-apply rule as a first-party proposal, and a contributed adapter must
say whether an interrupted apply may run again. The published OpenAPI enum lists
the first-party types only, because the contract describes this repository's
surfaces. Contributed propose tools stay off Operator MCP.

What Ray should know on every turn, without choosing to look it up, arrives through
context contributors (`context/contributor.ts`). The runtime asks each one once per
turn and renders the blocks that answer into the system prompt, ahead of the
safety boundaries; a contributor that fails costs the turn its block, not the turn.
The workspace-setup contributor reads the same `CopilotWorkspaceSetupStatePort`
that `workspace_setup_state` reads, through `WorkspaceSummaryService.getSetupSignals`:
existence checks rather than the counts `GET /workspace/summary` reports, because
it runs on every turn. It derives the next open setup outcomes through
`onboarding/setupOutcomes.ts`, each with the dashboard path that completes it
(`dashboardLinks.ts`). The empty panel's greeting and suggestions come from that
same derivation through `services/emptyStateService.ts`: the module decides which
outcomes may be offered and where each one is completed, and the model writes only the words, in the
operator's language, from `backend/prompts/copilot/empty-state.md`.

Ray's operational envelope has three parts, all keyed off the turn/tool boundary.
Every operator-initiated `copilot.*` audit event carries the operator principal
and the calling surface; the retention sweep, which no operator starts, says
`principalType: "system"` instead of naming one. The service stamps its own events through an actor-bound audit method
rather than at each call site, and carries the surface onto the tool-invocation
context for the events a tool records itself — a drafted proposal is audited by
the tool that drafted it, so the surface has to reach that far or Ray's signature
act is the one act nobody can attribute. Surface is a required input with no
default, on the turn and on the tool context alike, so a second transport
declares its own. Metering follows cost rather than call shape, and cost is declared rather than
inferred: every descriptor states a `verificationCost` — required, and separate
from `shape`, because shape answers what a tool changes rather than what it
spends, and inferring one from the other exempted `run_eval_suite` (an `act`,
since it moves a case's stored verdict) from the very budget it most needed. A
turn's budget is counted in replayed turns and charged per call from the
declared cost, so a suite run costs one per case asked for. It is enforced where
descriptors become tools, so a tool added later is metered without new wiring,
while
the provider spend itself is reserved by the service that incurs it. An eval run
reserves one answer, charged by a wrapper both of `EvalRunService`'s public entry
points share: `execute` serves the plain runs route, `replay_eval_case`, and each
case of `run_eval_suite`, while `executeWorkbenchReplay` serves the override and
routine-start routes that call it directly. The work itself lives in private
methods that never reserve, so one public method delegating to another charges
once rather than twice. Both refusals are worded for the model that reads them out
of a transcript, because an unexplained tool failure is one it retries. Retention sweeps copilot conversations past their
window in the worker process; messages, proposals, and replay evidence cascade
from the conversation row.

Ray's behaviour is covered by its own eval suite, separate from the per-descriptor
unit tests: one committed dataset scored at two fidelities. The deterministic
fidelity replays each case's authored tool plan against the real catalog with a
scripted model and gates every PR — it catches a renamed tool, a tightened input
schema, and a descriptor requiring a permission the turn route never resolves.
The live fidelity runs the same cases against a real model nightly and adds the
assertions only a model can satisfy. Cases naming a `copilotNeverList` boundary
are hard-gated: they fail the run outright rather than being compared to the
baseline, because a violation recorded once would read as unchanged thereafter.
`AppDependencies` publishes the catalog, prompt, capability runner, and route-key
resolver so the live suite drives the same turn assembly the dashboard uses.
Cases declare the workspace records they read, and a live run skips the ones its
target cannot supply rather than scoring them; recording a baseline is refused
while any case is skipped, so an environment gap never enters it.

Public and tool surfaces:

- `backend/src/modules/operatorCopilot/public.ts`
- `backend/src/modules/operatorCopilot/contracts.ts`, `catalog.ts`, `service.ts`, and `routes.ts`
- `backend/src/modules/operatorCopilot/turnRunner.ts` (one turn end to end: the lock, the turn's mode and the onboarding turn cap, the answer reservation, a card answer settled before the model runs with the card its owner asks next shown on the reply, and what the turn persists) and `turnPrompt.ts` (the system prompt with the mode's section from `backend/prompts/copilot/`)
- `backend/src/modules/operatorCopilot/contracts/onboardingAuthoring.ts` (the mode, onboarding-context, onboarding-tool and job-description ports composition implements over the onboarding brief), `context/onboarding.ts` (the `onboarding` context block), `tools/onboarding.ts` (`add_brief_source`, `record_brief_answer`, `show_onboarding_card`, `propose_job_description`, and the reused reads widened to the onboarding mode) and `onboardingBundleProposalAdapter.ts` (the `onboarding_bundle` proposal: its token read through the brief, the items an apply may untick, and signing)
- `backend/src/modules/operatorCopilot/messageCards.ts` and `threadStore.ts` (contributed card types, the one card presenter the `card` event and the conversation read share, card answers, and the thread head), over `copilot_message_cards` in `backend/src/db/repositories/copilotThreadRepository.ts`
- `backend/src/modules/operatorCopilot/proactiveMessages.ts` (`copilot.proactive_message`: a Ray line from typed facts, posted with its card or proposal once no turn runs on the thread; prompt `backend/prompts/copilot/proactive-message.md`)
- `backend/src/modules/operatorCopilot/tools/index.ts` (catalog contributions)
- `backend/src/modules/operatorCopilot/tools/agentTurnProbe.ts` (`test_agent_turn` contract and projection)
- `backend/src/modules/operatorCopilot/tools/testChat.ts`, `contracts/testChat.ts`, and `services/testChatService.ts` (`test_chat_sessions`, `test_chat_transcript`, `test_chat_turn_trace`, `send_test_chat_message`), which add spend, bounds, and surface policy over test-execution's own turn reads, list summaries, and default-revision start in `backend/src/modules/test-execution/`; the turn trace reuses `turn_trace`'s envelope schema and bound from `tools/chatPayloadBounds.ts`
- `backend/src/modules/operatorCopilot/tools/routines.ts` (`routine_definition`, `validate_routine`, `propose_routine`, `propose_routine_edit`, `propose_routine_exposure`)
- `backend/src/modules/operatorCopilot/proposalAdapters.ts` (proposal adapters: directive, agent setting, and the routine edit apply rules; the context-variable adapter lives in `contextVariableProposalAdapter.ts`)
- `backend/src/app/composition/copilotToolCatalog.ts` (default wiring and contributed-tool assembly)
- `backend/src/modules/operatorCopilot/contribution.ts` (what a contributing module declares)
- `backend/src/modules/operatorCopilot/proposalContribution.ts`, `tools/contributedProposals.ts`, and `proposalCard.ts` (a contributed proposal target type, the propose tool Ray builds for it, and both card producers); `backend/src/app/composition/copilotContributions.ts` assembles the target-type set
- `ee/packages/backend-module/src/usageLimits/copilotTools.ts` (`workspace_usage_limits`, the Enterprise contribution)
- `backend/src/modules/operatorCopilot/contracts/agentTurnProbe.ts` and `services/agentTurnProbeService.ts` (probe orchestration boundary)
- `backend/src/modules/operatorCopilot/tools/eval.ts` (`eval_results`, `create_eval_case_from_turn`, `run_eval_suite`, `replay_eval_case`)
- `backend/src/modules/operatorCopilot/tools/escalationSources.ts` (per-source permissions, the authorized read both operator queues compose, and the wait clock)
- `backend/src/modules/operatorCopilot/tools/triage.ts` and `triageDigest.ts` (`workspace_triage`: the six source reads and the ranking they feed)
- `backend/src/modules/operatorCopilot/tools/needsAttention.ts` (`needs_attention`: the working list and the action handles its rows carry)
- `backend/src/modules/operatorCopilot/tools/productDocs.ts` (`product_docs`, `product_doc_page`), over `backend/src/modules/productDocs/` and the corpus in `packages/product-docs`; the pair of `product-docs-explanation` / `workspace-knowledge-not-product-docs` eval cases pins the boundary against `document_search` in both directions
- `backend/src/modules/operatorCopilot/tools/quality.ts` (`quality_signals`, `set_triage_state`; the resolution vocabulary arrives on the port from `backend/src/modules/quality/domain/resolution.ts`)
- `backend/src/modules/operatorCopilot/tools/replyDraft.ts`, `contracts/replyDraft.ts`, and `services/replyDraftProbeService.ts` (`draft_reply`), over `backend/src/modules/chat/services/replyDraftRunner.ts` (the ephemeral run) and `neverList.ts` (the send, ownership, and decision boundaries it stops at)
- `backend/src/modules/operatorCopilot/contracts/evalCases.ts`, `services/evalCaseCaptureService.ts`, `services/evalSuiteProbeService.ts`, and `services/evalCaseReplayService.ts` (eval verification boundary)
- `backend/src/modules/operatorCopilot/tools/documentProposals.ts`, `contracts/documentAuthoring.ts`, and `documentProposalAdapter.ts` (`propose_document`, `propose_document_retrieval`, `propose_document_removal`)
- `backend/src/modules/operatorCopilot/tools/ingestionSettingsProposals.ts`, `contracts/ingestionSettingsAuthoring.ts`, and `ingestionSettingsProposalAdapter.ts` (`propose_ingestion_settings`)
- `backend/src/modules/operatorCopilot/tools/workspaceSettingProposals.ts`, `contracts/workspaceSettingAuthoring.ts`, and `workspaceSettingProposalAdapter.ts` (`propose_workspace_setting`), applying through `backend/src/modules/settings/services/platformSettingsService.ts` via the token-dropping port in `backend/src/app/composition/copilotToolCatalog.ts`; the reach signal it puts on the card is read back in `backend/src/db/repositories/copilotRepository.ts`
- `backend/src/modules/operatorCopilot/tools/websiteCrawlProposals.ts`, `contracts/websiteCrawlAuthoring.ts`, and `websiteCrawlProposalAdapter.ts` (`start_crawl`)
- `backend/src/modules/operatorCopilot/tools/agentProposals.ts`, `contracts/agentAuthoring.ts`, `agentProposalAdapter.ts`, and `services/websiteAnalysisProbeService.ts` (`analyze_website`, `propose_agent`; the wizard service they reach is composed in `backend/src/app/server/dependencies.ts` and shared with `backend/src/modules/agentWizard/`)
- `backend/src/modules/operatorCopilot/context/contributor.ts` and `context/workspaceSetup.ts`, `turnPrompt.ts` (system prompt and turn input assembly), `services/emptyStateService.ts`, `backend/prompts/copilot/empty-state.md`, and `backend/src/app/composition/copilotContext.ts` (the setup-aware empty state and the per-turn setup context; `GET /api/v1/copilot/empty-state`)
- `frontend/components/dashboard/copilot-empty-state.tsx` and `frontend/lib/copilot-empty-state.ts` (what the empty panel shows from the server's state and the screen)
- `backend/src/modules/operatorCopilot/proposalEvidence.ts` and `services/proposalEvidenceService.ts` (replay evidence carried on a proposal)
- `backend/src/db/repositories/copilotReplayEvidenceRepository.ts` (evidence rows a proposal cites)
- `frontend/components/dashboard/copilot-proposal-card.tsx` (evidence section on the card)
- `backend/src/modules/operatorCopilot/services/expensiveOperationGuard.ts` (shared rate limit for capabilities that spend model budget)
- `backend/src/modules/operatorCopilot/probeBudget.ts` (per-turn verification budget, charged from each descriptor's declared cost)
- `backend/src/modules/operatorCopilot/services/copilotRetentionWorker.ts` (independent conversation-retention and Operator MCP expiration sweeps, started by `startWorkerRuntime`)
- `backend/src/modules/eval/services/evalRunService.ts` (one eval run reserves one answer, in either run mode and through either entry point)
- `backend/tests/support/copilotEvalSuite.ts` and `copilotEvalRunner.ts` (Ray behaviour suite: assertions, sampling and reduction, the never-list adherence gate, the handoff-link report, turn observer)
- `backend/src/modules/operatorCopilot/neverList.ts` (the boundaries Ray refuses, with the reason and deep link each refusal carries; a conversation-scoped boundary binds its link to the conversation the turn is on)
- `backend/tests/unit/operatorCopilot/catalogCoverage.ts` (every OpenAPI operation mapped to the tool that covers it, a deferred ground naming the tool shape it waits on, or a permanent exclusion stating why it is never built; `copilot-catalog-coverage.test.ts` ratchets the deferred count)
- `backend/tests/fixtures/copilot-evals/` (the dataset, `baseline.json`, and its `README.md`)
- `backend/scripts/runCopilotEvals.ts` and `.github/workflows/copilot-evals.yml` (live on-demand run)
- `backend/src/shared/domain/turnExecutionMode.ts` and `backend/src/modules/chat/services/chatService.ts` (generic safe-test execution seam)
- `frontend/lib/api-copilot.ts`
- `frontend/components/dashboard/copilot-panel.tsx` and `copilot-view.tsx`, both over `copilot-chat-surface.tsx`
- `frontend/lib/copilot/use-copilot-thread.ts` (load, stream, card answers, head polling), `frontend/lib/copilot/thread-state.ts` (the pure transitions it applies), and `frontend/components/dashboard/copilot-thread.tsx` (the thread, with a `renderCard` slot for a surface's cards)

Useful searches:

- `rg "CopilotToolDescriptor|createCopilotToolDescriptors|test_agent_turn" backend/src backend/tests`
- `rg "OperatorCopilot|copilot" frontend/components/dashboard frontend/lib`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/operatorCopilot`
- `cd backend && pnpm run evals:copilot:ci` — live Ray behaviour run, sampled (needs Postgres and
  `OPENAI_API_KEY`); on demand, not per-PR
- `cd backend && pnpm run lint:boundaries`
- `cd frontend && pnpm exec vitest run tests/unit/api-copilot.test.ts tests/unit/copilot-context.test.ts tests/unit/copilot-empty-state.test.ts tests/unit/copilot-proposal-card.test.ts tests/unit/copilot-proposal-card-render.test.tsx tests/unit/copilot-thread-state.test.ts`

Related docs, specs, and issues:

- [Ray](../../docs-portal/content/operators/copilot.mdx)
- `backend/tests/fixtures/copilot-evals/README.md`
- `specs/104-in-product-operator-copilot/`
- Issues `#1036`, `#1041`, `#1043`, `#1044`, and `#1054`

## Operator MCP Authorization

Owns the OAuth protocol operators use to connect an MCP client (for example
Claude Desktop) to their workspace's Operator Copilot server: authorization
and token endpoints, grant records, and per-client scope and redirect-URI
validation.

Public surfaces and key files:

- `backend/src/modules/operatorMcpAuthorization/public.ts`
- `backend/src/modules/operatorMcpAuthorization/routes.ts` (OAuth authorize/token endpoints)
- `backend/src/modules/operatorMcpAuthorization/dashboardRoutes.ts` (grant management)
- `backend/src/modules/operatorMcpAuthorization/authorizationService.ts`, `grantService.ts`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/operatorMcp/operator-mcp-authorization-service.test.ts tests/unit/operatorMcp/operator-mcp-grant-service.test.ts`
- `cd backend && pnpm exec vitest run tests/contract/operator-mcp-oauth.contract.test.ts`

Related docs:

- [Operator MCP OAuth Access](../operator-mcp.md)

## Operator MCP Setup

Owns the dashboard's per-client connection instructions for the Operator MCP
server: setup artifacts (status, command, configuration snippet) a workspace
admin copies into an MCP client.

Public surfaces and key files:

- `backend/src/modules/operatorMcpSetup/routes.ts`
- `backend/src/modules/operatorMcpSetup/setupArtifacts.ts`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/operatorMcp/operator-mcp-setup-artifacts.test.ts`

## Approvals

Owns the generic approval-gate primitive a routine step or Operator Copilot
tool call pauses on: a pending decision proposal, its content hash, and the
resume path once an operator decides.

Resolving claims the decision (`PendingDecisionRepository.claimInTransaction`:
an advisory lock on the handle and a plain read), then runs the `ResumeRunner`
(`chat/services/approvalResumeTurn.ts`). The runner reaches the claim's
transaction only through `commit(work)`, which it calls after its model calls
and skill dispatches. `commit` locks the conversation row, writes the
resolution and the `approval_decided` activity, then runs the turn's writes in
the same transaction. So the transaction takes its transaction id only to
commit, and the workspace event log keeps serving events while the routine
resumes. Every write that changes a decision's status holds the
`pending-decision:<handle>` advisory lock.

The claim locks no rows while the routine resumes. An erasure, including the
inactivity retention sweep, can therefore remove the conversation mid-resume.
A skill that already acted has acted once, and the resolve returns `404`
with nothing of the turn written.

Public surfaces and key files:

- `backend/src/modules/approvals/public.ts`
- `backend/src/modules/approvals/decisionProposal.ts`
- `backend/src/modules/approvals/service.ts`
- `backend/src/db/repositories/pendingDecisionRepository.ts`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/approval-decision-service.test.ts tests/unit/approval-request-action-handler.test.ts tests/unit/approval-resume-time-zone.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/approvals --no-file-parallelism` (needs `INTEGRATION_DATABASE_URL`)
- `cd backend && pnpm exec vitest run tests/integration/operatorMcp/operator-mcp-reviewed-approval.integration.test.ts`

## Operator Notifications

Owns notifying operators outside the dashboard (email) about conversation and
routine events: recipient confirmation and tokens, delivery admission policy,
provider suppression handling, routine-ending notification text, the per-address
delivery log, the alert to owners and admins when a notice skips an address, and
sending the notice itself to them when recipient policy leaves out every configured
address and no webhook is set.

Public surfaces and key files:

- `backend/src/modules/operatorNotifications/public.ts`
- `backend/src/modules/operatorNotifications/operatorNotificationDispatcher.ts`
- `backend/src/modules/operatorNotifications/notificationRecipientConfirmationMailer.ts`,
  `notificationRecipientPolicy.ts`
- `backend/src/modules/operatorNotifications/routineEndingNotificationFromAction.ts`
- `backend/src/modules/operatorNotifications/notificationEmailPlan.ts`,
  `notificationDelivery.ts` (plan and send, recording one row per address and one for the webhook, by host),
  `notificationAdministratorFallback.ts` (who gets a notice no configured address can
  receive, and the line their copy opens with; composed in `app/composition/contactDelivery.ts`)
- `backend/src/modules/operatorNotifications/notificationDeliveryLog.ts`,
  `undeliveredRecipientAlert.ts` (the record's writer and reader, and the throttled alert)
- `backend/src/modules/operatorNotifications/noticeTest.ts` (`NoticeTestService`, a test notice sent below
  the dispatcher through the agent's real destination, with `TestDestinationResolver` as its one port),
  `noticeTestAdmission.ts` (the 3-a-day cap, counted from the log), `noticeTestText.ts`,
  `noticeReceiptToken.ts`, `signedToken.ts` (the HMAC helper the receipt and recipient signers share) and
  `noticeReceipts.ts` (the receipt, recorded once); composed in `app/composition/noticeTest.ts`
- `backend/src/app/http/routes/noticeReceiptRoutes.ts` (the public `/api/v1/notice-receipts` page),
  the test route in `agentSkillRoutes.ts`, and `backend/src/modules/operatorCopilot/tools/noticeTest.ts` (`send_test_notice`)
- `backend/src/db/repositories/notificationDeliveryRepository.ts`,
  `testNoticeRepository.ts` (the test cap's count and the receipt's one-time write),
  `undeliveredRecipientAlertRepository.ts` (the alert's throttle),
  `notificationAdministratorRepository.ts` (the one owners-and-admins query the alert and the
  fallback share, behind `NotificationAdministratorReader`)
- `backend/src/app/http/routes/notificationDeliveryRoutes.ts` (`GET /api/v1/notification-deliveries`),
  `backend/src/modules/operatorCopilot/tools/notificationDeliveries.ts` (`list_notification_deliveries`)
- `frontend/components/dashboard/settings/skills/RecentNotifications.tsx`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/operator-notifications tests/contract/notification-deliveries.contract.test.ts tests/contract/notice-test.contract.test.ts tests/contract/notice-receipts.contract.test.ts tests/unit/operatorCopilot/notice-test-tool.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/notification-delivery-log.integration.test.ts tests/integration/notification-delivery-channels-migration.integration.test.ts --no-file-parallelism`
- `cd frontend && pnpm exec playwright test tests/e2e/notification-deliveries.spec.ts`

## Agent Bundle (portable agent export/import)

Owns the portable form of a whole agent. Export composes the `AgentConfig`
projection with the agent's routines, context-variable enablements, and
skills, re-keying workspace-scoped references to natural keys and placeholding the
ones that cannot travel. Import creates a new agent from that bundle through each
owning module's own service, and returns every reference it could not resolve
rather than dropping it. `AgentConfig` itself stays agent-shaped, because eval replay
materializes a `ConversationAgent` from it, and keeps its own version:
`AGENT_CONFIG_SCHEMA_VERSION` bumps whenever its field set changes, including
additively, and readers declare which versions they accept
(`SUPPORTED_AGENT_CONFIG_VERSIONS` in `agentBundle/importService.ts`). The current
number lives in code, not here.

Public surfaces and key files:

- `backend/src/modules/agentBundle/README.md` (boundaries, portability rules)
- `backend/src/modules/agentBundle/public.ts`
- `backend/src/modules/agentBundle/domain.ts` (bundle shape, `unresolved` kinds)
- `backend/src/modules/agentBundle/exportService.ts`
- `backend/src/modules/agentBundle/importService.ts`
- `backend/src/modules/agentBundle/importCleanupWorker.ts` (stale applying-job compensation)
- `backend/src/modules/agentBundle/importProjection.ts` (placeholder handling)
- `backend/src/app/composition/agentBundleComposition.ts` (port adapting)
- `backend/src/app/http/routes/agentBundleRoutes.ts`
- `backend/src/db/repositories/agentBundleImportRepository.ts` (durable import lifecycle and idempotency)
- `backend/src/modules/skills/capabilityRegistry.ts` (`portable` settings flag)
- `frontend/lib/agent-bundle.ts` (file reading, filename, unresolved grouping)
- `frontend/lib/api-agent-bundle.ts`
- `frontend/components/dashboard/settings/agent-bundle-export-card.tsx`
- `frontend/components/dashboard/agent-bundle-import-dialog.tsx`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/agent-bundle-export.test.ts tests/unit/agent-bundle-import.test.ts tests/unit/agent-bundle-routes.test.ts tests/unit/skill-capability-portability.test.ts`
- `cd backend && pnpm exec vitest run tests/unit/agent-bundle-import-jobs.test.ts tests/unit/agent-bundle-import-cleanup-worker.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/agent-bundle-import-jobs.integration.test.ts --no-file-parallelism`
- `cd frontend && pnpm exec vitest run tests/unit/agent-bundle.test.ts`
- `cd frontend && pnpm exec playwright test tests/e2e/agent-bundle.spec.ts`

Related specs and issues:

- `specs/100-portable-agent-authoring/` (`plan-agent-bundle.md` is the design record)

## Private Test Execution

Owns operator-private single and comparison conversations pinned to immutable
agent revisions, including sample-value validation, live answer streaming,
stream identity, side fences, and failed-side retry. It does not publish revisions or expose private
history through public channels.

Public surfaces and key files:

- `backend/src/modules/test-execution/README.md`
- `backend/src/modules/test-execution/testExecution.ts`
- `backend/src/modules/test-execution/testExecutionTurns.ts` (turn read model: turns per side with state and failure code)
- `backend/src/app/http/routes/testExecutionRoutes.ts`
- `backend/src/app/http/openapi/paths/testExecutionPaths.ts`
- `backend/src/modules/chat/services/trustedTestExecutionRunnerAdapter.ts` (drives `WorkbenchReplayRunner.stream`; carries the replayed answer's sources through `answerSources`, typed by `backend/src/shared/domain/answerCitation.ts`, whose `storedCitations` and `storedAnswerSegments` read a stored reply's sources for a seeded test (`chat/services/conversationTestExecutionSeedSource.ts`) and an eval snapshot)
- `backend/src/app/composition/testExecution.ts` (`buildTestExecutionService`: the store, the trusted runner, the seed source and Test Chat's photo turns)
- `frontend/lib/agent-test-execution-state.ts` (stream event reducer; `frontend/tests/unit/agent-test-execution-state.test.ts`); `frontend/lib/test-execution-events.ts` (the turn stream's parser); `frontend/components/dashboard/test-chat-thread-messages.ts` (a side's messages as the thread shows them, sources and cards included; journeys `frontend/tests/e2e/test-chat-sources.spec.ts`, `test-chat-cards.spec.ts`); the routine reply sources test is `backend/tests/unit/test-chat-routine-citations.test.ts`
- Test Chat photos: `photos` on `TestExecutionService.streamMessage` through `TestExecutionPhotoTurnsPort` (`backend/src/modules/chat/services/testChatPhotoTurns.ts`, over the chat door's claim), bound to the test (`visitor_images.test_execution_id`) in the transaction that stores the turn (`bindVisitorImageClaimIn`); a repeat of a stored turn replays and claims nothing; `backend/src/app/http/routes/testChatImageRoutes.ts` (`GET /api/v1/agents/:agentId/test-executions/:executionId/images/:imageId`); `frontend/lib/use-test-chat-photos.ts` over the pure `test-chat-photos.ts`, rendered by `frontend/components/dashboard/test-chat-composer.tsx`; the journey is `frontend/tests/e2e/test-chat-images.spec.ts`
- `backend/tests/unit/test-execution-service.test.ts`, `test-execution-photo-turns.test.ts`
- `backend/tests/integration/test-execution-repository.integration.test.ts`
- `backend/tests/integration/test-execution-routes.integration.test.ts`

## Revision Eval Runs

Owns durable eval evidence for selected immutable revisions. It freezes
candidate, case, input, and policy provenance, presents partial results, and
retries failed cases without replacing completed sibling evidence. The regular
eval case/run flow remains under the existing eval service.

Public surfaces and key files:

- `backend/src/modules/eval/README.md`
- `backend/src/modules/eval/services/revisionEvalRun.ts`
- `backend/src/modules/eval/routes/revisionEvalRoutes.ts`
- `backend/src/db/repositories/revisionEvalRunRepository.ts`
- `backend/tests/unit/revision-eval-run-service.test.ts`
- `backend/tests/integration/revision-eval-run-repository.integration.test.ts`

## Context Variables

Owns workspace context-variable definitions (the dashboard and docs call them
attributes), per-agent enablements, stored values, resolver-backed values, and
the bounded projections staged into an agent turn. A definition's `valueType`
is `string`, `json` or `enum`; an enum carries `options` (`key`, `label`,
`description`, `archived`), whose keys never change and which are archived,
never removed. `ContextVariableService` is the authoring boundary used by HTTP
and Ray: it resolves agents and variables inside the workspace, checks options
and refuses a type change on a variable that has values, validates resolver
skills against the target agent, and applies definition and enablement writes.
Every value write goes through `validateValue` and records its writer
(`written_by_kind` `api | operator | routine | classifier`, `written_by_ref`);
the repository applies `mayOverwrite` inside the upsert, so the classifier
fills only an empty or classifier-written value. `contextScopeLadder` is the
resolution order, `conversation → session → person → agent → workspace`, where
the person is the verified customer, else a channel's person key
(`shared/domain/channelPersonKey.ts`: `whatsapp_contact`, the WhatsApp sender's
number as `wa_id` digits; `readWhatsAppNumber` there is the one reading of a typed
number, and `contextScopeLadder`'s person rung the one precedence beside a verified
customer); chat builds each turn's scopes with it. A turn carries the key its
connector attested: `ConnectorChatPort.answer({ personKey: { id } })`, read as the
kind `app/composition/connectorChat.ts` binds to that connector id (only `whatsapp`
has one; a key from another connector, or one that can't be read, is counted in
`radioso_connector_person_keys_unused_total{connector, reason}` and the turn runs
without it) → `AssistantChatRequest.channelPersonKey` →
`PreparedSession.channelPersonKey`. A turn that carries none (a review, an approval
resume: `modules/chat/services/turnChannelPersonKey.ts`) and readers outside a turn
(Inbox, classifier, consent withholder) ask the `ConversationChannelPersonKeys`
port, bound in `app/composition/conversationReadSources.ts` to the WhatsApp
plugin's `connector_whatsapp_conversations` lookup (migration 282), which answers
only for a conversation whose source channel is WhatsApp. The plugin writes the row
through `answer({ onMessageStored })`, as soon as the conversation's first message
is stored and before any model call. The same callback keeps the stored message's
id with the turn's inbound rows (`radioso.storedTurn` in `connector_whatsapp_message_log`),
so a retry of a failed turn answers that message in its conversation
(`answer({ resumeMessageId })` → `ResumableTurn.resumeUserMessageId`, text turns
only; the port refuses it with photos or a pick) instead of storing it again, and a
batch that mixes stored and new messages stores only the new text; the sender's next
message after a failed first turn continues the newest recorded conversation the
contact row does not yet point at (`whatsappMessageHandler.ts`,
`continuingConversation`). A failed turn retries as the group it was, not re-batched.
Restart and periodic recovery (every half lease) claim unanswered inbound rows
received within the last 24 hours (Meta's reply window) with one atomic update
(`claimRecoverableInboundLogs`): a row untouched for the recovery lease (5 minutes,
tracked as `radioso.activeAt` in the row's payload) is taken by one instance. The
handler marks every message it holds (batching, running, waiting for a retry) each third
of the lease, so a long turn is not taken, and on shutdown hands back the ones not yet
started so the next instance answers them at once. The resolver service
owns turn-time reads, caching, timeouts, and compatibility checks. It caches
under the chat session, verified customer or channel person key, or under the
conversation when the turn has none, never under the agent or workspace, and
hands its skill the first scope past the conversation that is not a channel
person key, so a number never reaches a host skill.

An enablement's source is `pushed`, `resolver` or `classified` (`browser` and
`request` are refused at authoring). `pushed` and `classified` values are
stored ones, and both resolve paths read the store for them (`readsStoredValue`).
`classified` takes only a Choice variable that is neither sensitive nor signed,
at most `CONTEXT_VARIABLES_BEHAVIOR.maxClassifiedPerAgent` (8) per agent; the
service refuses any other, and refuses a definition edit that would leave a
classified variable in such a state (`classificationRefusal`). The module gives
the classifier its two ports: `ClassifiedVariableReader` (each target says
whether another writer set it for the conversation, its session or its
customer, `classificationTargetFrom`; an agent or workspace value is a default
that holds nothing) and `ConversationValueWriter` (`conversationValueWriter.ts`, which plans each write
with `planConversationWrite` and counts it in
`radioso_context_value_writes_total{writer, outcome}`).

Public surfaces and key files:

- `backend/src/modules/context-variables/public.ts`
- `backend/src/modules/context-variables/domain.ts` (types, `mayOverwrite`, `contextScopeLadder`)
- `backend/src/modules/context-variables/valueValidation.ts` (`validateValue`, `validateOptions`; limits in `CONTEXT_VARIABLES_BEHAVIOR.enumOptions`)
- `backend/src/modules/context-variables/optionSchema.ts` (the one option schema and key pattern the routes, OpenAPI, Ray and `validateOptions` share)
- `backend/src/modules/context-variables/repository.ts`
- `backend/src/modules/context-variables/services/contextVariableService.ts`
- `backend/src/modules/context-variables/contextVariableResolverService.ts`
- `backend/src/modules/context-variables/copilotPrimitiveRegistry.ts`
- `backend/src/modules/context-variables/visitorRequestFacts.ts` (the `visitor_request` built-in: narrowing and language parsing)
- `backend/src/modules/context-variables/identitySigning.ts` (`verifySignedIdentityOutcome` names why a visitor identity token did not verify, from a closed set; `verifySignedIdentity` is its null-or-identity form) and `backend/src/app/http/shared/publicChatIdentity.ts` (the public chat message's use of it: `radioso_public_chat_identity_verifications_total{outcome}`, one log line per refusal with ids and the outcome)
- `backend/src/app/composition/identityNoncePrune.ts` and `backend/src/db/repositories/identityNonceRepository.ts` (the built-in `identity-nonce-prune` periodic task, every 15 minutes, deletes spent nonces in bounded batches; `identity_nonce_prune_schedule` in `infra/terraform/scheduler.tf` calls its `/internal/tasks/periodic-tasks/:taskId/run` route)
- `backend/src/db/repositories/contextVariableRepository.ts` (also `ContextVariableValueEraser`, which is the `ChannelPersonDataEraser` too, and `ContextVariableValueExporter`, which cover the `conversation`, `session`, `customer` and `whatsapp_contact` scopes)
- `backend/src/db/repositories/contextVariableValueReads.ts` (stored-value reads; `readMostSpecificValues` reads every variable's ladder for a turn in one query; `filterIndexPredicate`, which a read filtering by an enum key carries to use the filter index)
- `backend/src/db/repositories/classifiedContextVariableReads.ts` (the classifier's reads: a conversation's classified variables from its pinned revision, read through the agents module's `findRevisionEnablements`, which reads only the release's enablements, with what its ladder holds for each)
- `backend/src/db/migrations/273_classified_context_variables.sql` (the `classified` enablement source)
- `backend/src/db/repositories/contextVariableRowLocks.ts` (the row locks the repository's writes take: a definition edit's variable lock, under which option keys and the type are checked, and a value write's conversation share lock)
- `backend/src/db/migrations/270_typed_context_variables.sql` (enum type, `options`, `conversation` scope, writer columns; catalog changes only, CHECKs `NOT VALID`) and `271_typed_context_variables_validate_and_index.sql` (validates those CHECKs and builds the filter index, under locks no read waits for)
- `backend/src/app/http/routes/contextVariableRoutes.ts` (stamps `api` provenance from the credential or session user)
- `backend/src/modules/operatorCopilot/contextVariableProposalAdapter.ts` and `backend/src/modules/operatorCopilot/tools/contextVariables.ts` (Ray's `propose_context_variable`, options included)
- `backend/src/modules/operatorCopilot/tools/contextVariableReviewedPreparation.ts` (operator MCP's `prepare_context_variable`: `create`, `edit` and `set_enablement`, reviewed and applied through the same adapter, whose apply commits the execution's receipt in the owner's transaction; a definition is `live` and needs signed-in approval, an enablement is an `agent_draft`)
- `frontend/components/dashboard/settings/assistant-context-variables-section.tsx` and `frontend/components/dashboard/settings/attribute-options-editor.tsx` (the agent's **Attributes** page)
- `backend/src/modules/context-variables/conversationAttributes.ts` (`ConversationAttributeService`: a conversation's attributes as the operator reads them, the most specific of its `conversation`, `session` and `customer` values, a Private value redacted; and `resolveFilter`, which turns an attribute name and option key, or `_not_set`, into the list filter and refuses anything but a non-Private Choice) with its read port in `backend/src/db/repositories/conversationAttributeReads.ts`; the list filter is `conversationHoldsValue` in `contextVariableValueReads.ts`, used by `historyItemsRepository.ts` and `conversationRepository.ts`. `ChatHistoryService` takes it as its attribute reader (default in `historyReaderDefaults.ts`): it adds `attributes` to the first page of an operator detail read and resolves `attribute` + `attributeOption` on the history lists, so REST and Ray's `conversation_transcript` and `conversation_history_search` (`operatorCopilot/tools/chat.ts`) read through the history service alike
- `backend/src/modules/context-variables/conversationAttributeEdits.ts` (`ConversationAttributeEditService`: a teammate's set and reset of one conversation's Choice attribute, refusing Private and non-Choice attributes; a reset of an attribute the conversation's release classifies queues the classification job; content-free audit and the `radioso_conversation_attribute_edits_total` counter), composed in `backend/src/app/composition/conversationAttributeEdits.ts` and called by the Inbox's `PUT`/`DELETE /api/v1/history/chat/{conversationId}/attributes/{name}` (`historyAttributeRoutes.ts`) and by Ray and operator MCP's `set_conversation_attribute` and `reset_conversation_attribute` (`operatorCopilot/tools/conversationAttributes.ts`)
- `backend/src/modules/context-variables/contextValueSaves.ts` (`ContextValueSaves`: saves values a visitor gave by attribute name in a transaction its caller owns, refusing a signed attribute, a sensitive value into a non-Private one and a value of the wrong type against the definition as it is now; reads the conversation's save context in the same transaction (`readConversationSaveContext` in `conversationClassifiedVariables.ts`: the customer its row is bound to, else the channel person key the turn carries or the conversation is recorded with, for a `person` save or `no_person_key`, and the attributes its pinned release keeps, else `not_enabled`); counted in `radioso_context_value_writes_total{writer, outcome}`) with its store port implemented by `backend/src/db/repositories/contextVariableValueWrites.ts` (`lockDefinitionNamedIn`, `storeIn`, which records `context_value.changed` with the routine id in the same transaction, for a person value with the saving conversation and its scope, never the person's id). A routine's ending uses it (#1884): `routines/slotSaves.ts` (`routineSlotSaves`, a complete or handoff ending's filled slots with a `saveTo`) rides the turn's captured transition (`chat/services/routines/routineRunEvents.ts`), `chat/infra/routineSlotSaveWrites.ts` saves them inside `PostgresAssistantTurnPersistence`'s transaction and puts each outcome on the routine's trace (`routineSaveTrace.ts`), composed in `backend/src/app/composition/routineValueSaves.ts`. `backend/src/db/repositories/contextValueConsentWithholder.ts` deletes, in the withdrawal's transaction, the values a withdrawn routine's runs in that conversation saved (matched in SQL on the writer ref `<routineId>:<executionId>@<conversationId>`). A `safe_test` or review turn saves nothing (`TurnExecutionCapabilities.routineValueSaves`), and Test Chat's trace shows each save as `not_saved_in_test` (`withUnwrittenRoutineSavesOnTrace`). Save targets are validated by `routines/saveTargetValidation.ts`; the Document tab's **Save to** is `frontend/components/dashboard/settings/routine-slot-save-to.tsx` over `frontend/lib/routine-save-targets.ts`
- `frontend/components/dashboard/conversation-attributes.tsx` (the **Attributes** block in the Inbox reading pane and the conversation drawer, kept current by `use-live-conversation-attributes.ts`) and the Inbox's **Attribute** filter in `frontend/components/dashboard/inbox/all-conversations-list-pane.tsx`, fed by `use-inbox-attribute-options.ts` (one cached catalog read per workspace, shared with the block's menus) and `frontend/lib/conversation-attributes.ts`

Focused checks:

- `cd backend && pnpm exec vitest run tests/contract/context-variables.contract.test.ts tests/unit/context-variable-resolver-service.test.ts tests/unit/operatorCopilot/copilotProposalAdapters.test.ts tests/unit/context-variable-attribute-rules.test.ts tests/unit/context-variable-service-attributes.test.ts`
- `cd backend && pnpm exec vitest run tests/unit/identity-signing.test.ts tests/unit/identity-nonce-prune.test.ts tests/integration/identity-nonce-repository.integration.test.ts` and the signed-identity case in `tests/contract/public-chat.contract.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/context-variable-attributes.integration.test.ts tests/integration/context-variable-repository.integration.test.ts tests/integration/context-variable-repository-resolver-skill.integration.test.ts tests/integration/context-variable-repository-apply-proposal-conflicts.integration.test.ts tests/integration/context-variable-enablement-references-migration.integration.test.ts`
- `cd backend && pnpm exec vitest run tests/unit/visitor-request-facts.test.ts tests/unit/context-resolution-service.test.ts tests/unit/chat-session-preparer-visitor-request.test.ts tests/integration/chat/postgres-assistant-turn-persistence.integration.test.ts` (the `visitor_request` built-in: narrowing, snapshot wiring, and the metadata_json persistence guarantee)
- `cd frontend && pnpm exec playwright test tests/e2e/context-variables-settings.spec.ts` (the Attributes page: a Choice attribute with options, archiving one, and the Yes/no, Number and Date types)
- `cd backend && pnpm exec vitest run tests/unit/context-value-saves.test.ts tests/unit/routines/save-target-validation.test.ts tests/unit/routines/slot-saves.test.ts tests/unit/routine-save-trace.test.ts tests/integration/routine-value-saves.integration.test.ts` and `cd frontend && pnpm exec playwright test tests/e2e/routine-document-editor.spec.ts -g 1884` (a routine saving a field to an attribute: the rules, the write in the turn's transaction, consent withdrawal, and **Save to**)
- `cd backend && pnpm exec vitest run tests/unit/conversation-attributes.test.ts tests/contract/history-attributes.contract.test.ts tests/integration/conversation-attributes.integration.test.ts tests/integration/classified-attribute-readers.integration.test.ts` (a conversation's attributes and the list filter; the integration test runs `EXPLAIN` to prove the filter uses the partial index from migration 271)
- `cd frontend && pnpm exec vitest run tests/unit/conversation-attributes.test.ts && pnpm exec playwright test tests/e2e/conversation-attributes.spec.ts` (the drawer block and the Inbox filter)
- `cd backend && pnpm exec vitest run tests/unit/conversation-attribute-edits.test.ts tests/unit/operatorCopilot/copilot-conversation-attribute-tools.test.ts tests/contract/history-attribute-edits.contract.test.ts tests/integration/conversation-attribute-edits.integration.test.ts` (a teammate's set and reset over REST, Ray and MCP, and how they meet the classifier)

Related specs and issues:

- `specs/097-visitor-context-variables/`
- `specs/1884-typed-attributes/`
- Issues `#1036`, `#1046`, `#1115`, and `#1884`

## Context Classification

Fills an agent's classified attributes from the conversation: one
`rewrite`-tier call per run reads the rolling summary and the visitor's latest
messages and picks, per attribute, one active option key or none, under a
strict JSON schema (`backend/prompts/context-classification.md`). It knows the
recipe, the schema, the parse, the job kind and the model tier; how values are
stored and overwritten belongs to context-variables, and how a conversation is
read belongs to chat, which implements its `ConversationExcerptReader`.

A committed turn writes the `context.classification` job (`rerun`, keyed by
conversation) beside the summary refresh when its revision classifies an
attribute (`chat/services/turnBackgroundJobs.ts`). Test Chat sides are not
stored conversations, so the trusted Test Chat runner classifies each test turn
itself once its answer is out (`chat/services/testChatClassification.ts`, bounded
at 5 s, never after a turn that held a sensitive slot), carries the values and the
withheld message ids in the side's continuation and shows every classified
attribute on the turn trace as `attributes`, which `test_chat_turn_trace` returns
and the dashboard's turn debug renders.

Public surfaces and key files:

- `backend/src/modules/contextClassification/README.md`
- `backend/src/modules/contextClassification/public.ts`
- `backend/src/modules/contextClassification/conversationClassifier.ts` (`classifyNow`, `classifyTranscript`, `radioso_context_classification_runs_total{trigger, outcome}`, the `context_classification.run` span)
- `backend/src/modules/contextClassification/classificationJob.ts`
- `backend/src/app/composition/contextClassification.ts` and `backend/src/app/composition/backgroundJobHandlers.ts`
- `backend/src/modules/chat/services/contextClassificationExcerptReader.ts`
- `backend/scripts/runClassificationEvals.ts` and `backend/tests/fixtures/context-classification/` (the labelled set and its baseline)

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/context-classification.test.ts tests/unit/context-variable-conversation-value-writer.test.ts tests/unit/context-classification-excerpt-reader.test.ts tests/unit/test-chat-classification.test.ts tests/unit/turn-background-jobs.test.ts tests/unit/eval-suite/context-classification-cases.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/classified-context-variables.integration.test.ts tests/integration/context-classification-excerpt.integration.test.ts tests/integration/context-classification-turn.integration.test.ts --no-file-parallelism`
- `cd backend && pnpm run evals:classification` (live; one rewrite-tier call per case and sample)

## Visitors

Owns the `visitors` entity: a workspace-scoped person keyed by a durable,
client-persisted `visitor_key` and/or a host-verified customer id, with
first/last seen, a conversation count, and the latest observed
country/language/user agent. `visitor_key` is an unauthenticated grouping id
only — it carries no session, resume, or history-read power, and is a
separate claim from `publicSessionId` in the signed public chat session
payload. `VisitorResolver` holds the identity-resolution rules (verified beats
a visitor key, upgrade-in-place vs. move, never re-attach a visitor key to a
second verified id); `VisitorRepository` holds only named persistence
primitives. `ChatSessionPreparer` resolves a visitor before creating a new
conversation and calls `attachVerifiedIdentity` at a conversation's first
verified turn. Should not know HTTP, headers, geo, `process.env`, or the LLM.

Public surfaces and key files:

- `backend/src/modules/visitors/README.md`
- `backend/src/modules/visitors/public.ts`
- `backend/src/modules/visitors/composition.ts`
- `backend/src/modules/visitors/services/visitorResolver.ts`
- `backend/src/db/repositories/visitorRepository.ts`
- `backend/src/modules/chat/services/chatSessionPreparer.ts` (`resolveVisitorForNewConversation`)

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/visitor-resolver.test.ts tests/unit/chat-session-preparer-visitor-resolution.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/visitor-resolver.integration.test.ts tests/integration/visitor-backfill-migration.integration.test.ts`
- `cd backend && pnpm exec vitest run tests/contract/history-visitor-conversations.contract.test.ts` (`GET /api/v1/history/visitors/{visitorId}/conversations`, the drawer's "Previous conversations" panel)

Related specs:

- `specs/1277-visitor-profile/`

## Visitor Images

Owns the photos a visitor or an API caller attaches to a chat message. The
`visitorImages` module validates and re-encodes each upload through the shared
image codec (JPEG, PNG or WebP by magic bytes; `sharp` to a JPEG at most
1,600 px and 512 KB with no metadata), stores it under
`workspaces/<ws>/visitor-images/<id>` through document storage, and reads it
once at upload with the agent's chat model (`visitor_image.read`, fail-open to
`unread`). The chat door
(`AssistantChatService`) claims a send's photos for their owner through the
`VisitorImageTurnInput` port, runs the turn on the typed text followed by
`<attached_photo>` blocks, stores `inputMetadata.imageInput`, and binds the claim
to the user message id the moment the preparer stores it
(`onUserMessageStored`); a turn that stores no message releases the claim.
An erasure deletes a conversation's photos and queues their objects to the
`visitor_images.object_deletion` job in its transaction; a retention rule sweeps
photos no message and no test carries after 24 hours. The agent flag is
`visitorImagesEnabled`; the public session's and the conversation list's `acceptsImages` add whether the
agent's chat model reads images. The switch is part of an agent revision
(`visitorImagesEnabled` on the snapshot; the rule is `revisionTakesPhotos` in
`modules/visitorImages/contracts/revisionSwitch.ts`, where a revision without a
switch takes none): the agent's setting is the draft's value
(`modules/agents/agentDraftChange.ts`), publishing freezes it, and every live
channel follows the published revision, so an unpublished agent takes none
(`createVisitorImageAvailability`). Test
Chat uploads through the test's own route and sends through the same claim with
the switch of the test's revisions, and binds the photos to the test
(`test_execution_id`, migration `258`), since a test keeps its transcript apart
from conversations.

Public surfaces and key files:

- `backend/src/modules/visitorImages/` (module brief in its `README.md`; `public.ts`, `composition.ts`, `contracts/turnInput.ts`)
- `backend/src/app/composition/visitorImages.ts` (object store over document storage, reading model, availability, audit, wiring)
- `backend/src/modules/chat/services/visitorImageTurn.ts` (the door's claim, rendering, bind and release); `turnUserMessage.ts` (stores the user message, then calls `onUserMessageStored`)
- `backend/src/modules/chat/services/attachedPhotoRules.ts` (one `photosAttached` flag per turn, from `imageInput` or `turnTextCarriesPhotos`, and the photo rules in `backend/prompts/chat/attached-photos*.md`, which only a photo turn's grounded answer, focused decline, and direct or skill-result reply carry; checked by `backend/tests/unit/chat/attached-photo-rules.test.ts`, `grounded-answer-prompt-contract.test.ts`, `assistant-reply-prompt-builder.test.ts` and the `photo-turn` conversation-quality cases)
- `backend/src/app/http/routes/publicVisitorImageRoutes.ts` (`POST`/`GET /api/v1/public/chat/{token}/images[/{imageId}]`)
- `backend/src/app/http/routes/assistantRoutes.ts` (`POST /api/v1/assistant/images`), `agentChannelImageRoute.ts` (`POST /api/v1/agents/{agentId}/images`)
- `backend/src/app/http/routes/conversationImageRoutes.ts` (`GET /api/v1/conversations/{conversationId}/images/{imageId}`, audited); `testChatImageRoutes.ts` (`POST /api/v1/agents/{agentId}/test-executions/{executionId}/images`, an upload that follows the switch of the test's revisions; `GET …/images/{imageId}`, a photo bound to the test, one its transcript names, or the caller's unsent upload, each read narrowly; every view audited, `agent.test_execution.image_viewed` or `conversation.image_viewed`)
- `backend/src/app/http/shared/visitorImageUpload.ts`, `backend/src/app/http/middleware/visitorImageUploadRateLimiter.ts`
- `backend/prompts/chat/visitor-image-reading.md`
- `backend/src/db/migrations/256_visitor_images.sql`, `258_visitor_images_test_chat.sql` (the Test Chat holder)
- `backend/src/modules/chat/services/testChatPhotoTurns.ts` (Test Chat's photos over `claimVisitorImageTurn`, bound with `bind({ testExecutionId })`)
- `frontend/components/chat/visitor-image-composer.tsx` (attach button, preview chips, paste and drop) rendered by `PublicChatBubbleComposerForm` in `public-chat-bubble-view.tsx`; `frontend/lib/use-visitor-image-attachments.ts` over `visitor-image-attachment-controller.ts` (shrink, upload, remove, the three-photo limit) and the pure `visitor-image-attachments.ts` (state transitions), `visitor-image-downsize.ts` (sizing and fallbacks over an `ImageCodec`; `visitor-image-browser-codec.ts` is the browser one)
- `backend/src/shared/domain/visibleMessageText.ts` (`visibleMessageText`: what an operator surface shows of a user message outside the thread, its typed text and photo count; the SQL twins `visibleMessageTextSql` and `visibleMessagePhotoCountSql` are in `shared/infra/kysely/sqlHelpers.ts`, held to the same answer by `tests/integration/visible-message-text-twin.integration.test.ts` and used by the conversation list preview (`previewPhotoCount`, a conversation nobody wrote a word in previews as its first photo message) in `messageRepository.ts`, its search in `historyItemsRepository.ts`, the Audience Pulse examples and evidence window in `modules/chat/audiencePulseHistorySource.ts` (`displayQuestion`; the census and the models read the full `question`) and the Test Chat history label; the Quality question reads the same helper in `modules/quality/service.ts`, an Eval snapshot message carries `imageInput` beside its turn text, and Ray's `needs_attention` and `workspace_triage` rows carry `titlePhotoCount`); the frontend reads the same `imageInput` through `visibleMessageText` in `frontend/lib/visitor-image-input.ts` (the Inbox situation card, the row titles in `conversation-title.ts`, the Needs you and Quality labels, `snapshotInputMetadata` for Eval threads, Send to eval's suggested name); transcripts a model reads (summaries, facets, eval replay) keep `content`, readings included
- `frontend/components/chat/visitor-image-thumbnails.tsx` and `visitor-message-body.tsx` (the visitor's bubble from `inputMetadata.imageInput`, read with `frontend/lib/visitor-image-input.ts`; the public chat fetches a photo with its session header into `visitor-image-blob-cache.ts`, a teammate's view loads it from the conversation route), `ChatMessageThread`'s `visitorImages` prop, and the operator hosts `inbox-response-view.tsx` and `conversation-drawer.tsx`
- `frontend/lib/anonymous-chat-context.tsx` (`acceptsImages`, `uploadImage`, `sendMessage(..., { imageIds })`), `frontend/lib/api-public-chat.ts` (`uploadImage`, `fetchImage`), `frontend/app/api/public/chat/[token]/route.ts` (the message relay; `imageIds` travels with every other field of the backend's message schema); `acceptsImages` comes from the conversation list each load (`GET /api/v1/public/chat/:token`), and `frontend/lib/use-public-chat-photos.ts` is the shell's photo glue (composer controls, thread config, the send, which gives the photos and words back when the server did not take them, per `public-chat-errors.ts`; photos the chat stops offering are dropped with a notice; `use-file-drop-guard.ts` keeps a file dropped outside the composer from navigating the page), with the shared shapes in `visitor-image-types.ts`; a teammate's thumbnail asks for its photo only once `use-once-intersecting.ts` says it is on screen. The agent's `chatModelReadsImages` is computed by `createChatModelImageReading` in `backend/src/app/composition/visitorImages.ts` (the same port the availability check uses) for `GET`/`PUT /api/v1/agents/:agentId`
- `frontend/components/dashboard/settings/visitor-images-setting.tsx` (the Answers switch, over the agent's `chatModelReadsImages`)
- `backend/src/modules/connectors/services/connectorImageTurns.ts` (a connector turn's photos: the per-conversation allowance, the upload for owner `connector_conversation`, then the turn through the chat door's `ChatDoorPhotoTurnPort`; a busy decode is a retryable 503, and `ConnectorStoredImage` receipts let a retry reuse stored photos); `connectorChatPort.ts` carries `imageAllowance` and `answer({ images, onImagesStored })`; WhatsApp keeps a receipt in the inbound message log's payload (`savePhotoReceipt`)
- `backend/src/modules/connectors/plugins/whatsapp/whatsappMedia.ts` and `whatsappClient.ts` `downloadImage` (Graph media id to bytes: size cap, timeout, https-only redirects; counter `whatsapp_media_downloads_total{outcome}`); `whatsappMessageHandler.ts` turns an album batch into one turn of up to three photos, the caption as typed text
- WhatsApp reply cards (#1763): the handler declares `replyBlocks` (`item_list` with `buttonLabels`) on every turn. `connectorChatPort.ts` (built by `app/composition/connectorChat.ts`) hands back `replyBlocks: {messageId, blocks}`, runs `answer({ selection })` through the chat door's `ChatDoorPickTurnPort` and refuses a pick the claim refuses (`connector_pick_refused`, so the tap is unsupported), and answers `awaitReplyPictures` through the chat module's `ReplyPictureReadiness`. `whatsappReplyCards.ts` is the pure block-to-Graph mapping and Meta's limits (carousel, reply button, list, image messages; the numbered-list fallback; cuts on whole graphemes in UTF-16 units); `whatsappReplyDelivery.ts` waits for pictures, sends a reply, retries the whole reply on a transient failure before anything went, otherwise falls back once per claimed reply (also on a later `failed` delivery status, while the contact's last message is under 24 hours old and no newer reply went) and counts `whatsapp_block_send_total{message_type, outcome}`; `whatsappReplyTaps.ts` reads `button_reply`, `list_reply` and undocumented carousel tap shapes and resolves a tap's `rb:<outbound wamid>:<block>:<item>` token through the reply's outbound log row (`payload.reply_cards`) to the stored card's title and ids; `whatsappWebhook.ts` routes failed statuses to `handleFailedStatus`. Focused checks: `cd backend && pnpm exec vitest run tests/unit/connectors/whatsapp tests/unit/connectors/connectorChatPort.test.ts tests/unit/chat/replyBlocks/present-button-labels.test.ts tests/unit/chat/replyBlocks/reply-picture-readiness.test.ts` (the routine scenario is `whatsappReplyCardsScenario.test.ts`); the live labels check is `tests/live/whatsapp-button-labels.verify.test.ts`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/visitorImages tests/unit/shared/images tests/unit/chat/assistant-chat-visitor-images.test.ts tests/unit/http/visitor-image-upload-rate-limiter.test.ts tests/unit/agents/agent-visitor-images-flag.test.ts tests/contract/visitor-images.contract.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/visitor-images.integration.test.ts --no-file-parallelism`
- `cd backend && pnpm exec vitest run tests/unit/chat/test-chat-photo-turns.test.ts tests/unit/test-execution-photo-turns.test.ts tests/contract/test-chat-images.contract.test.ts` and `cd frontend && pnpm exec vitest run tests/unit/test-chat-photos.test.ts` (Test Chat photos)
- `cd backend && pnpm exec vitest run tests/unit/connectors/connectorImageTurns.test.ts tests/unit/connectors/connectorChatPort.test.ts tests/unit/connectors/whatsapp tests/contract/connectors/connector-chat-port.contract.test.ts` (WhatsApp photos)
- `cd typescript-sdk && pnpm exec vitest run tests/unit/chat-images.test.ts`
- `cd frontend && pnpm exec vitest run tests/unit/visitor-image-*.test.ts tests/unit/anonymous-chat-images.test.tsx tests/unit/public-chat-relay-route.test.ts tests/unit/api-public-chat-images.test.ts`; the journey is `frontend/tests/e2e/visitor-image-composer.spec.ts`

Related specs and docs:

- `specs/visitor-image-input/spec.md`
- [Let visitors send photos](../../docs-portal/content/guides/image-input.mdx)

## Image Codec And Bounded Public Fetches

Shared infrastructure for any image Radioso stores, whoever supplies it. The
codec in `backend/src/shared/infra/images/` decides an image's type from its
magic bytes, testing only the signatures of types the caller accepts. JPEG,
PNG, WebP, GIF (first frame only) and AVIF are available; SVG never is. AVIF
brands are read from the first 64 bytes of the `ftyp` box, whatever size the
file declares. It then decodes with `sharp` under the caller's pixel cap, which
the decoder must agree with, and re-encodes upright, with no metadata. A caller
picks the output: `encodeJpegUnder` gives one JPEG within a byte budget (visitor
images), and `encodeWebpRenditions` gives one WebP per requested width, at most
16,383 px tall. A failure past the header checks is `encode_failed`.

At most two images decode at once in the process, whichever caller asks, so
libuv's four-thread pool keeps two threads for dns, fs and zlib; `sharp` runs
one thread per image with its cache off. A caller may bring its own
`NormalizationSlots` pool as its share of those two: its images wait there
first, then for a process slot, within that pool's wait. Each caller owns its
policy (types, limits, pool, sizes); the codec owns none.

`fetchPublicBytes` (`backend/src/shared/infra/http/publicBytesFetch.ts`) is the
opt-in bounded form of `fetchPublicUrl` for third-party bytes. It sets one
timeout for every hop and the body, and a byte cap on the declared length and
on the stream. It can check a content-type prefix and send an `Accept` header.
It follows redirects one at a time, re-checking each target before requesting
it. Given an entity tag, it asks conditionally and answers `not_modified` for an
unchanged body; a fetched body carries the response's tag. Failures come back as
typed reasons. Callers that need no bounds use `fetchPublicUrl` directly.

Public surfaces and key files:

- `backend/src/shared/infra/images/imageSniff.ts` (`sniffImageType`,
  `ImageSourceType`), `guardedDecode.ts` (`decodeGuarded`, `DecodeGuard`),
  `normalizationSlots.ts`, `encodeJpegUnder.ts`, `encodeWebpRenditions.ts`
- `backend/src/shared/infra/http/publicBytesFetch.ts` (`fetchPublicBytes`)
- Codec callers: `backend/src/modules/visitorImages/services/imageNormalizer.ts` (visitor images),
  `backend/src/modules/documents/infra/documentImageCodec.ts` (document images: every
  raster type, WebP at 320, 640 and 2048, one process slot, and the bounded fetch) and
  `backend/src/modules/toolImages/services/toolImageCapture.ts` (copies of the pictures a
  skill's cards show, fetched through `fetchPublicBytes`)

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/shared/images tests/unit/visitorImages/image-normalizer.test.ts tests/unit/visitorImages/image-normalizer-byte-identity.test.ts tests/unit/public-bytes-fetch.test.ts tests/unit/public-url-fetch.test.ts`

## Conversation Erasure

Owns the permanent erasure of a conversation, or of a visitor with every
conversation they had (#1540). `ConversationErasureService` resolves the
subject, takes the conversation lock protocol's locks (the visitor's row first),
runs every module's eraser, deletes the conversations (their foreign keys
cascade the rest) and the visitor row, records one content-free
`conversation.erased` / `visitor.erased` audit event, and publishes
`conversation.deleted` after commit. It knows the erasure ports and nothing
about which tables exist.

Rows a foreign key cannot reach belong to the module that owns them, which
implements `ConversationDataEraser` (and `VerifiedCustomerDataEraser` for
customer-keyed rows) from `backend/src/shared/domain/conversationDataErasure.ts`:
context-variable conversation, session and customer values (an eraser reads the session ids
it keys by from the conversations before they go), a WhatsApp number's values (the WhatsApp eraser
hands the numbers whose latest conversation goes to `ChannelPersonDataEraser` in the same
transaction; `WhatsAppNumberChanges` hands it a number Meta reports its sender left), `chat.answer` /
`chat.suspended` audit events, inbound email deliveries and their events, email
skill activity, eval cases and runs built on a conversation's snapshot, the
WhatsApp message log of a number whose latest conversation goes, an Audience
Pulse report built on an erased question, and the turn coordination rows
(`conversation_turn_leases`, `conversation_turn_heads`) an instance that stopped
mid-turn left behind. Composition binds
them to the erasure's transaction, and runs their workspace scope inside
workspace and organization deletion. A new column that names a conversation,
session, visitor or message needs a cascading key, an eraser, or a stated
reason in the schema contract test.

Public surfaces and key files:

- `backend/src/modules/privacy/conversationErasure.ts` (use case and ports)
- `backend/src/shared/domain/conversationDataErasure.ts` (eraser ports)
- `backend/src/app/composition/conversationErasure.ts` (eraser list, unit of work, workspace-deletion hook)
- `backend/src/db/repositories/conversationErasureRepository.ts` (subject locks and deletes)
- `backend/src/app/http/routes/historyRoutes.ts` (`DELETE /api/v1/history/chat/{conversationId}`, `DELETE /api/v1/history/visitors/{visitorId}`; `workspace.history.delete`)
- `frontend/components/dashboard/delete-conversation-action.tsx` (the drawer's **Delete conversation**)

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/conversation-erasure-service.test.ts tests/unit/conversation-data-erasers.test.ts tests/contract/history-erasure.contract.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/conversation-erasure.integration.test.ts tests/integration/conversation-erasure-coverage.integration.test.ts --no-file-parallelism`
- `cd backend && pnpm exec vitest run tests/unit/conversation-erasure-migrations.test.ts` (the `228_conversation_erasure_*` lock discipline; deploy runbook in `docs-portal/content/operators/deployment.mdx`)
- `cd frontend && pnpm exec playwright test tests/e2e/conversation-erasure.spec.ts`

Related docs:

- [Deleting conversation data](../../docs-portal/content/operators/deleting-conversation-data.mdx)

## Routine Consent Withdrawal

Owns an operator's withdrawal of a visitor's routine consent on their request
(#1544, Article 7(3)). `ConsentWithdrawalService` (`modules/privacy/`) runs it
in one transaction over the `ConsentWithdrawalUnitOfWork` port: lock the
record, erase its covered `slot_keys` from the conversation's `routine_states`
row (locked whichever routine it holds) and read back the values erased, then
`withholdMessagesWithCopies` (`backend/src/shared/domain/messageWithholding.ts`):
withhold the messages whose `sensitiveSlotKeys` marker names one or whose text
contains an erased value (`matchableValueTexts` / `containsValueText` in
`shared/domain/sensitiveTranscript.ts`: strings of four characters or more,
case and whitespace aside; numbers, booleans and shorter strings by marker
only), with text to `[redacted]`, a `withheld` metadata marker, text-copying
metadata fields and facets dropped, and run every module's
`MessageCopyWithholder` for its copies of those messages and of the values;
mark the record withdrawn with the actor, and write `routine_consent.withdrawn`.
Withholders: the `chat.answer` / `chat.suspended` audit events of the turn, or
any whose strings state a value; the coverage assessment's request text, by
message or value; the inbound email's body and raw MIME, by message; the photos
the message carried; and the conversation's summary and title (cleared, with a
`conversation.summary_refresh` job queued). Privacy reads no routine: the
record names the slots it covered. A turn racing the withdrawal strips the
values from the state it saves (`stripWithdrawnSlots`) and, in the same
transaction, withholds its own visitor message and reply through the same
`withholdMessagesWithCopies` when they are marked with a withdrawn slot or state
a value its routine state held (`PostgresAssistantTurnPersistence`, bound to
`bindConsentMessageWithholding`). When a step fills a covered slot from the
visitor's earlier messages (the run trace's `earlierMessageSlotKeys`), the turn
marks the earlier visitor messages that state the value, or, for a value the
rule does not search for, those it read from before the routine started
(`sensitiveMessageMarks` in `chat/services/routines/sensitiveTurnMarker.ts`).
When a routine took the turn's visitor message as a field's value (a running
routine's step or a correction after it finished) and the reply answered
nothing, the same transaction marks the message `routineStepReply` and drops
its facet (`isRoutineStepReplyTurn` and `visitorMessageMarks` in
`chat/services/routines/visitorMessageMarks.ts`); Audience Pulse counts no such
message as a question. `backend/scripts/backfillRoutineStepReplies.sql` marks
chat history by the same rule from the `chat.answer` audit trail
(`tests/integration/chat/routine-step-reply-backfill.integration.test.ts`
holds the two to the same answers).
After commit the service publishes `conversation.turn_committed` so dashboard
lists re-read the conversation, and the routine consent telemetry logs
`routine_consent_withdrawn` and counts outcome `withdrawn`. The visitor's open
chat tail does not re-deliver a changed message; a reload shows the localized
withheld label (`publicChatWithheldMessageLabel`).
Ray and the operator MCP do not withdraw (`consentWithdrawalIsAPersons` in
`tests/unit/operatorCopilot/catalogCoverage.ts`).

Public surfaces and key files:

- `backend/src/modules/privacy/consentWithdrawal.ts` (use case and ports)
- `backend/src/shared/domain/messageWithholding.ts` (withheld marker, `MessageCopyWithholder` port, `withholdMessagesWithCopies`), `backend/src/shared/domain/sensitiveTranscript.ts` (the value-matching rule), `backend/src/shared/domain/routineConsentRecord.ts` (the record shape and the `RoutineConsentWithdrawn` report)
- `backend/src/app/composition/consentWithdrawal.ts` (withholder list, unit of work, service)
- `backend/src/db/repositories/consentWithdrawalRepository.ts` (record reads and lock, routine values, messages)
- `backend/src/app/http/routes/historyRoutes.ts` (`GET /api/v1/history/chat/{conversationId}/consents`, `workspace.history.read`; `POST /api/v1/history/chat/{conversationId}/consents/{recordId}/withdraw`, `workspace.history.delete`), `backend/src/app/http/openapi/paths/historyConsentPaths.ts`
- `backend/src/modules/chat/services/historyMessageFields.ts` (`withheld` on history messages)
- `frontend/components/dashboard/conversation-consents.tsx`, `frontend/lib/conversation-consents.ts` (the drawer's **Consents** panel and withheld message view)

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/privacy/consent-withdrawal-service.test.ts tests/unit/routines/consentTelemetry.test.ts tests/contract/history-consents.contract.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/consent-withdrawal.integration.test.ts --no-file-parallelism`
- `cd frontend && pnpm exec vitest run tests/unit/conversation-consents.test.ts && pnpm exec playwright test tests/e2e/consent-withdrawal.spec.ts`

Related docs:

- [Withdrawing a consent](../../docs-portal/content/guides/authoring-routines.mdx)

## Privacy Notice

Owns the operator's privacy notice (#1545): one line and a policy link per
language, shown before a visitor's first message, carried by an email
conversation's first reply, and handed to an embed-started call. Each notice
has a version derived from its language, line and link; a conversation records
the version its visitor was shown in `conversations.privacy_notice_version`
(migration `238_conversation_privacy_notice_version.sql`), which the
conversation's erasure removes with the row. It is a notice, not consent.

The agents module owns the notice and its rules; chat records a version a
client reports (only when the agent's notices carry it, on the turn that
creates the conversation); the email channel appends it at the send's
commitment; the voice channel only reads the version from the request.

Public surfaces and key files:

- `backend/src/modules/agents/privacyNotice.ts` (schema, normalization and version, `choosePrivacyNotice`, `isPrivacyNoticeVersionOf`)
- `backend/src/modules/chat/services/chatSessionPreparer.ts` (`acceptedPrivacyNoticeVersion`, the `privacy_notice_reports_total{outcome}` counter)
- `backend/src/app/http/routes/publicChatRouteSchemas.ts` (`privacyNoticeVersion` on the public chat message body)
- `frontend/lib/server/public-chat-message-body.ts` (the public chat relay's field list, typed over the generated `PublicChatRequest` so a field the backend accepts fails `tsc` until the relay carries it; `privacyNoticeVersion` and `signedIdentity` travel through it)
- `backend/src/modules/emailChannel/outbound/sendCommitment.ts` and `backend/src/app/composition/emailChannel/outbound.ts` (`EmailFirstReplyNoticeScope` and its Postgres binding)
- `backend/src/modules/voiceChannel/adapters/openaiCompletions/dialects.ts` (`privacyNoticeVersionFor`)
- `frontend/lib/privacy-notice.ts`, `frontend/components/chat/assistant-identity.tsx` (`PrivacyNoticeLine`), `frontend/components/dashboard/settings/privacy-notice-card.tsx`, `frontend/lib/anonymous-chat-context.tsx` (the version the first message reports)

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/agents/privacyNotice.test.ts tests/unit/chat-session-preparer-privacy-notice.test.ts tests/unit/email-channel/send-commitment.test.ts tests/contract/public-chat.contract.test.ts tests/contract/voice-privacy-notice.contract.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/conversation-repository.integration.test.ts tests/integration/email-send-idempotency.integration.test.ts --no-file-parallelism`
- `cd frontend && pnpm exec vitest run tests/unit/privacy-notice.test.ts && pnpm exec playwright test tests/e2e/privacy-notice.spec.ts`

Related docs:

- [Privacy notice settings copy](../settings-docs/general/privacy-notice.md)

## Conversation Retention

Owns how long conversation data is kept (#1541). A workspace's privacy settings
hold a conversation retention window in days (`workspaces.conversation_retention_days`,
7 to 3650, null keeps conversations until deleted); `PrivacySettingsService`
validates and audits a change (`workspace.privacy_settings.updated`), and setting
it takes `workspace.history.delete` as well as `workspace.settings.manage`.
`ConversationRetentionSweep` enforces it: for each workspace with a window it
erases conversations with no update and no message since the window through
`ConversationErasureService.eraseInactiveConversations`, the same erasers and
cascade as a requested erasure, one bounded batch per workspace per round, each
batch one transaction and one `conversation.retention.enforced` audit event. A
check that claims nothing spends its own budget, and each run starts with the
workspaces reached longest ago (`conversation_retention_swept_at`). Then
it runs each module's `ConversationDataRetentionRule`
(`backend/src/shared/domain/conversationDataRetention.ts`), a fixed window run
on its own schedule: expired summaries, expired or 90-day-abandoned routine
states (each still-open run they held closes as `abandoned` first, see Routines),
inbound mail's raw MIME after 30 days, and audit events past 365 days
by age alone across every workspace. Claims lock with `SKIP LOCKED`, so two
runs at once remove each row once. It knows the erasure port, the policy list
and the rules, and nothing about tables.

The sweep is a built-in periodic task (`conversation-retention`, every 15
minutes): the poll worker's interval loop, and on Cloud Run the
`/internal/tasks/periodic-tasks/:taskId/run` route a Cloud Scheduler job calls.
Each run logs `conversation_retention_swept` with counts per table and per
eraser owner, increments `radioso_retention_rows_removed_total{table}`,
`radioso_retention_rows_erased_total{owner}` and `radioso_retention_sweeps_total{outcome}`,
and runs inside a `privacy.retention_sweep` span. Terraform pins the windows that
outlast it: seven Cloud SQL backups, 30 days in the project's `_Default` log
bucket (or an environment's regional log bucket, `infra/terraform/foundation/logging.tf`),
and seven days of point-in-time recovery logs where a stack turns
recovery on (`db_point_in_time_recovery_enabled`, off by default, because turning
it on restarts the instance).

Public surfaces and key files:

- `backend/src/modules/privacy/conversationRetention.ts` (the sweep and its ports)
- `backend/src/modules/privacy/privacySettings.ts` (the setting, its range and audit)
- `backend/src/app/composition/conversationRetention.ts` (rule list, sweep, periodic task)
- `backend/src/db/repositories/workspacePrivacySettingsRepository.ts` (setting store and policy list)
- `backend/src/app/http/routes/settingsRoutes.ts` (`GET`/`PUT /api/v1/settings/privacy`)
- `backend/src/modules/operatorCopilot/tools/privacySettingProposals.ts` (`propose_privacy_setting`)
- `frontend/components/dashboard/settings/conversation-retention-card.tsx` (Settings → Workspace → Conversation retention)
- `infra/terraform/database.tf`, `infra/terraform/logging.tf`, `infra/terraform/scheduler.tf` (`conversation_retention`)

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/conversation-retention-sweep.test.ts tests/unit/privacy-settings-service.test.ts tests/unit/operatorCopilot/copilot-privacy-setting-proposals.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/conversation-retention.integration.test.ts --no-file-parallelism`
- `cd frontend && pnpm exec vitest run tests/unit/conversation-retention.test.ts`

Related docs:

- [Data retention](../../docs-portal/content/operators/data-retention.mdx)

## Workspace Time Zone

Owns the zone a turn reads "today" in (#1600), so "tomorrow" and "this weekend"
mean the visitor's day. `shared/domain/referenceTimeZone.ts` holds the one rule:
the visitor's IANA zone when their client reports a valid one, else the zone the
conversation last ran in (only a turn with no live visitor request names one),
else the workspace's (`workspaces.time_zone`, null for UTC), else UTC, validated
with `Intl` and never throwing. The website embed and hosted chat page send the
browser's zone as `pageContext.browserTimeZone`; the chat APIs, Ray's
`test_agent_turn` and `send_test_chat_message`, and Test Chat's message and
retry requests take `userTimeZone` (Test Chat's reaches the replay as the
visitor's zone). A visitor
message that arrives with a valid zone records it in its metadata
(`userMessageTurnMetadata`); a routine resumed by an approval click
(`ApprovalResumeTurn`) reads it back from the conversation's last visitor
message as the `conversation` source, and records the source on a
`reference-time-zone` trace stage. Document enrichment
(`DocumentProcessingService.processEnrichment`) reads the workspace zone to date
the document's creation, which the enrichment prompt anchors relative dates to. A chat turn resolves the zone once in the
session preparer and hands it to the planner, the turn interpreter, the
retrieval request, and the conversation engine as `referenceTimeZone`, which
rides on every `TurnContext` of the turn, so a routine's date slots
(`RoutineNextStepSelector`) and its retrieval steps read the same day; any other
retrieval run reads the workspace zone in `RetrievalPipelineService.interpret`,
and a turn without a zone reads UTC in the packages. Every "today" downstream is
`formatIsoDate`/`formatPromptDate` (`shared/domain/clock.ts`) in that zone. The
trace's context stage records `timeZoneSource` (`visitor`, `conversation`,
`workspace`, `default`), never the zone.

Public surfaces and key files:

- `backend/src/shared/domain/referenceTimeZone.ts`, `backend/src/shared/domain/clock.ts`
- `backend/src/modules/chat/services/turnReferenceTimeZone.ts` (a chat turn's zone, the zone a visitor's message records, the resume trace stage)
- `backend/src/modules/chat/services/approvalResumeTurn.ts` (the zone of a routine resumed by an approval click)
- `backend/src/modules/documents/services/documentProcessingService.ts` (the zone a document's enrichment anchors relative dates in)
- `packages/conversation-contract/index.d.ts` (`ReferenceTimeZone` on `TurnContext` and the engine inputs)
- `packages/conversation-defaults/src/localDate.ts` (a turn's local date for the routine selector and skill input resolver)
- `backend/src/modules/retrieval/domain/workspaceTimeZoneReader.ts` (the workspace-zone port chat and retrieval read; `WorkspaceTimeZoneSettingsRepository` implements it)
- `backend/src/modules/settings/services/timeZoneSettingsService.ts` (the setting, validation and audit)
- `backend/src/db/repositories/workspaceTimeZoneSettingsRepository.ts` (setting store)
- `backend/src/app/http/routes/settingsRoutes.ts` (`GET`/`PUT /api/v1/settings/time-zone`)
- `backend/src/modules/operatorCopilot/tools/timeZoneSettingProposals.ts` (`propose_time_zone_setting`)
- `frontend/lib/browser-time-zone.ts` (the browser's zone on public chat messages)
- `frontend/components/dashboard/settings/time-zone-card.tsx` (Settings → Workspace → Time zone)

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/shared/referenceTimeZone.test.ts tests/unit/retrieval/relativeDatesTimeZone.test.ts tests/unit/chat-session-preparer-time-zone.test.ts tests/unit/approval-resume-time-zone.test.ts tests/unit/document-processing-enrichment-time-zone.test.ts tests/unit/time-zone-settings-service.test.ts tests/contract/settings-time-zone.contract.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/workspace-time-zone.integration.test.ts --no-file-parallelism`
- `cd frontend && pnpm exec vitest run tests/unit/public-chat-browser-time-zone.test.ts tests/unit/time-zone-options.test.ts`

## Data Subject Requests

Owns finding one person across channels and exporting or erasing what Radioso
holds about them (#1542). `DataSubjectAccessService` (`modules/privacy/`) asks
every identity finder for a search's matches and returns them as candidate
identities without merging any; every later step (conversation list, export,
erase) takes the identities an operator confirmed. Lookup, export and erase
each record one `data_subject.looked_up` / `.exported` / `.erased` audit event
naming each identity kind by its record ids (a visitor id, email thread
conversations, Slack link rows), never by a key, with counts. Export and erase
refuse more than 200 conversations with `413`; a caller pages them with
`conversationIds`, each one the identities reach (`400` otherwise). A page of
an erasure erases only its conversations, never a visitor. Erasure runs the
conversation erasure per visitor and per remaining conversation, each with its
own audit event, and answers a partial run with a `500` carrying its receipt.
`routine_actions` exports only the action types
`modules/chat/services/actions/subjectActionValues.ts` projects to the
person's own values; a contact request exports its payload as queued.

The ports live in `backend/src/shared/domain/dataSubjectAccess.ts`. Each module
that keeps identities implements `DataSubjectIdentityFinder` (web visitors by
verified customer id in `db/repositories/visitorRepository.ts`, email senders in
`modules/emailChannel/persistence/emailDataSubjectAccess.ts`, Slack thread
starters in `modules/connectors/plugins/slack/slackPersistence.ts`, WhatsApp
numbers in `modules/connectors/plugins/whatsapp/whatsappNumbers.ts`, which also
exports `whatsapp_contacts` and, through `whatsappMessageExport.ts`'s projection of
the subject's own message, `whatsapp_messages`; a reach carries the
`channelPersonKeys` the context-value and WhatsApp exporters and
`ConversationErasure.eraseChannelPersons` key by, on one page of a paged request); a
finder may refuse a query or a key written as its kind but impossible
(`misreadQuery`, `400`); each module
that keeps data about the subject implements `DataSubjectDataExporter` for its
export section. Composition binds both to one read-only, repeatable-read
transaction. A table that names a conversation, session, visitor or message
needs an export section or a stated reason in the schema contract test.

Public surfaces and key files:

- `backend/src/modules/privacy/dataSubjectAccess.ts` (use case, export format version)
- `backend/src/shared/domain/dataSubjectAccess.ts` (finder and exporter ports)
- `backend/src/app/composition/dataSubjectAccess.ts` (finder and exporter lists, read unit of work)
- `backend/src/db/repositories/dataSubjectConversationRepository.ts` (conversation directory, `conversations` and `answer_feedback` sections)
- `backend/src/app/http/routes/privacyRoutes.ts` (`POST /api/v1/privacy/data-subjects/{lookup,conversations,export,erase}`; `workspace.history.delete`)

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/data-subject-access-service.test.ts tests/contract/privacy-data-subjects.contract.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/data-subject-access.integration.test.ts tests/integration/data-subject-export-coverage.integration.test.ts tests/integration/whatsapp-person-values.integration.test.ts --no-file-parallelism`
- `cd backend && pnpm exec vitest run tests/integration/whatsapp-turn.integration.test.ts` (real turns from Meta's webhook: the number is recorded before the first model call, and its digits are in no log line, metric, span, event, job or audit record)

Related docs:

- [Answering a data subject request](../../docs-portal/content/operators/data-subject-requests.mdx)

## Agent Revisions

Owns the mutable agent draft and immutable candidate/publication aggregate. A
successful authoring write advances the draft generation; only explicit
publication changes the revision used by new production conversations. Existing
agents receive a backfilled live baseline; new or imported agents remain private
until first publication.

Public surfaces and key files:

- `backend/src/modules/agents/README.md`
- `backend/src/modules/agents/agentRevision.ts`
- `backend/src/db/repositories/agentRevisionRepository.ts`
- `backend/src/app/http/routes/agentRevisionRoutes.ts`
- `backend/src/app/http/openapi/paths/agentsPaths.ts`
- `backend/tests/unit/agent-revision-service.test.ts`
- `backend/tests/integration/agent-revision-publication.integration.test.ts`

Private Test Chat and revision evals consume the agents module's narrow
revision-reader ports. They do not read mutable authoring rows directly. The
revision a test runs when none is named comes from
`AgentRevisionService.resolveDefaultTestRevision`, which test execution reaches
through its own `TestExecutionDefaultRevisionPort`.

## Agent Public Identity

Owns how an agent is named and reached from outside the workspace: the minted
`publicId`, the operator-authored `publicDescription`, the two switches that
publish the agent card and open credential-free access, and the per-agent walk-in
budget. Minting is lazy and idempotent — the id appears on the write that first
makes the agent reachable — and rotation is a revocation rather than a settings
save, which is why it has its own route and its own audit event.

The invariant that credential-free access requires a published card lives in
`validateAgentInput`, so every writer carries it. `publicId` is deliberately
absent from `agentInputFieldSchemas`, which is the allowed-field list for both
the PUT body and Ray's `propose_agent_setting`: the id is minted, never authored.

Public surfaces and key files:

- `backend/src/modules/agents/domain.ts` (`AgentPublicIdentity`, the invariant, `unpublishedAgentPublicIdentity`)
- `backend/src/modules/agents/services/agentPublicIdentity.ts` (`mintPublicId`, `ensurePublicIdMintedForInput`, `describePublicAccessChange`)
- `backend/src/app/http/routes/agentPublicIdentityRoutes.ts` (`POST /api/v1/agents/:agentId/public-id/rotate`)
- `backend/src/db/repositories/agentRepository.ts` (`findByPublicId`, the `agents.public_id` partial unique index)
- `frontend/components/dashboard/settings/walk-in-access-section.tsx` (Channels -> MCP, Open access)
- `backend/tests/unit/agents/agentPublicIdentity.test.ts`
- `backend/tests/integration/agent-public-identity.integration.test.ts`
- `frontend/tests/e2e/mcp-converse-channel.spec.ts`

Related docs:

- [MCP Client Setup](../mcp-client-setup.md)

## Agent Discovery Documents

Owns the three public documents a visiting agent reads before it connects: an
A2A Agent Card, an MCP server card, and a catalog entry. Each renderer is a pure
function of one `AgentPublicProfile` and carries the Zod schema that types it;
the OpenAPI layer registers those schemas rather than restating them, so the
published contract and the served document cannot drift. Tool descriptors arrive
through the routines module's published port as a type, so the module renders
what a descriptor says while routines, slots, and exposure rules stay behind it.

`AgentPublicProfilePort.load` answers null for every reason a caller is not
entitled to a document — unknown id, card switched off, agent unpublished, agent
deleted — which is how all four end in the same 404. It throws when
`PUBLIC_MCP_CONVERSE_URL` is unset, so a misconfigured deployment refuses to
publish a card instead of naming an endpoint that does not answer. An agent's
endpoint is that value plus `/a/{publicId}`, and the standalone MCP server
proxies the server card one segment past it.

Public surfaces and key files:

- `backend/src/modules/agentDiscovery/routes.ts` (`GET /.well-known/agent-card/{publicId}.json`, `/mcp/server-card/`, `/ai-catalog/`)
- `backend/src/modules/agentDiscovery/contracts/agentPublicProfile.ts` (`AgentPublicProfile`, `AgentPublicProfilePort`)
- `backend/src/modules/agentDiscovery/domain/` (`renderA2aAgentCard`, `renderMcpServerCard`, `renderAiCatalog`, `discoveryDocumentUrls`)
- `backend/src/app/composition/agentDiscovery.ts` (profile from the agent row, its published release, and `AgentToolCatalogPort`)
- `packages/radioso-mcp-server/src/http/resolveMcpRoute.ts` and `agentServerCard.ts` (`GET /mcp/a/{publicId}/server-card`)
- `packages/wordpress-companion/radioso-agent-card.php` (the site-level `.well-known` redirects)
- `frontend/lib/radioso-embed-launcher.js` (`<link rel="agent-card">` during bootstrap)
- `backend/tests/unit/agentDiscovery/`, `backend/tests/contract/agent-discovery.contract.test.ts`, `backend/tests/integration/agent-discovery.integration.test.ts`

Related docs:

- [MCP Client Setup](../mcp-client-setup.md)
- `docs-portal/content/guides/agent-converse.mdx`

## A2A Endpoint

Owns `POST /a2a/{publicId}`, the A2A v1.0 JSON-RPC binding a published agent's
card names. `SendMessage` runs the converse turn MCP's `ask` runs, on the `a2a`
source channel; `GetTask`, `ListTasks` and `CancelTask` read the tasks those turns
left. A context is one conversation: its id is the settings
`AgentConverseOpening`, sealed with the field encryption keys and re-verified on
every request, so nothing about a context is stored. A task is references and
state only (`a2a_tasks`), one open per conversation, decided by the precedence
table in `domain/taskState.ts` after a turn and, for rows 1 and 3, on a read past
the task's cursor. Task writes compare and set on a version. Sends are idempotent
on the caller's `messageId` through `a2a_message_receipts`.

The request is validated before anything is looked up; then the converse source
budget, the card's 404, the walk-in conversation budget MCP spends too, admission,
the per-caller budget keyed as MCP's, and the method. JSON-RPC errors answer HTTP
200 with a `google.rpc.ErrorInfo`; refused credentials, a missing agent, and spent
budgets answer at the HTTP level. A body that does not parse reaches the mount's
error handler (`ApplicationRouteMount.createErrorHandler`), which answers -32700.

Public surfaces and key files:

- `backend/src/modules/a2a/routes.ts` (the request pipeline, `a2aWalkInPublicId`, `createA2aBodyErrorHandler`)
- `backend/src/modules/a2a/services/` (`a2aService.ts`, `a2aAccess.ts`, `a2aSendMessage.ts`, `a2aTaskReads.ts`, `a2aTaskView.ts`, `a2aObserver.ts`, `transcriptReads.ts`)
- `backend/src/modules/a2a/domain/` (`taskState.ts` precedence table, `jsonRpc.ts`, `requestParams.ts`, `a2aErrors.ts`, `contextClaims.ts`, `taskWire.ts`, `turnMessages.ts`)
- `backend/src/modules/a2a/contracts/ports.ts` (`A2aTaskStore`, `A2aMessageReceiptStore`, `A2aTranscriptPort`, `A2aAgentDirectory`, `A2aContextSealer`)
- `backend/src/modules/a2a/infra/` (Kysely repositories, `contextSealer.ts`, retention rules and the `a2a_tasks` export section)
- `backend/src/app/composition/a2a.ts` and `a2aTranscript.ts` (the issuer for the `a2a` channel, the transcript and agent-directory adapters, the shared limits), `builtIn/a2aModule.ts` (the mount), `agentConverse.ts` (the converse service both MCP and A2A build)
- `backend/src/db/migrations/253_a2a_tasks.sql`
- `backend/tests/unit/a2a/`, `backend/tests/contract/a2a-binding.contract.test.ts`
- `backend/tests/integration/a2a-binding.integration.test.ts`, `a2a-tasks.integration.test.ts`, `a2a-task-store.integration.test.ts`, `a2a-tasks-postgres.integration.test.ts` (the flows on the Postgres stores), `a2a-sdk-client.integration.test.ts` (an off-the-shelf `@a2a-js/sdk` client)

Related docs:

- `backend/src/modules/a2a/README.md`
- `specs/1731-a2a-protocol-binding/spec.md`
- `docs-portal/content/guides/a2a-converse.mdx`
- `docs-portal/content/reference/a2a-converse-extension/v1.mdx`

## MCP Converse Sessions

Owns who is allowed to hold a converse session and for how long. A session names
its **origin** — a minted credential, or an agent's public id — and every request
re-checks that origin through one `AgentConverseOriginVerifier`. The HTTP
middleware and `AgentConverseSessionService.validate` never branch on which kind
it is; the two adapters in composition do, and each owns its own refusal codes
and its own audit trail.

Comparing the session's public id against the agent's current one is the whole
walk-in invalidation mechanism: rotating the id or closing the door refuses the
next request, with no session table to sweep. A credential-bound session resolves
its conversation through `agent_converse_session_mappings`, which keeps one
conversation across exchanges; a walk-in session mints a public session id and
persists nothing, because each walk-in exchange opens a fresh conversation.

Walk-in exchanges spend a per-source and a per-agent budget before the exchange
resolves anything about the agent, so a throttled caller and an agent that does
not exist are indistinguishable. Turns inside an open session spend the shared
agent-channel budgets, keyed by grant for a credential and by session for a
walk-in caller. `createWalkInConversationRateLimiter` takes the door (how a request
names its walk-in target, and the audit `surface`) and spends the same budget keys
for every door, so MCP and A2A walk-ins share one `walkInConversationsPerHour`.

A door whose caller holds its own context instead of a session token (A2A) uses
`AgentConversePrincipalIssuer` (`AgentConversePrincipalPort`, bound to one channel
in composition). `open` runs the same walk-in and grant checks as the exchange but
always opens a fresh conversation, a grant included, and returns the
`AgentConverseOpening` the door seals; `verify` re-admits it through the same
origin verifier on every call, and ends a walk-in opening at the walk-in session
lifetime. An opening continues only under the origin that opened it: a grant
opening needs the same grant presented again (resolved by its token, compared by
id), and a walk-in opening presented with a credential is `origin_mismatch`. Both
answer a typed refusal (`statusCode`, `code`) rather than throwing.

Public surfaces and key files:

- `backend/src/modules/settings/contracts/agentConverseSession.ts` (`AgentConverseOrigin`, `AgentConversePrincipal`, `AgentConverseChannel`, `AgentConverseOriginVerifier`, `AgentConverseWalkInIssuerPort`, `AgentConversePrincipalPort`)
- `backend/src/modules/settings/services/agentConverseSessionService.ts` and `converseExchangeOrigins.ts` (the two issue paths), `agentConversePrincipalIssuer.ts` (principals without a session token), `domain/agentConversePrincipal.ts`
- `backend/src/modules/settings/domain/publicChatSession.ts` (`issueConverseChatSession`, `verifyConverseChatSession`) and `converseGrantVersion.ts`
- `backend/src/app/composition/agentConverseOrigins.ts` (both verifier adapters, the walk-in issuer, the outcome observer)
- `backend/src/app/composition/converseVisitorIdentity.ts` (`signedIdentity` bound to the session rather than an origin)
- `backend/src/app/http/middleware/mcpConverseWalkInRateLimiter.ts` and `requireMcpConverseSession.ts`
- `backend/src/app/http/routes/mcpConverseRoutes.ts` (`POST /api/v1/mcp/converse/session` takes `launchToken` or `publicId`)
- `packages/radioso-mcp-server/src/http/walkInRoutes.ts` and `auth/authService.ts` (`/mcp/a/{publicId}`)
- `backend/tests/unit/settings/agentConverseOriginVerifier.test.ts`, `converseSessionPayload.test.ts`, `agentConversePrincipalIssuer.test.ts`, `backend/tests/unit/walk-in-conversation-rate-limiter.test.ts`
- `backend/tests/integration/walk-in-converse.integration.test.ts`, `mcp-converse-session-revalidation.integration.test.ts`

Related docs:

- [MCP Client Setup](../mcp-client-setup.md)
- `docs-portal/content/guides/publish-an-agent.mdx`

## Conversation Updates (agent resumption)

Owns how a caller that cannot sit in a chat reads a conversation forward after a
handoff. Two narrow ports: a **reader** that adapts the existing conversation tail
into `{ id, author, createdAt, text }` — `author` comes from the message's `source`,
because an operator's reply is stored with `role: "assistant"` — and a **waiter**
that resolves when there is a reason to re-query. The waiter is a race, not a
subscription: the conversation event bus, which relays events between instances
through Postgres, is raced against a jittered re-poll and the deadline. The bus
wakes the caller on an event or when it may have missed one; the re-poll is the
backstop. The wait holds no database connection.

Public entry points:

- `backend/src/modules/chat/contracts/conversationUpdates.ts` (both ports)
- `backend/src/modules/chat/services/conversationUpdateReader.ts` (adapts `chatHistoryService.tailConversation`)
- `backend/src/modules/chat/services/conversationUpdateWaiter.ts`
- `backend/src/app/composition/conversationUpdates.ts` (default wiring over `publicConversationEventBus`)
- `backend/src/app/composition/publicConversationEvents.ts` (the cross-instance bus: `modules/chat/services/crossInstancePublicConversationEventBus.ts` over `modules/chat/infra/postgresPublicConversationEventRelay.ts`)
- `backend/src/app/http/presenters/publicConversationEventsPresenter.ts` (the visitor's push stream, `GET /api/v1/public/chat/:token/events/:conversationId`: `ready`, `message.created`, and `end` with a `retry:` hint once the stream reaches `CHAT_BEHAVIOR.streaming.visitorEventStreamLifetimeMs`, inside the platform's request deadline); `frontend/lib/public-chat-event-stream.ts` reopens it after that delay while the chat is in view (the tab showing and, in the embed, the panel open; `createChatVisibility` takes the panel state `embedded-chat-frame.tsx` hears from the launcher), and when the visitor comes back to it
- `backend/src/app/http/routes/mcpConverseMessagesRoute.ts` (`GET /api/v1/mcp/converse/messages`)
- `packages/radioso-mcp-server/src/tools/conversationUpdatesTools.ts` (`get_conversation_updates`)
- `backend/tests/unit/chat/conversationUpdateReader.test.ts`, `conversationUpdateWaiter.test.ts`
- `backend/tests/integration/converse-messages.integration.test.ts`
- `backend/tests/integration/public-conversation-events.integration.test.ts` (two instances on one database)
- `backend/tests/unit/public-chat-event-stream-lifetime.test.ts`; `cd frontend && pnpm exec vitest run tests/unit/public-chat-event-stream.test.ts tests/unit/api-public-chat-events.test.ts`; the journey is `frontend/tests/e2e/visitor-event-stream-reconnect.spec.ts`

Related docs:

- [Human Takeover](../human-takeover.md)
- [MCP Client Setup](../mcp-client-setup.md)

## Realtime

Owns pushing workspace change notifications (document status, crawl progress,
conversation turns, HITL decisions, quality triage) to the dashboard over
Server-Sent Events: workspace interest subscriptions, admission control, and
the Postgres and Redis transports a change fans out through.

Public surfaces and key files:

- `backend/src/modules/realtime/domain/contracts.ts`
- `backend/src/modules/realtime/application/workspaceGateway.ts`
- `backend/src/modules/realtime/http/workspaceEventsRoutes.ts`, `ssePresenter.ts`
- `backend/src/app/composition/realtimeComposition.ts`, `realtimePublisherComposition.ts`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/realtime/workspace-gateway.test.ts tests/unit/realtime/sse-presenter.test.ts tests/unit/realtime/runtime.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/realtime/standalone-redis.integration.test.ts`

Related docs and specs:

- `specs/1042-scalable-realtime-updates/`

## Conversation Engine Contracts

Owns product-independent conversation runtime contracts: agents, input events,
directives, steering, skills, staged context, selection decisions, turn outcomes,
trace events, renderer outputs, streaming deltas/finals, clarification contracts,
and the `ConversationEngine` port. It also owns what a review turn hands its
host's channels: the unpublished `ReplyDraft` and the `ReviewTurnFacts` a
publication decision reads and a held reply keeps, whose code lists
(`REPLY_OUTCOMES`, `REPLY_GROUNDINGS`, `REPLY_COVERAGES`) are the package's
only runtime values, in `index.js`. Chat, `@radioso/connector-api`, handoff,
the held-reply OpenAPI schema and Ray's `held_replies` tool all type against them.

Should not own Radioso product behavior. It must not import backend modules,
database repositories, HTTP types, retrieval internals, workspace/auth modules,
or frontend presenters. Radioso-specific chat, retrieval, persistence, billing,
and dashboard settings adapt into these contracts at composition time.

Public surfaces and contracts:

- `packages/conversation-contract/index.d.ts`
- `packages/conversation-contract/modelGateway.d.ts` (the model port a host implements: request, completion with its stop reason, and `ConversationModelGateway`; re-exported from `index.d.ts`)
- `packages/conversation-contract/routineGraph.d.ts` (the authored routine graph: steps, transitions, guards, slots, and ending kinds; re-exported from `index.d.ts`)
- `packages/conversation-contract/routineTrace.d.ts` (the routine sub-trace: per-step entries, captured and replaced slot keys, opt-in slot values; re-exported from `index.d.ts`)
- `packages/conversation-contract/renderableTurn.d.ts` (`RenderableTurn`, `PendingRenderableTurn`, `DirectiveAdherenceEntry`) and `replyBlocks.d.ts` (`ReplyBlock`, the `item_list` kind and its item, image and action primitives a turn's `blocks` carry); both re-exported from `index.d.ts`
- `packages/conversation-contract/routineConsent.d.ts` (a routine's consents before a sensitive slot, #1544: the compiled `RoutineConsent`, the `ConversationRoutineConsentPort` a host asks and reads them through, and the `RoutineConsentEvent`s a turn reports in `RoutineHostEffects.consentEvents`; re-exported from `index.d.ts`)
- `packages/conversation-contract/routineReentry.d.ts` (whether a routine that already ended starts again: `ConversationRoutineReentryGate`; re-exported from `index.d.ts`)
- `packages/conversation-contract/skillOutcome.d.ts` (what a skill reports when it runs: `SkillOutcome`, its status, control and error; re-exported from `index.d.ts`)
- `packages/conversation-contract/index.js` (runtime values of the `declare const` code lists; change the two together)

Useful searches:

- `rg "ConversationEngine|ProcessTurnInput|ProcessTurnStreamInput|TurnOutcome|SelectionDecision|Clarification" packages/conversation-contract backend/src`
- `rg "@radioso/conversation-contract" .`

Focused checks:

- `pnpm --filter @radioso/conversation-contract run typecheck`

Related docs and specs:

- `specs/068-capability-neutral-turn-spine/`
- Issue `#482`

## Conversation Engine Runtime

Owns the product-independent turn loop implementation over the conversation
contracts: load history, match directives, select skills, dispatch skills, merge
steering, resolve or ask clarification, compose or stream the response, append
events, and return a unified trace.

Should not own Radioso product behavior. It may depend on
`@radioso/conversation-contract`, but it must not import backend modules,
retrieval internals, database repositories, HTTP types, workspace/auth modules,
frontend presenters, or other Radioso implementation packages.

Public surfaces and contracts:

- `packages/conversation-engine/src/index.ts`
- `packages/conversation-engine/src/clarification.ts` (generic decision,
  pending-resolution helper, and trace-stage builder; no routine or retrieval
  payload interpretation)

Primary internals:

- `packages/conversation-engine/src/coverageVerdictSink.ts` (the compose-time
  port a retrieval-style skill calls to hand the engine its parsed answer-head
  coverage verdict: directive applicability from the head, coverage routine
  candidate evaluation and ranked activation, and reaction recording all run
  from here, returning `proceed` or `yield_turn` — #1260)
- `packages/conversation-engine/src/skillFallback.ts` (the skill a selection's
  `fallbackSkillName` dispatches when the selected skill fails, and
  the dispatch stage's `failureReason` and `fallbackFor` outputs)

Useful searches:

- `rg "DefaultConversationEngine|createConversationEngine|processTurn|processTurnStream|clarification" packages/conversation-engine backend/src`
- `rg "@radioso/conversation-engine" .`

Focused checks:

- `pnpm --filter @radioso/conversation-engine run typecheck`
- `pnpm --filter @radioso/conversation-engine run test`
- `cd backend && pnpm test -- tests/unit/runtime-startup.test.ts tests/unit/runtime-config.test.ts`

Related docs and specs:

- `specs/068-capability-neutral-turn-spine/`
- `specs/1260-coverage-verdict-in-answer-head/`
- Issue `#482`

## Documents And Ingestion

Owns document records, source content, upload/import orchestration, storage
ports, processing jobs, worker execution, and search history support.

Should not own retrieval ranking policy, assistant persona, or frontend
presentation rules.

Public surfaces and contracts:

- `backend/src/modules/documents/README.md`
- `backend/src/modules/documents/contracts/`
- `backend/src/modules/documents/composition.ts`
- `backend/src/modules/documents/historySupport.ts`

Primary internals:

- `backend/src/modules/documents/services/documentIngestionService.ts`
- `backend/src/modules/documents/services/documentProcessingService.ts`
- `backend/src/modules/documents/services/documentProcessingWorker.ts`
- `backend/src/modules/documents/services/documentJobMessage.ts`
- `backend/src/modules/documents/infra/`
- `backend/src/modules/documents/infra/documentImageRepository.ts` — the
  `document_images` rows (a document's stored pictures, primary or anchored to a
  chunk): recorded by ingestion, filled by capture, read for an answer's evidence
  (with how many documents carry each picture in the same role) and for the public image route
- A document's detail lists its images (`DocumentImageListing`, each stored one with
  the public image route's addresses, a PDF picture's page, and whether the banner rule
  makes it site-wide, wired by `addressedDocumentImageListing`); the dashboard shows them in
  `frontend/components/dashboard/documents/document-images-list.tsx`
- A document's detail views (brief under "Detail Views" in the module README):
  `services/documentViewService.ts` (the uploaded file, named on the detail as `original`
  by `domain/storedDocumentFile.ts`, and the stored text in sections), routes
  `GET /api/v1/document/:documentId/original` (headers in
  `backend/src/app/http/routes/documentOriginalDownload.ts`) and `.../reading`, OpenAPI in
  `backend/src/app/http/openapi/paths/documentViewPaths.ts`; the pure reading builder
  `domain/documentReading.ts` reads the page and figure markers through
  `domain/pageReading/figureMarkers.ts`. Tests: `tests/unit/documents/document-reading.test.ts`,
  `tests/unit/document-original-download.test.ts`,
  `tests/contract/document-views.contract.test.ts`
- Document images (brief under "Document Images" in the module README):
  `domain/documentImageCandidates.ts` (which candidates a document keeps, placed
  in its stored text, and `imageLimitWalk`/`imageLimitPlaces`, the 50-picture walk capture, the
  listing's `over_limit` and the queue all share),
  `services/documentImageCaptureQueue.ts` (records them,
  queues the `images` follow-up job, gives a new upload revision's skipped
  pictures a fresh chance, and, at worker start and every ten minutes, queues capture
  again for uploads with pictures still to capture, `requeueAwaitingUploads`), `services/documentImageCaptureService.ts`
  (the job: fetch, re-encode, store, anchor, an upload's `continue` after a run that
  settled a picture or `retry` within the job's three attempts, and the sweep of
  released images),
  `services/uploadedFileImages.ts` (an uploaded DOCX, PDF or Markdown file's pictures,
  read from the stored upload, holding the bytes of at most 32 MB of unsettled ones per
  run, and recorded under `embedded:<sha256>` keys or their linked address), `infra/documentImageCodec.ts`; wired by
  `backend/src/app/composition/documentImageCapture.ts`
- PDF page reading (brief under "PDF Page Reading" in the module README):
  `services/documentPageReadingStage.ts` (the stage between parse and chunk;
  `services/pageImagesInFlight.ts` gives pages their drawing turns and holds a page back while the reads
  in flight hold 8 MiB of images or more),
  `domain/pageReading/` (selection and plan, merge, figure markers and spans, `chunkFigureKeys.ts`, `chunkFigureOpening.ts`, store port,
  report), `infra/documentPageReadingRepository.ts` (`document_page_readings`),
  `shared/domain/documentPageReading.ts` (the `DocumentPageReader` port),
  `shared/infra/llm/modelDocumentPageReader.ts` with
  `backend/prompts/ingestion/document-page-reading.md`; wired by
  `backend/src/app/composition/documentPageReading.ts`; a run that runs out of
  budget requeues its job through `requeueToContinue` in
  `db/repositories/documentProcessingJobOutcomes.ts`. Tests:
  `tests/unit/documents/document-page-reading-stage.test.ts`,
  `document-page-reading-merge.test.ts`, `tests/unit/document-parser-pages.test.ts`,
  `tests/unit/model-document-page-reader.test.ts`,
  `tests/integration/document-page-reading.integration.test.ts`; memory:
  `pnpm run measure:page-reading-memory` (`scripts/measurePageReadingMemory.ts`,
  `scripts/pageReadingMemoryPhase.mjs`, the manual in
  `tests/support/figureHeavyPdf.ts`; "Measuring Memory" in the module README)
- `packages/document-parser/` — `parseDocument` for text; `readPdfPages` (per-page
  text layer, text runs, embedded pictures with sha256 key, box and text offset, and
  each ruled table's grid box: `parsers/pdfPages.js`, `pdfPageWalk.js`,
  `pdfRuledTables.js`); `openPdfPageRenderer` (pdfjs-dist with @napi-rs/canvas, a PNG
  or a JPEG past 3.5 MB, one page held open at a time through `withPage`:
  `parsers/pdfRender.js`); and `extractDocumentImages`
  for the pictures a file carries: `parsers/docxImages.js` (mammoth's document tree:
  `word/media` through each drawing's relationship, alt text, Word-styled captions),
  `parsers/pdfImages.js` (pdf.js from `pdf-parse`: decoded image XObjects as PNG, each
  naming the page it is first painted on,
  through `parsers/pngEncode.js`, which deflates a batch of rows at a time and joins
  the bytes only for a picture that is held, bounded by a pixel cap, a count and a time budget,
  each placed among its page's text by `parsers/pdfPicturePlacement.js` from the
  painted box and the text runs' positions; it lists every page first, then reads again
  only the pages of the pictures it holds, so a picture painted on many pages never
  spends the byte budget),
  `parsers/markdownImages.js` (`![alt](https://…)`); each embedded picture is keyed by
  its sha256, its bytes held only within the byte budget (the first one still wanted
  whatever its size) and never for a key the caller passes in `knownImages`
  (`parsers/heldImageBytes.js`); offsets index the text
  `normalizeText.js` produces for both
- `backend/src/db/repositories/documentProcessingJobRepository.ts`
  (`ensureFollowUpJob` for the `enrich` and `images` follow-ups) and
  `documentProcessingJobRows.ts` (job kinds, row mapping)

Useful searches:

- `rg "DocumentJob|document job|available_at" backend/src backend/tests specs docs`
- `rg "documentProcessing|documentIngestion|DocumentStorage" backend/src`
- `rg "externalDocumentId|source" backend/src/modules/documents backend/src/app/http/routes`

Focused checks:

- `cd backend && pnpm test -- tests/unit/document-ingestion.test.ts tests/unit/document-processing-worker-runtime.test.ts tests/unit/document-import-service.test.ts`
- `cd backend && pnpm exec vitest run tests/unit/documents tests/unit/retrieval/evidenceImageAttacher.test.ts` for document images and the site-banner rule
- `cd backend && pnpm exec vitest run tests/unit/document-parser-images.test.ts` for the parser's picture readers (fixtures built by `tests/support/documentFileFixtures.ts`)
- `cd backend && pnpm run test:integration`

Related docs and specs:

- [Document Processing Lifecycle](../../docs-portal/content/architecture/document-processing-lifecycle.mdx)
- [Website Crawler Provider](../website-crawler.md)
- `specs/012-async-document-processing/`
- `specs/055-message-queue-support/`
- `specs/024-ingestion-settings/`

## Document Types

Owns the catalog of built-in and operator-defined document types: per-type
field schemas, the dated-field keys retrieval's temporal lookup depends on, and
the prompt rendering of the catalog for skill and routine authoring.

Public surfaces and key files:

- `backend/src/modules/documentTypes/public.ts`
- `backend/src/modules/documentTypes/contracts/documentTypeCatalog.ts`
- `backend/src/modules/documentTypes/domain/builtInDocumentTypes.ts`,
  `documentTypeCatalogPrompt.ts`, `documentTypeCatalogValidation.ts`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/documentTypes/document-type-catalog-prompt.test.ts tests/unit/documentTypes/document-type-catalog-validation.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/document-type-catalog-repository.integration.test.ts`

## Website Crawler

Owns crawling and publishing a workspace's own website into documents: crawl
job dispatch and queueing, same-origin URL policy, and the document-ingestion
port a crawled page is published through. The crawl implementation itself
lives in `@radioso/crawler`; this module provides the Radioso-specific
provider, job lifecycle, and copilot-facing crawl proposals.

A crawled page also names its images by address
(`packages/crawler/src/transport/htmlImageExtraction.ts`): the page's own
picture from `og:image`, `twitter:image` or JSON-LD, and every `<img>` that the
text extraction keeps as main content, with its alt text, its figure's caption
and its offset in the page text. The provider passes them to ingestion as
document image candidates; the documents module fetches and stores them.

A source runs one crawl at a time: `WebsiteCrawlJobRepository.createForSource`
holds the source row's lock and returns the source's queued or processing crawl
instead of inserting a second, and every path that crawls an existing source
(recrawl, scheduled recrawl, a new crawl of the same URL) goes through it. A job
records its `crawl_trigger` (`manual` or `scheduled`).

Scheduled recrawl (migration `272_scheduled_website_recrawl.sql`): a website
source's `recrawl_cadence` (`off`, `monthly`, `weekly`, `daily`) and `next_recrawl_at` live
on `document_sources`. `recrawlSchedule.ts` is the pure cadence arithmetic and
plan clamp, with the `RecrawlPlanPort` the plan's ceiling arrives through;
`recrawlScheduleService.ts` sets a cadence (`PUT
/api/v1/document/sources/:sourceId/recrawl-cadence`, refusing a cadence over the
plan with `403 recrawl_cadence_not_in_plan`); `recrawlSweep.ts` claims due
sources (`db/repositories/websiteRecrawlRepository.ts`, `FOR UPDATE SKIP
LOCKED`) and queues their recrawls through the documents module's
`DocumentSourceRecrawlService`; `app/composition/websiteRecrawl.ts` wires it as
the `website-recrawl` periodic task. A crawl removes missing pages only when
`crawlSawWholeSite` (`missingPages.ts`) says it saw the whole site: the last
slice's provider reported `frontierExhausted` (`crawlSiteStream` in
`packages/crawler/src/transport/crawler.ts` returns it), no slice dropped a link
at a limit (the checkpoint's sticky `linksDroppedAtLimit`) or failed to read
`robots.txt` or a sitemap (sticky `sitemapUnread`), no page failed, and the
checkpoint's lists were not cut. Then `reconcileMissingPages` asks the worker
whether the job is still the source's newest
(`WebsiteCrawlJobRepository.isNewestForSource`). The pages it did not find are
the source's pages published under this site's external-id prefix
(`websiteExternalDocumentIdPrefix` in `pageUrls.ts`) before the job started,
less the ones the operator kept. Whatever started the crawl, it holds them when
they are more than a fifth of the source's pages other than kept ones
(`missingPageRemoval.ts`) in
`website_source_missing_pages` (`db/repositories/websiteMissingPageRepository.ts`).
Otherwise it asks the site about each one first (`missingPageVerification.ts`:
the `WebsitePageProbe` port, the pure `judgePageAnswer` and
`decideVerifiedRemoval`, at most `MAX_VERIFIED_MISSING_PAGES` per crawl) and
removes exactly the ones the site says are gone
(`DocumentRepository.deleteMissingSourcePages`). The probe is
`createRadiosoWebsitePageProbe` in `radiosoCrawlerProvider.ts` over
`probePages` (`packages/crawler/src/transport/pageProbe.ts`), the crawler's own
guarded fetch, wired into the crawl worker in
`app/server/builders/documentsRetrieval.ts`;
`heldPagesService.ts` removes the pages still held (`DocumentRepository.deleteHeldSourcePages`)
or keeps them (`POST .../held-pages/remove|keep`). The plan's ceiling
is the catalog's `fastestRecrawlCadence`, read by the EE usage limit service's
`getFastestRecrawlCadence`. A crawl a URL starts takes optional `seedUrls`
(`seedUrls.ts`, written into its first checkpoint) and an optional `reserveDocuments`,
and is capped at the plan's remaining documents less that reserve (`planCap.ts`; the
source keeps the limit it was given; the account's stored documents come from the registered
`DocumentCapacityReadPort`, the source's from
`DocumentSourceRepository.countDocumentsBySource`, joined in
`app/composition/websiteCrawlAllowance.ts`), which the job and its result report
as `limitedByPlan`; a plan refusal mid-crawl ends the crawl the same way.
`WebsiteCrawlJobService.registerSource` registers a site's document source without
crawling it: a source the workspace already has comes back untouched, and a new one
is refused before it is created when the plan has no room past the reserve.
`enqueueOnSavedSettings` starts a crawl on the limit and policy a site's source saved
and writes nothing to the source; its seeds and reserve shape that run only.
Onboarding starts its crawls through it, while `enqueue` saves the limit and policy
its caller asks for.
`createRadiosoSiteUrlDiscovery` in `radiosoCrawlerProvider.ts` over
`packages/crawler/src/transport/discoverSiteUrls.ts` lists a site's candidate
pages without crawling it. The dashboard's controls are
`frontend/components/dashboard/documents/source-recrawl-controls.tsx`; Ray's
tool is `set_recrawl_cadence` in `operatorCopilot/tools/documents.ts`.

Public surfaces and key files:

- `backend/src/modules/websiteCrawler/public.ts`
- `backend/src/modules/websiteCrawler/service.ts`
- `backend/src/modules/websiteCrawler/jobService.ts`, `jobDispatcher.ts`, `jobQueue.ts`
- `backend/src/modules/websiteCrawler/radiosoCrawlerProvider.ts` (`toWebsiteCrawlPage`, `createRadiosoWebsitePageProbe`)
- `backend/src/modules/websiteCrawler/routes.ts`
- `backend/src/modules/websiteCrawler/recrawlSchedule.ts`, `recrawlScheduleService.ts`, `recrawlSweep.ts`, `missingPages.ts`, `missingPageRemoval.ts`, `missingPageVerification.ts`, `heldPagesService.ts`
- `backend/src/modules/websiteCrawler/seedUrls.ts`, `planCap.ts`
- `backend/src/app/composition/websiteRecrawl.ts`, `websiteCrawlAllowance.ts`
- `packages/crawler/src/transport/htmlImageExtraction.ts`
- `packages/crawler/src/transport/pageProbe.ts`
- `packages/crawler/src/transport/discoverSiteUrls.ts`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/website-crawler-ingestion-port.test.ts tests/unit/amqp-website-crawl-job-queue.test.ts`
- `cd backend && pnpm exec vitest run tests/unit/websiteCrawler tests/unit/app-composition/website-recrawl-composition.test.ts tests/contract/website-recrawl.contract.test.ts`
- `cd packages/crawler && pnpm exec vitest run tests/unit/htmlImageExtraction.test.ts tests/unit/crawlFrontier.test.ts tests/unit/pageProbe.test.ts tests/unit/discoverSiteUrls.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/website-crawl-job-repository.integration.test.ts tests/integration/website-crawl-seed-plan-cap.integration.test.ts tests/integration/website-recrawl-repositories.integration.test.ts tests/integration/website-recrawl-held-pages.integration.test.ts tests/integration/website-recrawl-multi-slice.integration.test.ts`
- `cd frontend && PLAYWRIGHT_SERVER_MODE=development pnpm exec playwright test tests/e2e/source-recrawl.spec.ts`

Related docs:

- [Website Crawler Provider](../website-crawler.md)

## Retrieval

Owns query interpretation, lexical and vector candidate retrieval, metadata
scoring, reranking, context selection, prompt context assembly, diagnostics, and
retrieval answer services. Retrieval behavior is resolved from system defaults
and per-agent `retrieval.answer` skill settings; workspace settings do not own
retrieval configuration.

Should not own assistant persona, chat session behavior, HTTP request shape, or
document processing.

Public surfaces and contracts:

- `backend/src/modules/retrieval/README.md`
- `backend/src/modules/retrieval/public.ts`
- `backend/src/modules/retrieval/composition.ts`
- `backend/src/modules/retrieval/domain/`
- `backend/src/app/composition/retrievalDefaultsProvider.ts`
- `backend/src/app/composition/agentRetrievalScope.ts`

Primary internals:

- `backend/src/modules/retrieval/services/retrievalPipelineService.ts`
- `backend/src/modules/retrieval/services/retrievalPipelineStages.ts`
- `backend/src/modules/retrieval/services/senseGroupingService.ts` (conversational
  retrieval sense candidates and document-scope payload helpers)
- `backend/src/modules/retrieval/services/agenticRetrievalPipelineService.ts`
- `backend/src/modules/retrieval/services/agenticRetrievalRunner.ts`
- `backend/src/modules/retrieval/services/agenticTools/`
- `backend/src/modules/retrieval/services/retrievalSearchService.ts`
- `backend/src/modules/retrieval/services/retrievalAnswerService.ts`
- `backend/src/modules/retrieval/services/evidenceImageAttacher.ts` over the pure
  `domain/evidenceImages.ts` (#1763: the stored images each evidence item of an
  answer carries, read once per turn through the documents' image reader)
- `backend/src/modules/retrieval/infra/pgVectorAdapter.ts` (canonical
  `chunk_embeddings` candidate search)
- `backend/src/modules/retrieval/infra/chunkEmbeddingVectorIndex.ts` (per-width
  HNSW index rule, shared by the index DDL and the query's `ORDER BY`)
- `backend/src/modules/retrieval/infra/lexicalSearch.ts` (all-terms search under
  `lexicalAllTermsTimeoutMs`, then the some-terms pass planned by
  `domain/lexicalSomeTermsMatch.ts`);
  `domain/lexicalQueryPlan.ts` splits a lexical query's top-level `OR` into
  alternatives and marks one whose terms are part of a sibling's as its
  relaxation, and `domain/lexicalRelaxation.ts` counts a relaxation's hits as
  part matches unless a heading of the chunk names the item
- Chunking, run by the documents worker: `domain/chunking/` (the fixed-window
  strategy splits at sentence and word boundaries itself, in
  `textBoundaryWindows.ts`, then `tableAwareWindows.ts` keeps each Markdown
  table (found by `markdownTables.ts`) whole or splits it between rows with its
  header repeated; recursive and semantic go through
  `infra/chonkieChunkingProvider.ts`) and `domain/documentAttributes.ts` (the
  front matter or leading `Label: value` block a document opens with, stamped on
  every chunk's metadata as `documentAttributes` and rendered by
  `services/searchTextRenderer.ts` after the chunk's text in search text and on
  the answer prompt's bounded `Attributes:` line, which
  `services/promptContextSelectorService.ts` charges to the passage)

Operator scripts:

- `backend/scripts/backfillEmbeddingCoverage.ts` queues embedding work for
  workspaces with missing chunks. Coverage counts come from
  `getWorkspaceCanonicalEmbeddingCoverage` in
  `backend/src/db/repositories/documentProcessingJobRepository.ts`, which scopes
  coverage to the active embedding space while the gap report the backfill reads also
  targets a pending one — during a model transition the two disagree on purpose. See
  [Embedding Coverage](../embedding-coverage.md).

Canonical vector storage:

- Chunk vectors are written to `chunk_embeddings` alone, keyed by workspace, chunk,
  and embedding space. The table supports multiple embedding widths, and
  `PgVectorAdapter` uses its per-width HNSW indexes when available, with a
  transaction-scoped high-recall search breadth for filtered candidate queries.
- Vectors only compare within one embedding space. `PostgresSenseEmbeddingReader`
  reads the active space and current document revision, returning only vectors that
  meet both conditions, and disables grouping rather than mixing spaces.

Useful searches:

- `rg "RetrievalPipeline|retrievalPipeline|RetrievalStage|documentScope|SenseGrouping" backend/src backend/tests`
- `rg "AgenticRetrieval|agentic|pipelineMode|RetrievalDefaultsProvider|skillSettings" backend/src/modules/retrieval backend/src/app/composition backend/tests`
- `rg "queryRewrite|rerank|metadataRule|lexical" backend/src/modules/retrieval`
- `rg "from ['\\\"]\\.\\./retrieval|modules/retrieval" backend/src`

Focused checks:

- `cd backend && pnpm test -- tests/unit/retrieval-pipeline-stages.test.ts tests/unit/retrieval-shape-resolver.test.ts tests/unit/hybrid-retrieval-search.test.ts`
- `cd backend && pnpm test -- tests/unit/sense-grouping-service.test.ts tests/unit/retrieval-sense-clarification.test.ts`
- `cd backend && pnpm test -- tests/unit/agentic-retrieval-runner.test.ts tests/unit/agentic-retrieval-pipeline-service.test.ts tests/unit/agentic-tools.test.ts tests/unit/agentic-activity-trace-builder.test.ts tests/unit/query-rewrite-port.test.ts tests/unit/retrieval-context-stage-override.test.ts`
- `cd backend && pnpm exec vitest run tests/unit/text-boundary-windows.test.ts tests/unit/document-attributes.test.ts tests/unit/document-attributes-retrieval-text.test.ts tests/unit/chunking-provider.test.ts` for chunk boundaries and per-chunk document attributes; `tests/integration/document-attributes-retrieval.integration.test.ts` runs them through the worker and lexical search on Postgres
- `cd backend && pnpm run test:integration`

Related docs and specs:

- [Vector Search Indexing](./vector-search-indexing.md)
- [Embedding Coverage](../embedding-coverage.md)
- [Retrieval Pipeline](../../docs-portal/content/architecture/retrieval-pipeline.mdx)
- [Agents and Skills](../../docs-portal/content/api/agents-and-skills.mdx)
- `specs/058-retrieval-module-boundaries/`
- `specs/060-retrieval-strategy-diagnostics/`
- `specs/009-hybrid-retrieval/`
- `specs/032-split-rewrite-queries/`
- `specs/065-agent-runtime-and-agentic-retrieval/`

## Embedding Profiles

Owns immutable embedding-space identity and a workspace's transitions between
spaces: model compatibility, dimensions, canonical vector versions, rebuild
fencing, and promotion readiness. It also owns shared embedding generation and
the purpose-specific ports (`QueryEmbeddingPort`, `DocumentEmbeddingPort`,
`ClusteringEmbeddingPort`) that keep retrieval and documents from becoming
accidental general embedding APIs.

Public surfaces and key files:

- `backend/src/modules/embeddingProfiles/README.md`
- `backend/src/modules/embeddingProfiles/public.ts`
- `backend/src/modules/embeddingProfiles/services/`
- `backend/src/modules/embeddingProfiles/domain/`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/embeddingProfiles/embeddingTransitionCoordinator.test.ts tests/unit/embeddingProfiles/embeddingProfileReadinessService.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/embedding-profile-repositories.integration.test.ts tests/integration/vector-index-readiness.integration.test.ts`

Related docs:

- [Embedding Coverage](../embedding-coverage.md)

## Chat And Assistant

Owns assistant chat orchestration, turn routing, session preparation, history
presentation, chat streaming contracts, suggestions, citations, skill intake,
and answer presentation.

Should not own retrieval ranking, document persistence, provider registration
details, or hard-coded user-facing assistant responses.

Public surfaces and contracts:

- `backend/src/modules/chat/README.md`
- `backend/src/modules/chat/contracts/`
- `backend/src/modules/chat/composition.ts`
- `backend/src/modules/chat/llmAdapters.ts`
- `backend/src/modules/chat/retrievalSupport.ts`

Primary internals:

- `backend/src/modules/chat/services/assistantChatService.ts`
- `backend/src/modules/chat/services/chatService.ts`
- `backend/src/modules/chat/services/chatSessionPreparer.ts`
- `backend/src/modules/chat/services/turnRouter.ts`
- `backend/src/modules/chat/services/chatTurnLifecycle.ts`
- `backend/src/modules/chat/services/clarification/` (host adapter for pending
  clarification resolution, deferred commit, and metrics)
- `backend/src/modules/chat/services/directTurnSkill.ts`
- `backend/src/modules/chat/services/skillResultTurnRenderer.ts` (the agent
  writes the reply from a directive-bound skill's result;
  `prompts/chat/skill-result-answer.md`)
- `backend/src/modules/chat/services/turnPlanService.ts` and
  `turnPlanCoordinator.ts` (fused turn planning), with `turnPlanWireFormat.ts`
  (the planner's strict response schema) and `turnPlanQuickReply.ts`
  (when the direct answer is the planner's own quick reply)
- `backend/src/modules/chat/services/groundedAnswerPromptComposer.ts`
- `backend/src/modules/chat/services/replyBlocks/` and `contracts/replyBlocks.ts`
  (#1763: offered only to an agent with `replyCardsEnabled`; the turn's image ledger,
  the `present` field ahead of `answer`, building a reply block from the picked handles,
  and presenting stored image ids as URLs),
  wired by `backend/src/app/composition/replyBlocks.ts`; the golden prompt and
  schema of a turn without them are in `backend/tests/fixtures/reply-blocks/`.
  Cards from a skill's result: `toolRecords.ts` (records and JSON Pointers),
  `recordPresentHead.ts`, `recordBlockBuilder.ts`, `skillResultCardsGate.ts` (the
  one gate for skill-result cards), `skillResultReplyBlocks.ts` (the offer) and `presentReplyEnvelope.ts` (the `{present, answer}` envelope
  `assistantReplyComposer.ts` asks for); their pictures are copied by
  `backend/src/modules/toolImages/` (module brief in its `README.md`; rows,
  capture job, on-demand lookup, eraser and sweep), wired by
  `backend/src/app/composition/toolImages.ts`. Focused checks:
  `cd backend && pnpm exec vitest run tests/unit/chat/replyBlocks tests/unit/toolImages tests/unit/eval-suite/tool-card-cases.test.ts tests/contract/skill-result-reply-blocks.contract.test.ts`,
  and `tests/integration/tool-result-cards.integration.test.ts` on the disposable
  integration database. A routine step that shows a skill step's results
  (`present`, slot type `item`): `services/routines/routinePresentingStepRenderer.ts`
  (chosen ahead of the grounded step renderer), the binding's selection and origin
  in `recordBlockBuilder.ts`, the pick read in `itemSelection.ts`
  (`routineItemSelectionOf`), the binding's rules in
  `backend/src/modules/routines/presentBindingValidation.ts`, and the engine's side
  in `packages/conversation-engine/src/itemSelection.ts`. Focused checks:
  `tests/unit/chat/replyBlocks/routine-presenting-step.test.ts`,
  `tests/unit/routines/present-binding-validation.test.ts`,
  `tests/contract/routine-present-binding.contract.test.ts`,
  `tests/integration/routine-present-select.integration.test.ts` (host, engine and
  Postgres), the `routine-property-flow` eval case
  (`tests/fixtures/conversation-quality/routineCardCases.ts`, run on an agent of its
  own), and the live `tests/live/routine-present-pick.verify.test.ts`
- `backend/src/modules/chat/services/answerLinkGuard.ts` and
  `streamedAnswerText.ts` (#1751, #1761: a visitor answer's link or bare address
  its model was not sent becomes its text or is removed, streamed and finished
  alike), over the pure `backend/src/shared/text/markdownLinkGuard.ts` (Markdown
  link syntax, bare addresses, autolinks, reference definitions, and the
  streaming holdback), `shared/text/givenLinkTargets.ts` (URL forms matched
  against the prompt text), and `shared/text/givenPhoneNumbers.ts` (phone
  numbers). `modules/retrieval/services/retrievalAnswerService.ts` applies them to
  the standalone retrieval answer, `assistantReplyComposer.ts` to direct and
  skill-result replies, `services/linkGuardedChatGateway.ts` to every request marked
  `writesVisitorText` (routine steps, clarifying questions, the greeting), and the operator eval runner to its generated answer
- `backend/src/modules/answerCoverage/` (validated assessment producer,
  immutable assessment/reaction storage, and history/Pulse read ports)
- `backend/src/modules/chat/services/groundedAnswerHeadReader.ts` (parses the
  envelope's `coverage`/`requestFocus`/`outcome` head from streaming JSON
  before any answer text is safe to release — #1260)
- `backend/src/modules/chat/services/answerCoverageFromHead.ts` (maps a parsed
  head, an invalid head, or the zero-evidence branch to the assessment shape
  `llmAnswerCoverageProducer.ts` also produces)
- `backend/src/modules/chat/services/answerCoverageHeadRecorder.ts` (persists
  the head-produced assessment and reaction trace; a no-op wrapper in draft
  test chat and eval replay)
- `backend/src/modules/chat/services/answerCoverageShadowAssessor.ts` (runs
  `llmAnswerCoverageProducer.ts` concurrently with compose for a measurement
  window and records head/shadow agreement; never on the turn's critical path)
- `backend/src/modules/chat/services/summary/conversationSummaryService.ts` (rolling
  per-conversation summary #866: regenerated in the worker by the
  `conversation.summary_refresh` background job each committed turn writes
  (`conversationSummaryRefreshJob.ts`), injected into interpretation
  and answer prompts; state in `conversation_summaries`. The same regeneration call
  also produces a short conversation title #1114, written to `conversations.title`
  — a separate, non-expiring column — via `ConversationRepositoryPort.setTitle`)
- `backend/src/modules/chat/services/agentReplyEnvelope.ts` (the agent reply
  envelope core — `conversationId`, `answerCoverage`, `ownership`, `routine?`,
  `traceId?` — built from a `ChatResponse` or the stream's `done` event; the MCP
  converse `ask` route, the REST agent chat route, and its SSE `done` frame all
  return it, #1290)
- `backend/src/modules/routines/turnReport.ts` (`RoutineTurnState` and the
  `RoutineTurnReporter` port, implemented by `routines/routineTurnReporter.ts`;
  `chat/contracts/routineTurnState.ts` re-exports them under chat-side names, and
  `chat/contracts/routineProvider.ts` is the `ChatRoutineProvider` port)
- `backend/src/app/http/routes/agentChannelChatRoute.ts` (`POST /agents/:agentId/chat`)
  and `backend/src/app/http/openapi/schemas/agentReplyEnvelopeSchemas.ts` (the
  envelope's OpenAPI components, shared by both operations)
- `backend/src/modules/chat/services/agentTurnInput.ts` (`resolveAgentTurnInput`: the
  one place both agent-facing doors — MCP converse `ask` via `agentConverseService.ts`,
  after it binds the session's conversation, and the REST agent chat route — turn a
  body into a message or a validated routine invocation against the release the
  conversation is pinned to, before any turn state exists;
  `chat/contracts/routineInvocation.ts` re-exports the routines module's
  `RoutineInvocation`, `AgentToolDescriptor`, and `AgentToolCatalogPort`.
  The invocation rides `AssistantChatRequest` → `ChatService` → `PrepareChatSessionInput`
  → `PreparedSession.routineInvocation` → `ChatRoutineProvider.forTurn`; the preparer
  records the user message as `toolName {json}` with
  `inputMetadata.method = "routine_invocation"`; the reporter's `describeInvocation()`
  lands on `PreparedSession.routineInvocationReport` (`invocation` in the envelope),
  a declined invocation on `PreparedSession.declinedRoutine`, and a turn a suspended
  routine keeps on `PreparedSession.suspendedRoutine` via the provider's `reporterFor`
  (`chatTurnAssembly.describeSuspendedRoutineTurn`), #1290)
- `backend/src/app/composition/agentToolCatalog.ts` (wires the routines module's
  catalog over the live agent row and the immutable release store: the pinned
  revision when a conversation names one, otherwise the current published one)
- `backend/prompts/`

Useful searches:

- `rg "AssistantChat|chatService|chatTurn" backend/src backend/tests`
- `rg "AgentReplyEnvelope|ChatRoutineTurnState|routineTurnReporter" backend/src backend/tests packages/radioso-mcp-server/src`
- `rg "resolveAgentTurnInput|routineInvocation|routine_invocation" backend/src backend/tests frontend`
- `rg "clarification|pending clarification|clarification_decisions_total" backend/src backend/tests`
- `rg "citation|suggestion|skill intake|stream" backend/src/modules/chat frontend`
- `rg "backend/prompts|prompt" backend/src/modules/chat backend/src/modules/retrieval`

Focused checks:

- `cd backend && pnpm test -- tests/unit/chat-service-streaming.test.ts tests/unit/chat-history-service.test.ts tests/unit/chat-presenter.test.ts`
- `cd backend && pnpm exec vitest run tests/unit/grounded-answer-head-reader.test.ts tests/unit/retrieval-answer-coverage-verdict.test.ts tests/unit/chat/answerCoverageHeadRecorder.test.ts tests/unit/chat/answerCoverageShadowAssessor.test.ts`
- `cd backend && pnpm exec vitest run tests/unit/shared/markdownLinkGuard.test.ts tests/unit/shared/givenLinkTargets.test.ts tests/unit/chat/answerLinkGuard.test.ts tests/unit/chat/visitorAnswerLinkGuard.test.ts tests/unit/retrieval-answer-link-guard.test.ts tests/unit/retrieval/retrievalAnswerLinks.test.ts` (links to addresses the model was not given)
- `cd backend && pnpm exec vitest run tests/unit/chat/agentReplyEnvelope.test.ts tests/unit/routines/routineTurnReporter.test.ts tests/contract/agent-reply-envelope.contract.test.ts tests/integration/agent-reply-envelope.integration.test.ts`
- `cd backend && pnpm exec vitest run tests/unit/chat/agentTurnInput.test.ts tests/contract/mcp-converse.contract.test.ts tests/integration/routine-invocation.integration.test.ts` (tool catalog route and routine invocation turns on both doors)
- `cd frontend && pnpm test -- tests/unit/chat-message-thread.test.tsx tests/unit/chat-citations.test.tsx`
- `cd frontend && pnpm run test:e2e -- assistant-history.spec.ts assistant-retrieval-settings.spec.ts`

Related docs and specs:

- [Assistant Execution Model](../assistant-execution-model.md)
- [Assistant Turn Spine](assistant-turn-spine.md)
- `specs/066-assistant-turn-loop-spine/`
- `specs/051-assistant-retrieval-boundary/`
- `specs/044-async-chat-jobs/`
- `specs/040-website-embed-widget/`
- `specs/050-social-turn-intent/`
- `specs/1149-answer-coverage-signals/`
- `specs/1260-coverage-verdict-in-answer-head/`
- `specs/1290-agent-consumable-service-surface/`

## Directives

Owns authored, standing behavioral steering: `condition → action` rules the
assistant matches per turn and injects into answer composition. Directives steer,
they never act: a match contributes its action text to that turn's instructions,
plus an optional `binding` naming a skill — staged as a tool for the agentic
loop, or selected as the turn's acting skill when that skill is turn-capable.
Skills act.

Should not depend on any other domain module (not chat, skills, or retrieval).
Chat answer turns pass route-scoped directive candidates and the configured
matcher into the conversation engine. After the engine matches directives, chat
resolves those matches through the same capability and relationship filtering
used by `DirectiveSteeringPort`. Direct retrieval surfaces still consume
`DirectiveSteeringPort` directly.

Public surfaces and contracts:

- `backend/src/modules/directives/README.md`
- `backend/src/modules/directives/public.ts`
- `backend/src/shared/domain/steeringRule.ts` (shared steering value type, also used by skills)
- `backend/src/shared/domain/generationSurface.ts` (which generator a rule addresses)
- `backend/src/shared/infra/prompts/steeringPromptRenderer.ts` (per-surface steering block)

Primary internals:

- `packages/conversation-defaults/src/directiveMatcher.ts` (deterministic always-match)
- `packages/conversation-defaults/src/probabilisticDirectiveMatcher.ts` (LLM contextual match)
- `packages/conversation-defaults/src/compositeDirectiveMatcher.ts` (concatenates the deterministic and probabilistic matchers' results)
- `backend/src/modules/directives/directiveSteeringService.ts`
- `backend/src/modules/chat/services/directiveTracePresenter.ts`
- `backend/src/modules/context-variables/matchContextProjection.ts` (bounded, redacted visitor context for conditions)
- `backend/src/modules/chat/services/visitorMatchContext.ts` (per-turn projection shared by the matcher call and the fused planner)
- `backend/prompts/chat/steering.md`, `backend/prompts/chat/directive-match.md`, `backend/prompts/chat/turn-planning-visitor-context.md`

Focused checks:

- `cd backend && pnpm test -- tests/unit/directives.test.ts tests/unit/steering-rule.test.ts tests/unit/grounded-answer-steering.test.ts tests/unit/directive-trace.test.ts tests/unit/directive-probabilistic-matcher.test.ts`

Related docs and specs:

- [Conversational Directives](conversational-directives.md)
- `specs/067-conversational-directives/`
- `specs/066-assistant-turn-loop-spine/`

## Routines

Owns the authoring side of multi-step routines: the definition data model, the
compiler that turns a definition into the conversation-engine routine graph, the
validator (author-facing diagnostics), and the per-agent repository. A routine is
authored as data into the agent's draft, and reaches customers through the agent
revision the operator publishes; the chat runtime loads an agent's enabled
routines per turn and runs them through the engine. The runtime itself —
activation, resume, guards, fast-forward, projecting a step into a directive —
lives in `packages/conversation-engine`, not here.

The engine must not import this module; it consumes the compiled `Routine` graph,
never the authoring data. Action steps fire through the conversation-action outbox
and are gated by a per-action capability.

Public surfaces and contracts:

- `backend/src/modules/routines/public.ts` (definition types, compiler, validator)
- `backend/src/modules/routines/authoringEdit.ts` (stable-id field patch and the keyed projection an external authoring surface reviews a routine through)
- `backend/src/modules/routines/exposure/` (how a routine is offered to a calling agent as a named tool: `reservedToolNames.ts` holds the names the agent surface keeps for itself; `exposureSnapshotRules.ts` is the cross-routine publish gate — duplicate names among serving routines, and a tool name frozen for its lineage from the revision that first published it — called from `agents/agentRevision.ts` with the currently published snapshot; per-routine rules — name grammar, reserved name, gated activation — live in `validator.ts`. `agentToolDescriptor.ts` derives the `AgentToolDescriptor` — JSON Schema from declared slots — a caller lists; `agentToolCatalog.ts` is the `AgentToolCatalogPort` over a narrow `PublishedRoutineReader` composition implements; `routineInvocationValidator.ts` checks a call's input against the descriptor with field-level errors; `renderRoutineInvocation.ts` is the recorded text of a call; `directInvocationActivator.ts` admits the named routine with the input as variables, deciding reentry without a model call; `directInvocationTurn.ts` pairs it with silenced reentry/slot-correction gates, the runner options (`openingMessageStatesSlotValues: false`) under which the call's rendered text fills no slot of the run it starts, and a reporter whose `describeInvocation()` reports the activator's outcome (`not_started` when the activator never ran) and can still describe a declined completed routine — `turnProvider.ts` substitutes this pairing for the ranked match on an invocation turn, and its `reporterFor` serves the same reporter for a turn the attempt is bypassed on)
- `packages/routine-definition` (shared definition schemas and types, including `routineExposureSchema` and `routineExposureToolNamePattern`)
- `packages/routine-document` (routine block-document projection and shared guard/condition labeling, including `branchDecisionLabel` — the one place a branch's decision is named for the Document editor and the map)
- `packages/routine-definition` also owns the shared slot-collection rule (`collectedSlotsByStep`, `SLOT_REFERENCE_PATTERN`) so the compiler, the population analysis, and the authoring surfaces agree on which step captures a slot
- Sensitive slots (#1543): the authored `sensitivity` lives on the slot schema (`routineSlotSensitivities`, column `routine_slot.sensitivity`, migration `248`); the masking rule is `redactSensitiveValues` / `REDACTED_VALUE` in `packages/conversation-contract` (shared with `context-variables/redaction.ts`); the runner masks its copy-outs (`sensitiveSlotKeys` in `packages/conversation-engine/src/routineSlotValues.ts`) and `resolveUntypedSkillArguments` masks unbound skill arguments; `sensitiveSlotsAwaited` (routines `sensitiveSlots.ts`) lets `ChatSessionPreparer` mark a visitor message that answers a sensitive step as it is created, and `RoutineTurnReporter.sensitiveSlotKeysHeld` lets the chat lifecycle mark a turn's messages (`chat/services/routines/sensitiveTurnMarker.ts`, which also marks a value the routine trace rejected for want of consent, #1544); `backend/src/shared/domain/sensitiveTranscript.ts` turns a marked message into withheld text for summaries, facets, notice AI summaries, eval capture, Test Chat seeds, and the stored coverage request
- Routine consents (#1544): the authored `consents` list lives in `packages/routine-definition/src/consent.ts` (column `routine_definition.consents`, migration `257`, read back by `routineDefinitionRowMapper.ts` through `routineConsentStoredSchema`, which drops unknown fields and fails on a broken known one); `backend/src/modules/routines/consentGates.ts` is where the compiler puts a `consent` step before each step that collects a covered slot, and `consentValidation.ts` holds the authoring rules, run by `validator.ts` only when the context carries `agentDefaultLocale` (`RoutineDefinitionService` and `assertCandidateSnapshotIsRunnable` pass it): every sensitive slot a chat step collects covered once, every covered slot one a chat step collects (`collectedSlotsByStep`, the rule the gates are placed by), the shape of each consent, and a `continue` consent's collecting step asking nothing else and having a default exit. `consentPublishRuleCodes` names the rules that hold back a publish but not a run, which agent bundle import leaves to the imported agent's first publish (`app/composition/agentBundleComposition.ts`). Operators author consents in the routine Document view (`frontend/lib/routine-consent-editor.ts`, `frontend/components/dashboard/settings/routine-consent-section.tsx`) and through Ray (`changes.consents` in `routines/authoringEdit.ts`, listed by `routine_definition` in full). `backend/src/db/repositories/routineConsentRepository.ts` keeps the proof: wording versions (id from `shared/domain/routineConsentWording.ts`), decision records, the standing and latest-prompt reads, the turn writer `PostgresAssistantTurnPersistence` calls (`writeTurnEvents`, `stripWithdrawnSlots`), the `consent_records` export section, and the two retention rules. At runtime, `backend/src/modules/routines/consent/` holds the host port (`consentTurnPort.ts`: variant choice, channel presentation from `consentPresentationFor` in `shared/domain/conversationSource.ts`, standing reuse, button clicks verified against the latest prompt, typed-reply reading), the compiled wording metadata (`consentWording.ts`) and the post-commit logs and counter (`consentTelemetry.ts`); chat produces the turn facts and carries `hostEffects.consentEvents` to persistence (`chat/services/routines/routineConsentTurn.ts`), or, for a replayed turn, to the session's own store that Test Chat's continuation carries (`chat/services/routines/sessionRoutineConsentStore.ts`). An operator withdraws a grant through the privacy module (Routine Consent Withdrawal above). Tests: `tests/unit/routines/consentTurnPort.test.ts`, `tests/unit/test-chat-routine-consent.test.ts`, `tests/integration/routine-consent-chat.integration.test.ts` (harness in `tests/integration/support/routineConsentChatHarness.ts`), live `tests/live/routine-consent-reply.verify.test.ts`
- Routine run history (#2031): `routine_runs` (migration `291`) keeps one row per run, keyed by its execution id, after the run's `routine_states` row is gone: the conversation, its channel and pinned agent revision, how the run started (`visitor_request`, `no_answer`, `clarification_pick`, `direct_invocation`), whether the conversation had already closed a run of the routine (`repeat`), the step ids it walked, and its outcome (`complete`, `handoff`, `action`, `stuck`, `consent_declined`, `abandoned`) and last step once it closes. `path` mirrors the state's path: the steps the run moved to after its version's entry step (`routineEntryStepId` in `@radioso/routine-definition`, the lowest-ordinal step the compiler roots the graph on), which stays implicit, so a run that never moved has an empty path and ends with a null last step, on the entry step. Readers that count steps add the entry back (`RoutineRunReportRepository.readEntryStepCounts`). The engine says how it began a saved run (`RoutineRunStart` on `ConversationRoutineStore.save`: the re-entry gate or the activator); the turn assembly gives the turn's `DeferredRoutineStore` the source of the pass that handed in the activator (`chat/services/routines/routineRunStartSource.ts`; none on a `safe_test` turn, which keeps no bookkeeping), which rides the captured transition. `PostgresAssistantTurnPersistence` records it in the turn's transaction (`routineRunWrite.ts` maps the transition, `backend/src/db/repositories/routineRunRepository.ts` writes it), every write scoped to the turn's conversation: once the state row is written (or cleared), every other open run of the conversation closes as `abandoned` at its last move, then a start opens a run (a `resume_existing` re-entry reopens its own), and a save moves or closes its run when it is open or `abandoned`. `abandoned` is provisional, so a turn that loaded a run before it was closed reopens it or closes it with its ending; an ending is final, so a correction never rewrites an outcome. `RoutineStateRetention` closes the open runs of the rows it sweeps at each row's last update, in the statement that deletes them. Closes are counted, once committed, in `radioso_routine_run_closes_total{outcome, closed_by}` (`routines/runCloseTelemetry.ts`). A run goes with its conversation, and the data subject export carries it as `routine_runs` (`RoutineRunExporter`): which routines the person's conversations ran, how each started and ended, and the steps it walked. Tests: `tests/unit/chat/routine-run-write.test.ts`, `tests/unit/chat/routine-run-start-source.test.ts`, `packages/conversation-engine/tests/routineRunStart.test.ts`, `tests/integration/routine-run-history.integration.test.ts`, `tests/integration/routine-run-start-chat.integration.test.ts`
- `backend/src/app/http/routes/agentRoutes.ts` (`/api/v1/agents/:agentId/routines` CRUD and validate)
- `packages/conversation-contract/routineGraph.d.ts` (the `Routine` graph and guards the compiler targets)
- `packages/conversation-defaults/src/routineRegistry.ts` (ranked one-call
  activation over registered `{ routine, trigger: { description, priority } }`
  metadata)

Primary internals:

- `backend/src/modules/routines/compiler.ts`, `validator.ts`, `domain.ts`, `service.ts`
- `backend/src/db/repositories/routineDefinitionRepository.ts`, migrations `084`–`090` and `194` (exposure columns); `routineDefinitionRowMapper.ts` reads a row back into a definition
- `backend/src/app/composition/routineDefinitionSource.ts` (loads + compiles the agent's enabled routines for activation and pinned routines for resume); `routineTurnProvider.ts` wires that source and the turn plan's adapters into the routines module's `createRoutineTurnProvider`
- `packages/conversation-engine/src/routineRunner.ts` (runtime: activation, resume, guards, fast-forward, re-ask limit; `claim` decides the turn before the reply exists, `resume` claims and renders), with `routineSlotValues.ts` (which values may enter a run's state, and how they read in a copy that leaves), `routineFieldGuard.ts` (field guards evaluated in code), and `routineEnding.ts` (how a run ends: the terminal it reports, the completion export, the hand-off and notice effects)
- `packages/conversation-engine/src/routineConsentGate.ts` (a routine's consents within one turn, #1544: the covered slots that take no value until granted, the ones the run goes on without after a decline, and what a `consent` step does — pass on, park on the wording, or end `consent_declined`; asks twice before an unclear reply counts as declined). `packages/conversation-defaults/src/routineConsentReplies.ts` reads a typed reply (`backend/prompts/chat/routine-consent-reply.md`) and writes the answer shown before the wording again (`routine-consent-unclear-answer.md`)
- `RoutineHostEffects` in `packages/conversation-contract/index.d.ts` (what a routine turn asks its host to record with the turn: a decision gate, consent events; the engine carries it unread from the runner to the claim's effects and `ProcessTurnResult` as `hostEffects`)
- `packages/conversation-engine/src/routineReask.ts` (what a step asked again is told it lacks, whether its reply went unread, and which turns count as progress toward the re-ask limit)
- `backend/src/modules/routines/selectorCompletionTelemetry.ts` (counts every next-step selector completion in `routine_next_step_completions_total` by model, step kind, call, and result, and logs an unreadable one)
- `backend/src/modules/routines/routineRankingTelemetry.ts` (the ranked-activation registry's `onRankings` observer: counts rankings in `routine_activation_rankings_total` by verdict, `routine`, `information`, or `unjudged`, and logs `routine.activation.rankings` at debug with counts and routine ids when a decision held a routine back or ranked without a verdict)
- `packages/conversation-engine/src/routineTraceSlots.ts` (what the routine trace records about slots: the keys each step captured or replaced, and the capped values only when the runner opts in); `frontend/lib/routine-run-trace.ts` reads that sub-trace for the turn inspector, and `frontend/components/dashboard/routine-filled-slots.tsx` lists the filled slots, beside their values on a Test Chat trace
- `packages/conversation-engine/src/stepReferences.ts` (fills `{{slot.<key>}}` and `{{context.<name>}}` into a step instruction, collects the `contextEvidence` the referenced context variables carry to the step reply, and gives it the turn's typed tool results (`skillResults`, read by `turnSkillResults` in `routineStepContext.ts` and written by `packages/conversation-defaults/src/routineStepToolResults.ts`); the host renders both in `backend/src/modules/context-variables/routineContextRenderer.ts`)
- `packages/conversation-engine/src/routineActivation.ts` and `routineResume.ts` (`claimRoutine` → the host renders or streams the reply → `settle`; `attemptRoutine` is that sequence rendered whole)
- `backend/src/modules/chat/services/routines/routineReplyDelivery.ts` (the delivery rule: a claimed reply streams when its turn only moves the routine to its next step, and is persisted first and shown whole when a skill acted outside the conversation, the turn queued an action, or ended the routine; `skillActsOutsideConversation` in `backend/src/modules/retrieval/public.ts` is the one rule for which skills act outside, shared with safe-test suppression), consulted through `routineReplyFor.ts` by both live streaming chat (`ChatService`) and streamed Test Chat replay (`WorkbenchReplayRunner.stream`)
- `packages/conversation-engine/src/slotValue.ts` (the one per-type check every stored slot value passes)
- `packages/conversation-defaults/src/relativeDateReference.ts` (which held dates a step's date slot may be given relative to, and the date a selector's `{anchor, offsetDays}` reference resolves to, #1931; tests in `packages/conversation-defaults/tests/relativeDateReference.test.ts`)
- `backend/prompts/chat/routine-next-step.md` with `routine-next-step-slots.md`, `routine-next-step-filled-slots.md`, and `routine-next-step-date-rule.md` with `routine-next-step-relative-date.md` (the selector's declared slots and the rules for filling them), `routine-next-step-slot-fallback.md` (the selector's slot-only reading when its decision stays unreadable), `routine-next-step-opening-message.md` (on the turn that starts a routine, whether its message answers the step, which the runner reads as `answersStep`), `routine-step-reply.md` with `routine-step-progress.md` (a chat step's reply ends on its question), `routine-step-context-evidence.md` (frames the visitor's page as evidence), `routine-step-sources.md` and `routine-step-sources-none.md` (which quoted sources the reply has), `routine-step-tool-results.md` (what the turn's tool steps returned, by their output contracts), `routine-step-ending.md` (what the run did, on an ending's reply and inside `routine-step-terminal-handoff-with-message.md`), and `routine-step-reask.md` with `routine-step-reask-unanswered.md` or `routine-step-reask-unreadable.md`, `routine-step-reask-gap.md`, `routine-step-reask-exhausted-gap.md`, `routine-step-reask-missing-slots.md`, and `routine-step-reask-exhausted.md` (a step asked again, and past the re-ask limit), `routine-step-stuck-handoff.md` (a routine that ends stuck and hands the visitor to a person), `routine-step-steering.md` (directives as guidance subordinate to the step instruction), `routine-step-answer-steering.md` (the same roles when a retrieval-fed step composes a grounded answer), `routine-ranked-activation.md` with `routine-ranking-asks.md` (the `asks` verdict rule, shared with the turn planner's `turn-planning-routines.md`). Every one of these but `routine-ranked-activation.md`, `routine-ranking-asks.md`, and `routine-step-answer-steering.md` reaches `RoutineNextStepSelector` or `RoutineStepRenderer` as a template option from `backend/src/modules/routines/turnProvider.ts`, and `pnpm run generate:prompts` copies each into `packages/conversation-defaults/src/generated/defaultPrompts.ts` as the package default. `routine-ranked-activation.md` reaches the routine activator instead, as a `turnProvider.ts`-loaded option on its ranked-activation registry, and the generator copies it and `routine-ranking-asks.md` too: the registry's default prompt is that copy, and it fills `{{routine_ranking_asks}}` from the fragment's; `routine-step-answer-steering.md` is loaded directly by `backend/src/shared/infra/prompts/steeringPromptRenderer.ts`, outside the generator's manifest. `packages/conversation-defaults/tests/routineModelInputGolden.test.ts` pins the exact model input both send. Before editing any of them (or the fragments still built in `packages/conversation-defaults/src/routineNextStepSelector.ts` and `routineStepRenderer.ts`), read *Changing the routine prompts* in [Conversational Routines](conversational-routines.md): it lists the layout rules each prompt depends on and how to A/B a change live
- `frontend/components/dashboard/settings/assistant-routines-section.tsx` (authoring UI)
- `frontend/lib/routine-flow.ts` (block document → canvas graph, guard provenance, slot collection)
- `frontend/components/dashboard/settings/routine-canvas.tsx` (read-only map over that graph)
- `frontend/lib/turn-flow-layout.ts` (`layoutFlowGraph`, the dagre call the turn flow and the routine map share)

Focused checks:

- `cd backend && pnpm test -- tests/unit/routine-definition-domain.test.ts tests/unit/routine-definition-service.test.ts tests/integration/chat.integration.test.ts`
- `cd backend && pnpm exec vitest run tests/unit/routines/exposureSnapshotRules.test.ts tests/unit/agent-revision-snapshot-schema.test.ts tests/integration/agent-revision-publication.integration.test.ts` (tool exposure rules and the publish gate)
- `cd backend && pnpm exec vitest run tests/unit/routines/agentToolDescriptor.test.ts tests/unit/routines/routineInvocationValidator.test.ts tests/unit/routines/agentToolCatalog.test.ts tests/unit/routines/directInvocationActivator.test.ts tests/unit/routines/turnProviderDirectInvocation.test.ts tests/unit/eval-suite/suite-runner.test.ts` (descriptor, catalog, direct invocation, and the SC-002 parity cases)
- `cd frontend && pnpm exec vitest run tests/unit/routine-flow.test.ts`
- `cd frontend && pnpm exec playwright test tests/e2e/routine-canvas.spec.ts`
- `cd packages/conversation-engine && pnpm test`
- `cd packages/conversation-defaults && pnpm exec vitest run tests/routines.test.ts` and `cd backend && pnpm exec vitest run tests/unit/routine-next-step-selector.test.ts tests/unit/routine-chat-model-gateway.test.ts` (selector prompt layout, slot coercion, re-ask context, blank retry)
- `cd packages/conversation-engine && pnpm exec vitest run tests/routineClaimParity.test.ts`, `cd packages/conversation-defaults && pnpm exec vitest run tests/routineStepRendererPrepare.test.ts`, and `cd backend && pnpm exec vitest run tests/unit/workbench-replay-runner.test.ts -t golden` (claiming then rendering keeps every routine turn's model calls, usage keys, reply, and trace)
- `cd backend && pnpm exec vitest run tests/unit/routine-reply-delivery.test.ts tests/unit/chat-service-routine-reply-streaming.test.ts tests/unit/routine-grounded-answer-renderer.test.ts` (which routine replies stream in live chat, the grounded step's gated stream, and what a failure mid-stream or at persistence leaves behind)

Related docs and specs:

- [Conversational Routines](conversational-routines.md), [Authoring routines](../authoring-routines.md)
- `specs/082-routines-as-data/`, `specs/069-conversation-routines/`

## Onboarding Setup Outcomes And Briefs

Defines what "set up" means for a workspace and keeps the brief an operator fills
to get there. The five outcomes (job description signed, reading finished,
hand-off tested, live, first conversation) and the onboarding state (`eligible`,
`open`, `done`, `ineligible`) are derived from what the server observed; Postgres
rows reach them through `SetupOutcomeFactsStore` and the contact-delivery resolver
through `HandOffDestinationPort`, both wired in `app/composition/setupOutcomes.ts`.
The workspace summary, the setup-state route, Ray's context block, the
`workspace_setup_state` tool and the empty-state chips all read
`SetupOutcomesReader`.

The brief (`OnboardingService`) holds the operator's sources (a site, files, pasted
text, tell-myself), the typed slots the interview settles, and the draft's first
answer. Four background jobs read the material: `onboarding.first_read` turns the
first excerpts into proposed slots, `onboarding.rank_pages` picks the pages that
answer the first question, `onboarding.start_crawl` starts a site's seeded crawl
with ten of the plan's documents held back, and `onboarding.first_answer` runs the
question through a keyed Test Chat turn (`createKeyedTestTurns` in
`test-execution/keyedTestTurn.ts`). `app/composition/onboarding.ts` adapts the
wizard's key-page read, the crawler, documents, Test Chat and the rewrite-tier model
onto the module's ports.

A brief runs its interview in the Ray conversation it is bound to
(`OnboardingInterview` in `interview.ts`): whether a turn there runs in the
onboarding mode, the context block Ray reads, what Ray's onboarding tools record,
and the `sources`, `question`, `first_answer`, `voice` and `name` cards with what a
click on each answers (`domain/interviewCards.ts`). `launchCards.ts` closes the interview:
the `go_live` card, checked against the agent's real published state, and the
`first_conversation` card, whose "was that you?" answer completes setup and ends the
onboarding mode; `onboarding.first_conversation` posts it once `sync` finds the first
visitor conversation (`firstConversationJob.ts`, `db/repositories/firstConversationRepository.ts`). `jobDescription.ts` drafts the
job description the operator signs, and `jobDescriptionOffer.ts` offers it in the
thread, between cards, once the wait ends. `app/composition/onboardingCopilot.ts`
builds Ray's onboarding mode over them as one `CopilotModeContribution` (its cards,
which turns run in it, the brief block they read, and the ports its tools call),
reads Ray's pending job-description proposals for the brief
(`JobDescriptionProposals`), and posts the brief's `onboarding.opened`, first-answer
and job-description lines into the thread through Ray's proactive messages, so
onboarding reaches Ray only through its own ports. The `onboarding_bundle` proposal
adapter is registered with the first-party adapters in
`app/server/builders/onboarding.ts`, and Ray refuses to boot while any first-party
target type has no adapter.
See the module brief in `backend/src/modules/onboarding/README.md`.

The operator works through the brief in the onboarding view at
`/w/<workspace>/onboarding` (`frontend/components/onboarding/onboarding-view.tsx`).
It starts or reopens the brief while onboarding is `eligible` or `open`, shows
Ray's thread through the shared `CopilotThread`, and draws each card from
`onboardingCardRegistry` (`cards/sources.tsx`, `cards/question.tsx`,
`cards/first-answer.tsx`); a click becomes the turn's `cardAnswer` through
`frontend/lib/onboarding/card-answers.ts`. Beside the thread, `plan-column.tsx`
shows the five outcomes and `reading-strip.tsx` one bar per known page and file,
with the pages read early for the first question and each source's failure in
words. The view polls `POST /onboarding/briefs/:id/sync` and the thread's head
through `frontend/hooks/use-polled-read.ts`: every 3 seconds while the brief
waits on work and the tab is visible, every 15 seconds otherwise, and at once
when the tab regains focus, backing off after a failed read. Its interface copy,
in English and German, is `frontend/lib/onboarding/copy.ts`; Ray's lines come
from the model.

Public surfaces and contracts:

- `backend/src/modules/onboarding/public.ts`, `backend/src/modules/onboarding/contracts/` (`setupOutcomes.ts`, `briefs.ts`, `reading.ts`, `slots.ts`)
- `backend/src/db/repositories/setupOutcomeFactsRepository.ts`, `onboardingBriefRepository.ts`, `onboardingMaterialRepository.ts`
- `backend/src/app/composition/setupOutcomes.ts`, `backend/src/app/composition/onboarding.ts`, `backend/src/app/composition/onboardingCopilot.ts`, `backend/src/app/server/builders/onboarding.ts`
- `backend/src/modules/workspace/services/workspaceSummaryService.ts` (setup fields on the summary)
- `backend/src/app/http/routes/workspaceRoutes.ts` (`GET`/`PATCH /workspace/setup-state`), `backend/src/app/http/routes/onboardingRoutes.ts` (`/onboarding/briefs`), migration `292`
- `backend/prompts/onboarding/` (first read, page ranking)
- `frontend/app/(workspace-app)/w/[workspaceKey]/onboarding/page.tsx`, `frontend/components/onboarding/`, `frontend/lib/api-onboarding.ts`, `frontend/lib/onboarding/`

Focused tests:

- `cd backend && pnpm exec vitest run tests/unit/onboarding tests/unit/workspace-summary-setup-signals.test.ts tests/unit/operatorCopilot/copilot-setup-context.test.ts tests/unit/operatorCopilot/copilot-onboarding-tools.test.ts tests/unit/operatorCopilot/copilot-onboarding-bundle.test.ts`
- `cd backend && pnpm exec vitest run tests/contract/workspace-summary.contract.test.ts tests/contract/onboarding-briefs.contract.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/setup-outcomes.integration.test.ts tests/integration/onboarding-briefs.integration.test.ts tests/integration/onboarding-thread.integration.test.ts tests/integration/onboarding-bundle-apply.integration.test.ts`
- `cd frontend && pnpm exec vitest run tests/unit/onboarding-card-answers.test.ts tests/unit/poll-retry-policy.test.ts tests/unit/copilot-thread-state.test.ts`
- `cd frontend && pnpm run test:e2e -- onboarding-colleague.spec.ts onboarding-refusals.spec.ts`

Related docs and specs:

- `docs-portal/content/api/workspace-setup.mdx`, `docs-portal/content/operators/copilot.mdx` (the onboarding thread), `specs/1153-colleague-onboarding/`

## Agent Starter Pack

Turns one sentence about an agent's purpose into up to six directives and exactly
one routine for the operator to review, then applies the selected items. Drafting
only reads; applying writes through the directive and routine services in one
transaction under the agent's draft lock, with a stored idempotency record, so it
is all or nothing and never overwrites an existing item. Applied items land in the
agent draft and go live through the agent revision flow. See the module brief in
`backend/src/modules/agentStarterPack/README.md`.

Public surfaces and contracts:

- `backend/src/modules/agentStarterPack/public.ts` (request schemas, draft and apply services)
- `backend/src/app/http/routes/agentRoutes.ts` (`POST /api/v1/agents/:agentId/starter-pack/draft` and `/apply`)
- `backend/src/app/http/openapi/schemas/agentStarterPackSchemas.ts` (`draftAgentStarterPack`, `applyAgentStarterPack`)
- `backend/prompts/agent-setup/starter-pack-draft.md` (pack prompt, with `{{output_language_instruction}}`)
- `GET /api/v1/workspace/summary` `llmConfigured`, from `backend/src/shared/infra/llm/chatReadiness.ts` over `LlmProviderRegistry.assertChatPipelineResolvable` (also used by Ray's availability and turns); `frontend/lib/llm-readiness.ts` reads Ray's availability

Primary internals:

- `backend/src/modules/agentStarterPack/draftGenerator.ts`, `draftService.ts`, `applyService.ts`
- `backend/src/app/composition/agentStarterPackComposition.ts` (the apply transaction and the transaction-bound authoring services), built by `backend/src/app/server/builders/agentStarterPack.ts`
- `backend/src/db/repositories/agentStarterPackApplyRepository.ts`, migration `277`
- `backend/src/shared/domain/outputLanguageInstruction.ts` (also renders the routine draft-assist prompt's language line)

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/agentStarterPack tests/unit/eval-suite/starter-pack-draft-quality.test.ts tests/contract/agent-starter-pack.contract.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/agent-starter-pack-apply.integration.test.ts` (rollback and concurrency against Postgres)
- `cd frontend && pnpm exec vitest run tests/unit/llm-readiness.test.ts`

Related docs and specs:

- [Agents and skills API](../../docs-portal/content/api/agents-and-skills.mdx) (Starter pack section)

## Settings

Owns settings validation, settings DTOs, provider ports, ingestion setting
persistence, read-only retrieval defaults exposure, and settings documentation
sources used by the product UI.

Should not own runtime retrieval configuration, retrieval implementation
details, or ingestion implementation details beyond typed settings contracts.
Per-agent retrieval settings are stored on agents as `retrieval.answer` skill
settings. System retrieval defaults come from composition through
`RetrievalDefaultsProvider`.

Primary paths:

- `backend/src/modules/settings/contracts/`
- `backend/src/modules/settings/domain/`
- `backend/src/modules/settings/services/`
- `backend/src/app/http/routes/settingsRoutes.ts`
- `backend/src/app/http/routes/settingsRouteSchemas.ts`
- `docs/settings-docs/`
- `frontend/docs/settings-docs/`

Useful searches:

- `rg "RetrievalDefaultsProvider|IngestionSettings|settings" backend/src/modules/settings backend/src/app/http/routes backend/src/app/composition`
- `rg "settings-docs" docs frontend`

Focused checks:

- `cd backend && pnpm test -- tests/unit/settings-services.test.ts tests/unit/retrieval-context-stage-override.test.ts tests/contract/settings.contract.test.ts`
- `cd frontend && pnpm test -- tests/unit/settings-tab-metadata.test.ts`

Related docs and specs:

- `specs/024-ingestion-settings/`
- `specs/032-split-rewrite-queries/`
- `specs/043-settings-ui-refresh/`

## Auth, Accounts, And Workspaces

Owns sessions, token roles, account users, workspace routes, workspace-scoped
permissions, and authentication middleware contracts.

Should not own feature-specific business behavior. Feature code should consume
stable identity, workspace, and permission helpers.

Public surfaces and contracts:

- `backend/src/modules/account/public.ts`
- `backend/src/modules/workspace/public.ts`
- `backend/src/modules/auth/contracts/`
- `backend/src/app/http/middleware/requireSession.ts`
- `backend/src/app/http/middleware/requirePermission.ts`
- `backend/src/app/http/middleware/requireWorkspaceSession.ts`

Useful searches:

- `rg "requireSession|requirePermission|workspace" backend/src/app/http backend/src/modules`
- `rg "role token|workspace route|account user|session" backend/src backend/tests specs`

Focused checks:

- `cd backend && pnpm test -- tests/unit/auth-service.test.ts tests/unit/workspace-service.test.ts tests/integration/auth.integration.test.ts`
- `cd frontend && pnpm test -- tests/unit/auth-api.test.ts tests/unit/workspace-api-auth.test.ts tests/unit/account-api.test.ts`

Related specs:

- `specs/014-multi-workspace/`
- `specs/036-account-users/`
- `specs/049-workspace-route-keys/`
- `specs/062-multiple-role-tokens/`

## Answer Quality And Triage

Owns the operator's view of answer quality: which assistant turns are worth
reviewing, the structured triage decision an operator assigns them, and the
rates those turns aggregate to. Signal meaning is derived from skill-catalog
metadata rather than outcome-name matching, and from the directive grades chat
persists on the assistant message (`unmet_directives`).

Should not own anything that influences a turn. Nothing here feeds retrieval,
routing, or answer composition. Current triage and its append-only transition
history are its only writes. Eval verification enters through a narrow batch
port; Quality does not read Eval tables or snapshots itself. Closing feedback
also records a `feedback_resolved` or `feedback_dismissed` conversation activity
event in the transition's transaction, through the conversation activity port.

`GET /quality/turns` and `GET /quality/stats` select from one shared turn
population, defined in `turnPopulationSql.ts`. It excludes operator-test channels
and human-authored takeover replies, so a signal's count always matches the rows
behind it. This is distinct from the offline eval suite below, which measures
conversation behavior rather than triaging production turns. The stats' `voice`
block (`buildQualityVoiceStatsQuery` in `statsQuery.ts`) counts the window's
calls from the facts the voice channel keeps on each reply
(`chat/contracts/voiceTurnFacts.ts`); the Quality page shows it as the Voice
card (`frontend/components/dashboard/quality/quality-voice-section.tsx`).

Public surfaces and contracts:

- `backend/src/modules/quality/README.md`
- `backend/src/modules/quality/composition.ts`
- `backend/src/modules/quality/contracts/`
- `backend/src/modules/quality/domain/qualitySignals.ts`
- `backend/src/modules/quality/domain/resolution.ts`
- `backend/src/modules/quality/triageStore.ts`
- `backend/src/modules/quality/turnPopulationSql.ts`

Useful searches:

- `rg "quality/turns|quality/stats|QualitySignalId|groundedAnswer" backend/src frontend`
- `rg "triage|resolutionReason|assistant_answer_triage|assistant_answer_feedback" backend/src frontend`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/quality-*.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/quality-*.integration.test.ts`

Related docs:

- `docs/human-takeover.md` (the Inbox and the operator console)
- `docs/quality-eval-learning-loop.md` (structured closure and Eval verification)
- `docs/voice-channel.md#call-numbers-on-the-quality-page` (the Voice card)

## Conversation Activity

Owns the vocabulary and operator reads of a conversation's activity: handoffs
requested, claims, reassignments, hand-backs, approvals decided, held replies
released or discarded, and negative feedback resolved or dismissed. Each event is
written by the module that makes the change, in that change's transaction, through
one narrow port, `ConversationActivityRecorder.record(db, event)`: handoff (claim,
transfer, hand-back, and a reply's claim, through its units of work), chat turn
persistence (`handoff_requested`), approvals (`resolve`), held replies
(`held_reply_released`, `held_reply_discarded`), and quality (`QualityTriageStore`).
Reads label every teammate live (display name, else email) through the auth
module's `TeammateLabelReaderPort`, so activity is operator-only; the public chat
presenters strip it. Every read takes a `ConversationActivityReadScope` that each
edge (history routes, the recently-closed route, Ray's transcript tool) resolves
through `resolveActivityReadScope`, the one place that names its permission:
feedback outcomes are Quality data, so they reach only a caller holding
`workspace.quality.read`. The timeline
read returns unlabelled events plus the teammates they name, so chat history labels
them together with the transcript's repliers in one lookup; the operator tail
passes an `activityCursor` to re-read a five-minute window behind the previous
tail, which takes in an event whose transaction committed after a newer one's.

Should not own the changes it records, audit events, or message content — events
carry ids and codes only. It also does not own the held-reply record itself or
its release transaction: `backend/src/modules/handoff/heldReplies/` owns the
pending/released/edited/discarded/superseded state machine
(`heldReplyService.ts`, `heldReplyState.ts`, repository
`backend/src/db/repositories/heldReplyRepository.ts`, routes
`backend/src/app/http/routes/heldReplyRoutes.ts`) and writes the two activity
kinds above when a release or discard commits. A channel supplies a held
reply's content and binds it to its own authority (policy ref and version);
handoff interprets neither. The email channel's `emailReviewRunner.ts` is its
first producer — see [Email Channel](#email-channel).

Public surfaces and contracts:

- `backend/src/modules/conversationActivity/contracts/index.ts` (kinds, event, recorder port, presented entry)
- `backend/src/modules/conversationActivity/readService.ts` (timeline, recently closed)
- `backend/src/db/repositories/conversationActivityRepository.ts` (Postgres recorder and reads)
- `backend/src/app/composition/conversationActivity.ts` (default wiring)
- `GET /api/v1/conversations/recently-closed` (`backend/src/app/http/routes/conversationActivityRoutes.ts`); `activity` on the operator history detail and tail
- `frontend/lib/conversation-activity.ts` (thread lines, placement, day breaks, the recently-closed strip's labels)
- `backend/src/app/composition/heldReplyUnitOfWork.ts` (release's one
  transaction: lock conversation and ownership, lock the producer's policy,
  the conditional pending→released/edited update, the delivered message,
  the outbox enqueue; channel-neutral, finding each producer's
  `HeldReplyChannelRegistration` by policy-ref prefix — email's comes from
  `createEmailHeldReplyChannelRegistration` in
  `backend/src/app/composition/emailChannel/review.ts`) and
  `backend/src/modules/handoff/public.ts` (`HeldReplyService`,
  `HeldReplySupersedeScope`, `HeldReplyView`)

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/handoff tests/unit/approval-decision-service.test.ts tests/unit/quality-triage-service.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/handoff tests/integration/approvals tests/integration/quality-triage.integration.test.ts tests/integration/conversation-activity-backfill-migration.integration.test.ts`
- `cd backend && pnpm exec vitest run tests/unit/handoff/held-reply-service.test.ts tests/unit/handoff/held-reply-state.test.ts tests/unit/app-composition/held-reply-unit-of-work.test.ts tests/integration/held-reply-repository.integration.test.ts tests/contract/held-replies.contract.test.ts`
- `cd frontend && pnpm exec vitest run tests/unit/conversation-activity.test.ts tests/unit/needs-attention.test.ts tests/unit/needs-attention-query-state.test.tsx tests/unit/needs-attention-bulk-dismiss.test.ts tests/unit/needs-attention-format.test.ts`
- `cd frontend && pnpm exec playwright test tests/e2e/needs-you-filters-and-bulk-dismiss.spec.ts tests/e2e/hitl-needs-attention.spec.ts` (the Needs-you queue: filters, who holds a row, bulk dismiss, Assign and Reassign)

Related docs:

- `docs/human-takeover.md#conversation-activity`
- `docs/human-takeover.md#held-replies`

## Workspace Event Log

Owns the workspace event log (#1851): business events an automation acts on
(`conversation.started`, `contact_request.created`, `handoff.requested`,
`routine.completed`, `decision.pending`, `context_value.changed`), each written in the transaction of the
change it records and listed at `GET /api/v1/workspace/events` by a cursor that
never passes a row still being committed. It is not the dashboard's
`GET /api/v1/events` invalidation stream ([Realtime](#realtime)). The owning
module builds each event from its own facts and records it through the
`WorkspaceEventRecorder` that `app/composition/workspaceEventLog.ts`, the one
seam, hands it; the log copies the conversation's agent, channel, caller kind
and visitor from the conversation row in the same statement, and records
nothing for a conversation history's default lists leave out (operator testing).

Where each type is recorded:

- `conversation.started`: `ConversationRepository`'s insert methods, which take
  the recorder in their constructor (`forExistingConversations(db)` builds one
  that cannot start a conversation)
- `contact_request.created`, `decision.pending`, `routine.completed`: the chat
  turn's transaction (`modules/chat/infra/turnOutboxWrites.ts`), and a notify
  step's `contact.send` through `ContactRequestRecordingOutbox`, with an input
  bound to a sensitive slot masked (`maskedPayload`); an ended run's masked
  values and the routine's declared slots are captured with the routine-state
  transition (`modules/chat/services/routines/routineRunEvents.ts`)
- `handoff.requested`: every `handoff_requested` conversation activity, through
  `withWorkspaceEvents` in the composition seam
- `context_value.changed`: every write or delete that changes a conversation's
  attribute value (`db/repositories/contextVariableValueWrites.ts`), from the
  draft `modules/context-variables/contextValueChangedEvent.ts` builds; the
  repository a turn's resolver caches through is built without the recorder
- `document.processed`, `document.failed`: a vectorize job's terminal write
  (`db/repositories/documentProcessingJobOutcomes.ts`), only when its claim
  fence (`status = 'processing'` and the claimed attempt) hits, from drafts the
  worker builds (`modules/documents/services/documentWorkspaceEvents.ts`); the
  log copies the document's title, content kind and source from its row, and
  records nothing for a revision the document has moved past. Deleting a
  document removes its events through `DocumentEventEraser`, which
  `DocumentRepository` takes from the composition seam

Reads run in one repeatable-read snapshot and stop at
`pg_snapshot_xmin(pg_current_snapshot())`, ordered by (`tx_id`, `position`). A
long write transaction delays newer events until it ends; every pool sets
`idle_in_transaction_session_timeout` to five minutes (`shared/infra/database.ts`)
so one left open cannot hold the horizon for long, and the `workspace_events.list`
span reports `workspace_events.horizon_xid_lag`. Events are kept 30 days (a
`ConversationDataRetentionRule`), go with their conversation by a cascading key,
and a withdrawn consent's events leave through a `MessageCopyWithholder` that
removes them by routine and slot keys as well as by value.

Event subscriptions (#1852) push the same events to URLs that receivers
subscribe and unsubscribe over the API at
`/api/v1/workspace/event-subscriptions` under
`workspace.event_subscriptions.manage`. One `workspace_events.deliver`
background job per subscription (`rerun`, keyed by the subscription) drains up
to ten of its events per run, in log order through the log's own reader, and
moves its cursor to the read's horizon when it catches up; one signed POST per event
(`createSignedWebhookHeaders`, `Idempotency-Key` = event id), after re-checking
the creating credential or teammate (`EventSubscriptionOwnerCheck`, adapted from
machine access and account access in the composition seam). A `2xx` advances the
subscription's cursor, `410` deletes it, anything else backs off
`min(30 s × 2^(n−1), 1 h)` with newer events behind it, and a day of failures
(five tries at least) disables it. The built-in `workspace-event-delivery`
periodic task (every minute; Cloud Scheduler `workspace_event_delivery` in
`infra/terraform/scheduler.tf`) starts every due drain, and the chat turn's
`afterCommit` and the document worker's event-bearing completions and failures
wake their workspace's drains sooner. Target URLs pass the outbound
URL rule (`normalizeWebhookTargetUrl` in `shared/infra/http/signedWebhook.ts`,
shared with webhook destinations) at create and the DNS-pinned guard at every
hop; the URL and secret are sealed under `CONNECTOR_ENCRYPTION_KEY`, and a keyed
hash of the URL makes a create of a subscribed URL replace its subscription with a
new id (carrying an active one's cursor). Settings
lists and deletes them on the API access tab; Ray reads them with
`list_event_subscriptions`.

Public surfaces and key files:

- `backend/src/shared/domain/workspaceEventLog.ts` (types, versions, data schemas, recorder and store ports)
- `backend/src/shared/domain/workspaceEventSubscriptions.ts` (subscription store port, delivery wake port)
- `backend/src/modules/workspaceEventLog/README.md`, `public.ts` (`WorkspaceEventLog`, read permissions, `EventSubscriptionService`, `WorkspaceEventDeliveryDrain`, `WorkspaceEventDeliveryScheduler`)
- `backend/src/db/repositories/workspaceEventLogRepository.ts` (recorder, snapshot reads, retention, withholder)
- `backend/src/db/repositories/workspaceEventSubscriptionRepository.ts` (subscriptions, cap under an advisory lock, due search)
- `backend/src/app/composition/workspaceEventLog.ts` (the recorder seam, the bridged activity recorder, the log, delivery, the owner check, the wake)
- `backend/src/app/http/routes/workspaceEventLogRoutes.ts` (`GET /api/v1/workspace/events`, `workspace.events.read`)
- `backend/src/app/http/routes/workspaceEventSubscriptionRoutes.ts` (subscription CRUD; the push is the OpenAPI `workspaceEvent` webhook)
- `frontend/components/dashboard/settings/event-subscriptions-card.tsx` (Settings → API access list and delete)

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/workspaceEventLog tests/unit/deferred-routine-store.test.ts tests/contract/workspace-event-log.contract.test.ts tests/contract/workspace-event-subscriptions.contract.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/workspace-event-log.integration.test.ts tests/integration/workspace-event-subscriptions.integration.test.ts tests/integration/consent-withdrawal.integration.test.ts --no-file-parallelism`
- `cd frontend && pnpm exec playwright test tests/e2e/event-subscriptions.spec.ts`

Related docs:

- [Workspace event log](../../docs-portal/content/api/workspace-event-log.mdx)
- [Workspace event subscriptions](../../docs-portal/content/api/workspace-event-subscriptions.mdx)
- `specs/957-workspace-events/spec.md`

## Audience Pulse

Owns the saved 30-day dashboard analysis that groups recurring conversation
topics, identifies recurring content gaps from grounding evidence, proposes
content to write, and opens bounded evidence or a seeded document draft in the
existing dashboard surfaces. The report also counts the whole window by answer
status, by UTC day, and by channel, against the 30 days before it, and keeps the
operator's state on its content queue: topics marked "not for us" and documents
drafted from a topic. It reports how routines did in the window from routine run
history: runs started and how they ended, the steps runs reached and stopped at,
and the runs started after a no-answer. It also owns the topic census: an exact
clustering of every eligible visitor question in an analysis window into
topics, with topic identity (survived, split, merged, emerged, dissolved)
tracked across analyses so growth and decline are attributable rather than
guessed. See [Topic Census](./topic-census.md) for the full pipeline.

Should not affect chat or retrieval behavior, write Knowledge Base content,
expose a new external MCP tool, or restate the eligibility and facet-storage
rules the Chat and Facet Extraction Jobs modules already own. It reads
history and facets through narrow ports, clusters and names topics with
`@radioso/census` and the workspace's model tiers, and stores a snapshot and
census runs in Postgres.

Public surfaces and contracts:

- `backend/src/modules/audiencePulse/contracts.ts`
- `backend/src/modules/audiencePulse/contracts/topicCensus.ts` (`TopicRepositoryPort` and the run/topic/membership/transition input shapes)
- `backend/src/modules/audiencePulse/contracts/topicLabel.ts` (`TopicNamingPort`, `TopicLabelPrivacyAuditPort`)
- `backend/src/modules/audiencePulse/composition.ts`
- `backend/src/modules/audiencePulse/contracts/history.ts` (`AudiencePulseHistorySource`, including `readPeriodOutcomes`, the text-free per-question outcomes of the previous window; `AudiencePulseQuestionSource.readQuestions`, a topic's listed questions by id under the same eligibility)
- `backend/src/modules/audiencePulse/contracts/routines.ts` (`AudiencePulseRoutineRunSource`, run counts by step id and the stopped-run page, implemented by `RoutineRunReportRepository` in `db/repositories/routineRunRepository.ts`; `AudiencePulseRoutineCatalog`, routine and step names from the releases runs used, implemented by `infra/routineCatalog.ts` over `AgentRevisionRuntimeRepository.readRoutineReleases` and the live routine)
- `backend/src/modules/audiencePulse/routes.ts` (`GET|POST /api/v1/quality/audience-pulse`, `GET /api/v1/quality/audience-pulse/refresh-status`, `POST /api/v1/quality/audience-pulse/evidence-anchor`, `GET /api/v1/quality/audience-pulse/topics/:topicId/questions`, `GET /api/v1/quality/audience-pulse/routines/:routineId/stopped-runs`, `PUT|DELETE /api/v1/quality/audience-pulse/topics/:topicId/dismissal`, and `POST /api/v1/quality/audience-pulse/topics/:topicId/drafts`)
- `frontend/components/dashboard/audience-pulse-view.tsx` (read, refresh, the conversation drawer it opens in place on a question, with `audience-pulse/drawer-selection.ts` following the drawer to a visitor's other conversations, and the draft handoff) over `frontend/components/dashboard/audience-pulse/` (`pulse-report.tsx` composes tiles, the answer split, the topics table, Routines, By channel, Content to write, and the footer; `routines-section.tsx`, `routine-detail.tsx`, and `use-routine-stopped-runs.ts` list routines, open one onto its steps, and page its stopped runs; `topic-question-list.tsx` and `use-topic-questions.ts` page a topic's full list; `use-topic-dismissals.ts` saves "not for us" behind an optimistic choice)
- `frontend/lib/api-audience-pulse.ts` (including `listTopicQuestions`, `listRoutineStoppedRuns`, `dismissTopic`, `restoreTopic`, and `linkTopicDraft`)
- `frontend/lib/audience-pulse-routines.ts` (pure routine figures: the tile, the rows, step reach, and the 20-run floor on a completion change)
- `frontend/lib/audience-pulse-figures.ts` (pure figures: the answer split shared by the window and each topic, tile deltas, the 50-question sample floor, topic comparison, filters and sorting, the Other row, the channel flag) and `frontend/lib/audience-pulse-queue.ts` (Content to write: ranking, titles and questions with their fallbacks, dismissals)
- `frontend/lib/audience-pulse-draft-seed.ts` (the seed carries its `topicId`; `linkAudiencePulseDraft` records the saved document, best-effort)
- `frontend/components/dashboard/shared/stat-tile.tsx`, `delta-chip.tsx`, and `sparkline.tsx`, the tile anatomy Quality's health row shares
- `backend/src/modules/audiencePulse/shareRoutes.ts` and `contracts/share.ts` (operator share routes under `/api/v1/quality/audience-pulse/shares`: create, list, revoke), `backend/src/app/http/routes/publicAudiencePulseShareRoutes.ts` (`GET /api/v1/public/audience-pulse-shares/:token` and `/:token/logo`, unauthenticated, noindex), and `backend/src/app/http/openapi/schemas/audiencePulseShareSchemas.ts`
- `backend/src/modules/audiencePulse/services/audiencePulseShareService.ts` (create with the fail-closed summary audit, list, revoke), `domain/shareSnapshot.ts` (the allow-list projection of a report into a frozen shared copy, no visitor text), `services/shareSummaryAuditPrompt.ts`, and `infra/modelShareSummaryAuditGateway.ts`
- `backend/src/db/repositories/audiencePulseShareRepository.ts` (`audience_pulse_shares`, token stored hashed; the view count moves only on a non-preview read), `backend/src/db/migrations/285_audience_pulse_shares.sql`, `backend/src/app/server/builders/audiencePulseShare.ts`, `backend/prompts/audience-pulse-share-summary-audit.md`
- `frontend/components/dashboard/audience-pulse/share-dialog.tsx`, `frontend/lib/api-audience-pulse-shares.ts`, and `frontend/lib/audience-pulse-share.ts` (the owner-side dialog and its client)
- `frontend/app/pulse/[token]/` (`layout.tsx`, `page.tsx`, `opengraph-image.tsx`: the public one-page report and its preview card) over `frontend/components/audience-pulse-share/`
- [Share an Audience Pulse report](../../docs-portal/content/operators/audience-pulse-sharing.mdx), the operator guide

Primary internals:

- `backend/src/modules/audiencePulse/services/audiencePulseService.ts` (refresh orchestration, the previous-period read, and the topic queue actions) and `topicQuestions.ts` (a topic's full list: the saved report's census run, `TopicRepository.listTopicMembers`, then chat's `readQuestions`)
- `backend/src/modules/audiencePulse/services/reportHydration.ts` (stored report plus rehydrated evidence plus topic state into the response) and `narrativeReuse.ts`
- `backend/src/modules/audiencePulse/domain/report.ts` and `domain/periodTotals.ts` (pure report aggregation: totals with the unclassified remainder, daily volume, channels, previous period)
- `backend/src/modules/audiencePulse/domain/routines.ts` (the routines section: run buckets, the 20 busiest routines, current and former steps within one step budget across them, the summary input) and `services/routineRuns.ts` (the read beside the census, the previous period once run history covers it, and the stopped-run page)
- `backend/src/modules/audiencePulse/services/censusService.ts` (orchestrates one census run: population, facets, clustering, naming, identity matching, persistence)
- `backend/src/modules/audiencePulse/infra/censusServiceFactory.ts`, `modelTopicNamingGateway.ts`, `modelTopicLabelPrivacyAuditGateway.ts`
- `backend/src/modules/audiencePulse/services/topicLabelPrivacyAudit.ts` (regenerate-once-then-neutral-fallback privacy pass over a generated label)
- `backend/src/modules/audiencePulse/domain/censusSeed.ts`, `topicVector.ts`
- `backend/src/modules/audiencePulse/infra/audiencePulseRefreshRateLimiter.ts`
- `backend/src/modules/chat/audiencePulseHistorySource.ts` (what counts as a question: the eligible-question query and its twin for a message already read, `isAudiencePulseQuestion`; a routine step reply, `routineStepReplySql` in `shared/infra/kysely/sqlHelpers.ts`, is left out)
- `backend/src/db/repositories/audiencePulseSnapshotRepository.ts`
- `backend/src/db/repositories/audiencePulseTopicStateRepository.ts` (`audience_pulse_topic_dismissals`, `audience_pulse_topic_drafts`)
- `backend/src/db/repositories/audiencePulseHistoryHorizonRepository.ts` (workspace creation, conversation retention, and when routine run history began, which bound the previous-period comparison)
- `backend/src/db/repositories/topicRepository.ts` (`topics`, `topic_census_runs`, `topic_memberships`, `topic_transitions`)
- `backend/src/db/migrations/135_audience_pulse_snapshots.sql`, `137_topic_census.sql`, `138_topic_transition_centroid_fallback.sql`, `263_audience_pulse_topic_state.sql`
- `backend/prompts/audience-pulse.md`, `audience-pulse-topic-naming.md`, `audience-pulse-topic-fallback.md`, `audience-pulse-topic-audit.md`

Useful searches:

- `rg "AudiencePulse|audiencePulse|audience-pulse|TopicCensus|topic_census" backend/src frontend backend/tests`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/audiencePulse tests/integration/audiencePulse tests/contract/audiencePulse`
- `cd frontend && pnpm exec vitest run tests/unit/audience-pulse-figures.test.ts tests/unit/audience-pulse-queue.test.ts tests/unit/audience-pulse-routines.test.ts`
- `cd frontend && pnpm exec vitest run tests/unit/audience-pulse-share.test.ts tests/unit/api-audience-pulse-shares.test.ts`
- `cd backend && pnpm exec vitest run tests/unit/public-audience-pulse-share-routes.test.ts` (the share service, routes, snapshot, and audit gateway tests sit in `tests/unit/audiencePulse/`; the repository test in `tests/integration/audiencePulse/`)
- `cd frontend && pnpm exec playwright test tests/e2e/audience-pulse-share.spec.ts`
- `cd frontend && pnpm exec playwright test tests/e2e/audience-pulse.spec.ts tests/e2e/audience-pulse-routines.spec.ts` (busy, quiet, and routines reports in `tests/e2e/audience-pulse-fixtures.ts`)

Related specs:

- `specs/939-continuous-content-planning/`
- `specs/956-audience-topic-census/`

## Background Jobs

Owns durable work the worker runs after a request has answered: a job kind with
a zod payload schema and a duplicate-key mode (`ignore` or `rerun`), a
`background_jobs` row claimed under a renewed lease and a deadline shorter than
it, retries with a doubling backoff, dead letters kept 14 days with their
payload dropped and only the error's class, an optional per-kind dead-letter
hook that runs in the parking transaction, and deletion on completion.
Conversation summary refresh is the first kind; a module adds one by defining
it, enqueueing through the `BackgroundJobQueue` port, and registering a handler
in composition. The substrate knows nothing about the work its handlers do.

The local worker runtime polls for due jobs every two seconds. Cloud Run serves
`POST /internal/tasks/background-jobs/drain`, called by a Cloud Task on the
background job queue when a job is written (or scheduled for a retry's due time)
and by a Cloud Scheduler recovery sweep every five minutes, which also picks up
jobs whose lease expired. `POST /internal/tasks/background-job-retention/sweep`
removes old dead letters daily.

Public surfaces and contracts:

- `backend/src/shared/background-jobs/README.md` (how to add a job kind)
- `backend/src/shared/background-jobs/index.ts` (`defineBackgroundJob`,
  `backgroundJobRequest`, `backgroundJobHandler`, `BackgroundJobQueue`,
  `BackgroundJobStore`, `BackgroundJobRuntime`)
- `backend/src/app/composition/backgroundJobs.ts` (queue, runtime, retention
  sweep) and `createDefaultBackgroundJobWake` in `defaultComposition.ts`
- `backend/src/app/composition/backgroundJobHandlers.ts` (every kind's handler,
  the list `dependencies.ts` builds the runtime over; a new kind adds an input
  field and a list entry here, and its argument in `dependencies.ts`)

Primary internals:

- `backend/src/shared/background-jobs/backgroundJobRuntime.ts`
- `backend/src/db/repositories/backgroundJobRepository.ts` (`background_jobs`,
  migration `225_background_jobs.sql`)
- `backend/src/shared/infra/cloudTasksBackgroundJobWake.ts`
- `backend/src/app/worker/backgroundJobWorkerTaskRoutes.ts`
- `backend/src/runtime/startWorkerRuntime.ts` (poll loop and retention start/stop)
- `backend/src/modules/facets/infra/facetExtractionBackgroundJobStore.ts`: a
  second `BackgroundJobStore` implementation, over a module-owned table
  (`facet_extraction_jobs`) instead of `background_jobs` — see "Facet
  Extraction Jobs" below for why and what it could not express.
- `infra/terraform/queue.tf` (`background_jobs`), `infra/terraform/scheduler.tf`
  (`background_job_recovery`, `background_job_retention`)

Operator configuration:

- `BACKGROUND_JOB_TASK_QUEUE_NAME` (with `WORKER_DISPATCH_DRIVER=cloud-tasks`)

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/background-jobs tests/unit/conversation-summary-lifecycle.test.ts`
- `backend/tests/integration/background-job-repository.integration.test.ts`

## Facet Extraction Jobs

Owns the async job spine that turns individual messages into stored facets for
the topic census: one durable job per message, the retry policy around it, and
the `message_facets` store the census reads from.

Facet extraction is batch analytics — no chat turn waits on it. The spine
knows nothing about what a facet is: extraction arrives as an injected port,
registered through application composition. With no extractor registered
neither path below is built, so queued jobs stay durable rather than being
drained into a no-op. Eligibility for a job is decided once, at enqueue time,
by `isEligibleForFacetExtraction` in the Chat module (`facetExtractionEligibility.ts`)
— the same predicate Audience Pulse reads history with, restated as a
write-time check rather than duplicated. A message becomes a routine step
reply only when its turn commits, after the job is queued, so the extractor
skips a marked message (`routine_step_reply`), the commit deletes its facet,
and `upsertFacet` writes none for it.

Per-message claiming runs on the shared generic background-job runtime
(`backend/src/shared/background-jobs/`, see that section) instead of a
bespoke poll loop: `FacetExtractionBackgroundJobStore` implements the
runtime's `BackgroundJobStore` port over the existing `facet_extraction_jobs`
table (no schema change, no row migration), and a handler registered for the
`facets.extraction` kind runs the extractor and records the outcome. Locally
the runtime's own poll loop drains it; on Cloud Run the scheduled
`POST /internal/tasks/document-processing/recover` call also drains a bounded
claim of this kind, since the queue has no push transport of its own.

Audience Pulse's workspace-scoped refresh is a different, bespoke path over
the same table, kept outside the generic runtime: the generic claim filters
by kind only, not by workspace or message window, and Audience Pulse needs a
30-day window drained in bounded, automatically chained, concurrent slices.
`FacetExtractionWorkspaceDrainWorker` runs that path; `POST
/internal/tasks/facet-extraction/drain` drains a bounded workspace slice and
schedules the next one while work remains, through
`CloudTasksFacetExtractionDrainDispatcher`. Both paths claim from the same
table with the same fencing, so they never claim the same row.

Public surfaces and contracts:

- `backend/src/modules/facets/contracts.ts` (`FacetExtractionPort`, `FacetExtractionJobStore`, `MessageFacetRepositoryPort`)
- `backend/src/modules/facets/composition.ts` (`createFacetExtractionBackgroundJobRuntime`, `createFacetExtractionWorkspaceDrainWorker`)
- `registerFacetExtraction` on the application module registration context

Primary internals:

- `backend/src/modules/facets/infra/facetExtractionBackgroundJobStore.ts` (the `facets.extraction` kind and its `BackgroundJobStore` adapter)
- `backend/src/modules/facets/services/facetExtractionWorkspaceDrainWorker.ts`
- `backend/src/modules/facets/services/facetExtractionWorkspaceDrainService.ts`
- `backend/src/modules/facets/infra/cloudTasksFacetExtractionDrainDispatcher.ts`
- `backend/src/modules/facets/services/facetExtractionService.ts` (extraction on the `"rewrite"` model tier plus embedding through `ClusteringEmbeddingPort`)
- `backend/src/db/repositories/facetExtractionJobRepository.ts` (`facet_extraction_jobs`)
- `backend/src/db/repositories/messageFacetRepository.ts` (`message_facets`)
- `backend/src/db/migrations/137_topic_census.sql` (`facet_extraction_jobs`, `message_facets`)
- `backend/src/runtime/startWorkerRuntime.ts` (`facetExtractionBackgroundJobRuntime` start/stop registration)
- `backend/scripts/dev/backfillFacetExtractionJobs.ts` (dev tool: enqueue jobs for eligible messages that predate this feature)

Operator configuration:

- `FACET_EXTRACTION_WORKER_POLL_INTERVAL_MS`, `FACET_EXTRACTION_WORKER_BATCH_SIZE`,
  `FACET_EXTRACTION_JOB_LEASE_MS`

Useful searches:

- `rg "FacetExtraction|facet_extraction|message_facets" backend/src backend/tests`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/facets`
- `cd backend && INTEGRATION_DATABASE_URL=... pnpm exec vitest run tests/integration/facets --no-file-parallelism`

Related specs:

- `specs/956-audience-topic-census/`

## Topic Census Clustering (`@radioso/census`)

Owns the pure clustering algorithms the topic census runs on: seeded k-means
over normalized vectors with a two-level base/topic hierarchy, and identity
matching that classifies each new cluster against the prior run's topics as
survived, split, merged, emerged, or dissolved.

Should not read a database, call a network, embed text, or name a cluster. It
takes `(id, text, vector)` items and prior topic memberships in, and returns
clusters, unclassified ids, and transitions out; embedding and naming are
always the caller's job (`backend/src/modules/audiencePulse`).

Public surfaces and contracts:

- `packages/census/src/index.ts` (`computeCensus`, `matchTopicIdentities`, `DEFAULT_CENSUS_OPTIONS`, `DEFAULT_TOPIC_IDENTITY_OPTIONS`)

Useful searches:

- `rg "computeCensus|matchTopicIdentities|CensusCluster|TopicTransition" packages/census backend/src`
- `rg "@radioso/census" .`

Focused checks:

- `pnpm --filter @radioso/census run typecheck`
- `pnpm --filter @radioso/census run test`

Related docs and specs:

- `docs/architecture/topic-census.md`
- `specs/956-audience-topic-census/`

## Product Eval Cases And Runs

Owns the DB-backed operator Eval surface: immutable conversation snapshots,
editable cases and assertions, recorded runs, and the stable association from
one AI-authored assistant message to one current case.

Should not decide whether a production turn needs review or mutate Quality
triage. Quality consumes only the compact case/run projection exposed through
its own verification port. The message-scoped create operation validates
authorship and replayability before its transaction creates the snapshot, case,
and association together.

Public surfaces and contracts:

- `backend/src/modules/eval/composition.ts`
- `backend/src/modules/eval/domain/types.ts`
- `backend/src/modules/eval/routes/evalRoutes.ts`
- `backend/src/modules/eval/services/evalMessageCaseService.ts`
- `backend/src/modules/eval/services/evalMessageCaseRepository.ts`
- `GET|PUT /api/v1/evals/cases/by-source-message/{assistantMessageId}`

Useful searches:

- `rg "EvalMessageCase|by-source-message|eval_message_case_associations" backend/src frontend`
- `rg "EvalSnapshot|EvalCase|EvalRun" backend/src/modules/eval`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/eval-message-case-service.test.ts tests/unit/eval-message-case-routes.test.ts tests/unit/eval-snapshot-service.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/eval-repository.integration.test.ts`

Related docs:

- `docs/quality-eval-learning-loop.md`
- `docs-portal/content/guides/evals.mdx`

## Frontend Dashboard And Public Chat

Owns dashboard views, frontend API adapters, auth and workspace contexts,
visible chat behavior, embedded chat frame, and frontend routing.

Should not duplicate backend domain rules. Frontend code should use typed API
adapters and keep tests focused on user behavior, state transitions, and data
mapping.

Primary paths:

- `frontend/components/dashboard/README.md`
- `frontend/app/`; operator-session routes sit in `frontend/app/(workspace-app)/`,
  whose layout mounts the auth and workspace providers, and visitor surfaces
  (embed, public chat) sit outside it
- `frontend/components/dashboard/`
- `frontend/components/chat/`
- `frontend/components/auth/`
- `frontend/lib/api-*.ts`
- `frontend/lib/*context*.tsx`
- `frontend/tests/unit/`
- `frontend/tests/e2e/`

Agent settings and channels entry points:

- `frontend/lib/dashboard-areas.ts` — nav areas, section ids and which agent-menu
  row (Build, Test, Channels) a section sits under; the Web chat page is section
  id `web-chat`, reached at `?tab=channels&anchor=web-chat`. An agent URL with no
  tab opens Build, Profile; Test chat is `?tab=chat`
- `frontend/components/dashboard/agent-switcher.tsx`, `area-subnavs.tsx`,
  `agent-channels-overview.tsx` and `frontend/lib/agent-channel-catalog.ts` — the
  agent menu, its Channels summary and the grouped Channels overview
- `frontend/lib/agents-context.tsx`, `agent-channels-context.tsx` and
  `agent-revision-context.tsx`, mounted by
  `frontend/components/dashboard/agent-area-providers.tsx` — the agent list and
  selection, the channel entries and the draft state, shared by the sidebar and
  the agent view
- `frontend/components/dashboard/settings/assistant-profile-section.tsx` —
  exports `AssistantProfileSection`, owning the Profile page: Name, Instructions,
  Model, and Answers. It is section id `profile`, reached at
  `?anchor=assistant-profile` (the `behavior` tab is the default and leaves the
  URL)
- `frontend/components/dashboard/settings/chat-channel-section.tsx` — exports
  `ChatChannelSection`, owning the Web chat page: Look, Wording, Footer, and the
  Where it runs placements (public link and website widget) beside a live preview
- `frontend/components/dashboard/settings/website-embed-settings-controller.tsx`
  — owns the website widget placement and persistence of every `websiteEmbed*`
  settings key

Reply blocks in the chat (#1763) entry points:

- `frontend/lib/reply-blocks.ts` — the `reply.blocks` declaration, the block kinds
  the chat draws, layout fallback, picture frame, and item links;
  `frontend/lib/api-chat-stream.ts` parses the `block` event, one block per id
- `frontend/components/chat/item-list-block.tsx` — carousel, grid and list, rendered
  by `frontend/components/dashboard/chat-message-thread.tsx`
- `cd frontend && pnpm exec vitest run tests/unit/reply-blocks.test.ts tests/unit/anonymous-chat-reply-blocks.test.tsx tests/unit/api-chat-stream.test.ts`
- `cd frontend && pnpm run test:e2e -- reply-blocks.spec.ts reply-card-selection.spec.ts`
- A routine step's cards in the Document tab:
  `frontend/components/dashboard/settings/routine-present-editor.tsx` (the step
  panel's **Show results as cards** and **Pick fills**) over
  `frontend/lib/routine-present-edits.ts`; checked by
  `tests/unit/routine-present-edits.test.ts` and `routine-document-editor.spec.ts`

Turn debug view entry points:

- `frontend/components/dashboard/turn-inspector/turn-diagnostics-panel.tsx` — the
  inline Debug panel shared by Activity and Test Chat
- `frontend/lib/turn-flow.ts` — turn envelope → **Flow** progression: phases, steps
  in execution order, tone, measured durations, folded capability steps
- `frontend/lib/activity-stage-presentation.ts` — activity-stage labels, summaries,
  and attention flags shared by the Flow and the stage list
- `frontend/lib/skill-dispatch-outcome.ts` — how a skill call ended, in words, shared
  by the Flow, the dispatch stage detail, and the routine step timeline
- `frontend/components/dashboard/turn-flow-graph.tsx` and `turn-flow-overlay.tsx` —
  the draw layer and its full-screen host
- `frontend/lib/turn-trace.ts` (`answerCoverageFromTurnTrace`) — a turn's coverage
  from its verdict stage or its summary's `answerCoverageAvailability`
- Test Chat's messages carry the ids its transcript stores them under (each side's
  history entries, and `side_started.userMessageId` for a message just sent), the
  ids the turn's trace names, so the Flow's Message and History steps resolve them;
  `TrustedTestExecutionRunnerAdapter` replays a turn under those ids
- `cd frontend && pnpm exec vitest run tests/unit/turn-flow.test.ts tests/unit/turn-trace.test.ts tests/unit/agent-test-execution-state.test.ts`

Useful searches:

- `rg "api[A-Z]|fetchJson|workspace" frontend/lib frontend/components`
- `rg "Chat|citation|embed|public chat" frontend/components frontend/tests`
- `rg "settings|retrieval|document" frontend/components/dashboard frontend/lib frontend/tests`

Frontend adapter and state helper brief:

- `frontend/lib/README.md`

Focused checks:

- `cd frontend && pnpm test`
- `cd frontend && pnpm run lint`
- `cd frontend && pnpm run test:e2e`
- `cd frontend && pnpm exec vitest run tests/unit/assistant-profile-section.test.tsx tests/unit/chat-channel-logo-field.test.tsx`
- `cd frontend && pnpm exec playwright test tests/e2e/website-embed-allow-all-origins.spec.ts tests/e2e/public-launch-grant-last-used.spec.ts`

Related docs and specs:

- `frontend/README.md`
- `specs/040-website-embed-widget/`
- `specs/008-document-list-polish/`
- `specs/043-settings-ui-refresh/`
- `specs/033-dashboard-deep-links/`

## MCP Server Package

Owns the standalone MCP server package, MCP transport, read/write tool
contracts, auth exchange helpers, policy, audit behavior, and package smoke
tests. The narrow source-proof package owns the signed wire contract used to
carry an already-digested client source from the edge to the backend; admission
policy and transport-peer resolution remain with their respective services.
`@radioso/edge-proof` is the generic HMAC-envelope primitive underneath it
(canonical payload signing, per-context derived keys, trusted-proxy-suffix
address resolution) plus the request-facts envelope schema (`radioso:edge-facts:v1`)
shared by the frontend proxy and backend for visitor request facts; it knows
nothing about MCP, conversations, or visitors.

Should not own backend product behavior. It should call backend APIs through
its adapter and generated or shared contracts.

Primary paths:

- `packages/radioso-mcp-server/src/README.md`
- `packages/radioso-mcp-server/src/`
- `packages/radioso-mcp-server/scripts/`
- `packages/radioso-mcp-server/testing/`
- `packages/radioso-mcp-server/tests/`
- `packages/radioso-mcp-server/src/tools/productDocsTools.ts` (`radioso_docs`, `radioso_doc_page`)
- `packages/radioso-mcp-server/src/tools/routineTools.ts` (one tool per exposed routine descriptor; `routineToolSchema.ts` hands the descriptor's JSON Schema to the SDK) and `src/http/sessionServerManager.ts` (servers cached per session catalog key, read once at exchange in `src/auth/authService.ts`)
- `packages/product-docs/` (the documentation corpus both surfaces read; `packages/product-docs/scripts/buildCorpus.ts` compiles `docs-portal/content` into the committed `src/generated/corpus.json` through `@radioso/docs-importer`'s MDX converter, and `pnpm --filter @radioso/product-docs run sync` refreshes it — the CI docs job and `backend`'s contract suite both fail on drift)
- `packages/mcp-source-proof/src/index.ts`
- `packages/mcp-source-proof/tests/`
- `packages/edge-proof/src/` (`envelope.ts` generic sign/verify, `edgeFacts.ts` request-facts proof, `geoHeaders.ts` well-known header names)
- `packages/edge-proof/tests/`

Useful searches:

- `rg "tool|transport|auth|audit|policy" packages/radioso-mcp-server packages/mcp-source-proof`
- `rg "MCP|mcp" docs docs-portal/content specs packages/radioso-mcp-server`

Focused checks:

- `cd packages/radioso-mcp-server && pnpm run build`
- `cd packages/radioso-mcp-server && pnpm test`
- `cd packages/radioso-mcp-server && pnpm run smoke:all`
- `cd packages/mcp-source-proof && pnpm run check`
- `cd packages/edge-proof && pnpm run check`

Related docs and specs:

- [MCP Client Setup](../mcp-client-setup.md)
- [Operator MCP OAuth Access](../operator-mcp.md)
- `packages/radioso-mcp-server/README.md`
- `specs/043-mcp-context-server/`
- `specs/061-mcp-deployment-modes/`

## n8n Community Node

Owns the `@radioso/n8n-nodes-radioso` package: the Radioso API credential and the
Radioso action node (ask an agent, search and answer from knowledge, add a
document, get a conversation), usable as an AI Agent tool.

Should not import the TypeScript SDK or any runtime dependency: n8n verifies
community nodes only when the package has none, so requests go through n8n's own
HTTP helpers. Backend and frontend never import it. Its linter is `n8n-node lint`
(the root ESLint config ignores it); it installs with npm and its own
`package-lock.json` outside the pnpm workspace, so n8n's tooling advisories stay
out of the root lockfile. It has its own CI job and provenance publish workflow.

Primary paths:

- `packages/n8n-nodes-radioso/nodes/Radioso/requests.ts` (operation to request mapping)
- `packages/n8n-nodes-radioso/nodes/Radioso/errors.ts` (HTTP status to n8n error text)
- `packages/n8n-nodes-radioso/credentials/RadiosoApi.credentials.ts`
- `.github/workflows/publish-n8n-node.yml`

Focused checks:

- `cd packages/n8n-nodes-radioso && npm ci && npm run lint && npm test && npm run build`

Every route the node calls must stay machine-eligible in
`backend/src/app/http/apiPrincipalRoutePolicy.ts`; operator reply and decision
routes are session-only, so the node does not expose them.

## TypeScript SDK

Owns the first-party TypeScript client surface, generated or synchronized API
types, and SDK package tests.

Should not define backend behavior. Backend contract changes should flow through
the API contract workflow.

Primary paths:

- `typescript-sdk/src/README.md`
- `typescript-sdk/src/`
- `typescript-sdk/README.md`
- `docs/typescript-sdk-getting-started.md`
- `docs/typescript-sdk-basic-usage.md`
- `docs-portal/content/sdk/`

Useful searches:

- `rg "export|class|interface" typescript-sdk/src`
- `rg "typescript-sdk|SDK" docs docs-portal/content specs`

Focused checks:

- `cd typescript-sdk && pnpm run sync`
- `cd typescript-sdk && pnpm run build`
- `cd typescript-sdk && pnpm test`

Related docs and specs:

- [API Contract Workflow](../api-contract-workflow.md)
- `specs/022-typescript-sdk-repo/`

## Docs Portal And Product Docs

Owns published docs, operator guides, SDK guides, architecture pages, and
settings documentation that appears in product surfaces.

Before editing `readme.md`, `docs/`, `docs-portal/content/`, or settings docs,
read [Document Writer Prompt](../document-writer-prompt.md).

Primary paths:

- `docs/`
- `docs-portal/content/`
- `docs/settings-docs/`
- `frontend/docs/settings-docs/`
- `readme.md`

Useful searches:

- `rg "term or endpoint" docs docs-portal/content readme.md`
- `rg "setting-key|operator concept" docs/settings-docs frontend/docs/settings-docs backend/src`

Focused checks:

- `cd docs-portal && pnpm run build`
- `cd docs-portal && pnpm run lint`

## Reporting

Owns dashboard-facing usage reporting: message and embedding usage trends over
a date range and granularity, and the paginated usage-details query the
Enterprise billing module's self-serve ceiling and top-up features read from.

Public surfaces and key files:

- `backend/src/modules/reporting/composition.ts`
- `backend/src/modules/reporting/routes.ts`, `usageDetailsRoutes.ts`
- `backend/src/modules/reporting/service.ts`
- `backend/src/modules/reporting/usageTrendsQuery.ts`, `usageDetailsQuery.ts`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/usage-trends-periods.test.ts`
- `cd backend && pnpm exec vitest run tests/contract/usage-trends.contract.test.ts tests/contract/usage-details.contract.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/usage-trends.integration.test.ts tests/integration/usage-details.integration.test.ts`

## Enterprise Edition

Owns commercial packages, Enterprise-specific runtime behavior, licensing, and
host-service local runtime paths.

Should keep optional behavior behind extension points. Default OSS composition
must continue to build without Enterprise packages.

Primary paths:

- `ee/`
- `backend/src/app/composition/`
- relevant `backend/src/modules/*/composition.ts` files
- `ee/packages/plan-catalog/` — the source of truth for Radioso Cloud plan numbers
  (prices, quotas, default plan, self-serve ceiling, usage-counting weights,
  top-up, the voice-minute pack and the plans that sell it (`voiceMinutes`),
  managed service, the managed-plan model set, the fastest scheduled
  website recrawl (`fastestRecrawlCadence`), whether prices include
  VAT). Entry point `src/index.ts` (`PLAN_CATALOG`, `findPlan`, `formatPrice`);
  data in `src/plans.json`, all of it public through `GET /api/v1/plans`. The
  staff-only model spend estimate (list prices, `eurPerUsd`, the conversation
  spend flag) is a separate export, `MODEL_SPEND_ESTIMATE` and
  `findModelListPrice` from `src/modelSpend.ts`, data in `src/modelSpend.json`.
  Focused test `ee/packages/plan-catalog/tests/planCatalog.test.ts`; the public
  field set is pinned in `backend-module/src/billing/plansRoutes.test.ts`.
- `ee/packages/backend-module/src/billing/` — publishes the plan catalog over
  HTTP and runs self-serve Stripe checkout, the customer portal, and the
  Stripe webhook. Entry point `applicationModule.ts`
  (`createBillingApplicationModule`, `resolveBillingConfig`), which mounts
  `plansRoutes.ts` (`createPlansRoutes`, public `GET /api/v1/plans`) and
  `billingRoutes.ts` (`createBillingRoutes`, `GET/POST /api/v1/ee/billing/*`
  — `me`, `checkout`, `portal`, `webhook`; account-session gated except the
  webhook). `stripeGateway.ts` is the narrow Stripe port the runtime and its
  tests see, and exports `STRIPE_WEBHOOK_EVENT_TYPES`, the event types billing
  acts on; `stripeSdkGateway.ts` adapts it to the `stripe` SDK.
  `planPricing.ts` maps catalog plan ↔ Stripe lookup key /
  product metadata (pure, no Stripe or DB import). `billingCustomerRepository.ts`
  owns `ee_billing_customers` and the `ee_billing_processed_events` webhook
  idempotency table via `db/eeSchema.ts`'s Kysely surface; migrator
  `billingMigrator.ts` (id `ee-billing`). `billingWebhookHandler.ts` maps a
  Stripe event to a plan assignment, a credit grant, a pack reversal, a status
  change, or a no-op outcome, one Postgres transaction per event, claiming the
  event id before any side effect so a Stripe retry is a no-op.
  `packPayments.ts` holds the payment rules every prepaid pack shares: grant
  only a paid checkout, which pack a purchase bought (the checkout's `kind`
  metadata or the invoice's `radioso_kind` / `radioso_pack`, never a price
  lookup key), one grant per checkout session or auto-top-up invoice, and the
  refunded or disputed share a reversal takes back. `topUpPacks.ts` routes each
  pack kind to its own grant and reversal: conversations on
  `usageLimits/creditLedger.ts`, voice minutes on `usageLimits/voiceBalance.ts`,
  both taking back the unspent part of one grant with the shared math in
  `usageLimits/grantReversal.ts`. Missing
  `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` degrades billing to
  `configured: false` rather than failing at boot — self-hosted installs run
  this way by default. Checkout and portal are user-initiated payment flows,
  not Ray actions, and are permanently excluded from the copilot coverage
  map. The operator CLI `stripeCatalogSyncCli.ts` (package script
  `stripe:sync`) makes a Stripe account match the catalog: products, lookup-keyed
  prices, tax defaults, the customer portal, and the webhook endpoint.
  `stripeCatalogSync.ts` is the pure planner (`desiredStripeCatalog`,
  `planStripeCatalogSync`), `stripeCatalogSyncCommand.ts` runs it (flags,
  live-mode guard, output, apply), `stripeCatalogAdmin.ts` is its narrow port, and
  `stripeSdkCatalogAdmin.ts` adapts that port to the `stripe` SDK. The two SDK
  adapters are the only files that import `stripe`. The sync is a deploy-time
  CLI with no HTTP route, so it sits outside the copilot coverage map.
  Prepaid packs: `topUpPacks.ts` names the two (`conversations`,
  `voice_minutes`) with each one's lookup key and grant, and
  `topUpPackSales` answers which packs this stack sells (no voice-minute pack
  where the host's `voicePlatform` is not offered) for checkout, auto top-up,
  `/me`, Ray's `workspace_usage_limits` (`purchasable`), the voice platform
  policy and `GET /api/v1/plans`; auto top-up (`autoTopUpRepository.ts`,
  `autoTopUpDispatcher.ts`, a `pack` column on both tables) runs for each pack
  the stack sells from the `ee-billing-auto-top-up` periodic task
  (`billingSweep.ts`, one step failing leaves the rest to run), followed, where
  voice minutes are sold, by `voiceRunOutNotifier.ts`, the once-per-run-out
  email; `voiceMinuteTopUps.ts` is the same top-up set off by a call's debit,
  and buys nothing where voice minutes are not sold. The voice
  balance itself is `usageLimits/voiceBalance.ts`
  (`ee_usage_limit_voice_balances`, `ee_usage_limit_voice_grants`), debited
  by `usageLimits/voiceTime.ts` in the transaction that records a turn's
  seconds. Focused
  tests: `planPricing.test.ts`, `billingWebhookHandler.test.ts`,
  `stripeSdkGateway.test.ts`,
  `billingWebhookVoiceMinutes.test.ts`, `topUpPacks.test.ts`, `billingSweep.test.ts`,
  `voiceMinuteTopUps.test.ts`,
  `voiceAutoTopUp.integration.test.ts`, `voiceRunOutNotifier.integration.test.ts`,
  `billingRoutes.test.ts`, `plansRoutes.test.ts`, `applicationModule.test.ts`,
  `stripeCatalogSync.test.ts`, `stripeCatalogSyncCommand.test.ts`,
  `billingCustomerRepository.integration.test.ts` (also exercises the
  migrator). Operator setup doc:
  `docs-portal/content/operators/billing-setup.mdx`.
  `ee/packages/backend-module/src/usageLimits/planCatalogSeed.ts`
  maps a catalog plan onto `ee_usage_limit_profiles` columns for the migrator
  in `usageLimitMigrator.ts`; focused test `planCatalogSeed.test.ts`.
- `ee/packages/backend-module/src/shared/requireAccountSession.ts` — the
  account-session (cookie) auth middleware shared by `usageLimits/usageLimitRoutes.ts`
  and `billing/billingRoutes.ts`. Sets `res.locals.accountId` / `.userId` /
  `.sessionId`; anything mounted under a `RouteDependencies`-shaped context
  that needs "logged-in account, not a specific workspace" reuses this rather
  than a third copy.
- `ee/packages/backend-module/src/staffConsole/` and
  `ee/packages/operator-console/` — the staff Operator Console: routes in
  `staffConsoleRoutes.ts` (`createStaffConsoleRoutes`, mounted at
  `/api/v1/ee/operator-console`), the directory read in
  `organizationDirectoryService.ts`, how staff sign in on this deployment in `staffWorkspaceSignIn.ts`, the
  Google round trip in `staffGoogleSignInRoutes.ts`, the audited and alertable
  staff events in `staffSecurityEvents.ts`, the owner bootstrap command in `staffBootstrapCli.ts`
  (never an HTTP route), and the Next.js pages and API client under
  `operator-console/src`. A route is public only if it sits above the
  `router.use(staffSessionGuard)` line in `staffConsoleRoutes.ts`. Its routes sit outside the OSS OpenAPI document the
  copilot coverage map is keyed on, and Ray serves workspace operators rather
  than staff, so the console carries no copilot descriptor. Focused tests:
  `staffConsoleRoutes.test.ts`, `staffAuthService.test.ts`,
  `staffWorkspaceSignIn.test.ts`, `staffBootstrapCommand.test.ts`,
  `organizationDirectoryService.integration.test.ts`,
  `operator-console/src/__tests__/`, and `frontend/tests/e2e/operator-console.spec.ts`
  (enterprise edition only).
- `ee/packages/backend-module/src/conversationSpend/` — model spend per
  metered customer conversation, per account and UTC month, for the console's
  directory and organization pages. `conversationSpend.ts` is the pure pricing
  (`priceConversationSpend`: the block count at the tier's current replies per
  conversation, `MODEL_SPEND_ESTIMATE` prices and rate, and the four-state flag);
  `conversationSpendService.ts` (`ConversationSpendService`) reads metered
  conversations from `ee_usage_limit_conversation_replies` and their billed token
  counts from `usage_events` on read. Focused tests: `conversationSpend.test.ts` and
  `conversationSpendService.integration.test.ts`.
- `ee/packages/backend-module/src/managedModels/` — the Enterprise
  `ManagedModelPolicy`: workspace → account → assigned plan → the catalog's
  `managedModels`. Entry point `managedModelPolicy.ts`
  (`EnterpriseManagedModelPolicy`), registered by `billing/applicationModule.ts`;
  focused test `managedModelPolicy.test.ts`. The OSS port it implements is
  `backend/src/shared/domain/managedModelPolicy.ts`, consumed by
  `backend/src/app/composition/workspaceLlmCapabilityResolver.ts`.

Useful searches:

- `rg "Enterprise|edition|license|capability" ee backend/src frontend`
- `rg "extension|capability policy|composition" ee backend/src/app/composition backend/src/modules`
- `rg "PLAN_CATALOG|plan-catalog" ee`
- `rg "StripeGateway|stripe\." ee/packages/backend-module/src/billing`

Focused checks:

- `./run-ee-dev.sh` for local Enterprise runtime
- `cd ee && pnpm run build`
- `cd ee && pnpm test`
- `pnpm --dir ee/packages/plan-catalog test`
- `pnpm --dir ee/packages/backend-module exec vitest run src/billing src/usageLimits`

Related docs and specs:

- `ee/readme.md`
- [Architecture Extension Points](../architecture-extension-points.md)
- `specs/058-ee-feature-architecture/`
- `specs/063-enterprise-usage-metering/`

## Conversation-Quality Eval Suite

Owns a committed, version-controlled suite that measures conversation quality:
routing, retrieval, grounding, directive steering, routine activation, and
clarification. It is separate from the DB-backed product eval harness in
`backend/src/modules/eval/`, which is an operator dashboard surface.

Should not own product behavior. It observes turns and scores them; it does not
change how turns are produced.

Two layers. A deterministic layer reads structured trace signal (route, skill,
routine, grounding verdict) plus retrieval and citation checks, and runs with no
model. A semantic layer (`llm_judge`) is reserved for properties a check cannot
express, such as empathy or refusal.

Primary paths:

- `backend/src/modules/eval/suite/` — case schema, trace assertions (including
  the voice-only `voice_bridge_emitted`, `voice_turn_limit_reached`,
  `voice_turn_outcome`, `reply_block` and `answer_excludes_image_url` in
  `replyBlockAssertions.ts`, and the passage assertions
  `retrieval_lexical_top_k_includes_passage`,
  `retrieval_lexical_full_matches_exclude_passage` and
  `retrieval_answer_top_k_includes_passage` in `passageAssertions.ts`, which read
  the retrieval trace's lexical stages, the answer's passages, and the passage
  texts the live runner reads through the chunk store), scoring,
  baseline diff, sampling reducer, report
- `backend/tests/fixtures/conversation-quality/sectionedPageCases.ts` — the
  `sectioned-page` cases (#1876, #1912) and their English and Italian pricing and
  help pages; `tests/unit/eval-suite/sectioned-page-cases.test.ts` holds the pages
  to the shape the cases test
- `backend/tests/fixtures/conversation-quality/replyBlockCases.ts` — the
  `reply-blocks` cases and their product and guest house pages; the live runner
  seeds their `document_images` rows after the corpus is processed
  (`evalRunnerSupport.ts`'s `seedReplyBlockImages`)
- `backend/tests/fixtures/conversation-quality/` — the dataset (corpus, seed
  routines and directives, agent, cases, `baseline.json`) and its `README.md`
- `backend/tests/fixtures/voice-eval/` — the voice cases (bridge timing, the
  turn limit, the outcome derivation), the one seed routine a hand-off case
  needs (`routines.ts`), the scripted models the searching and quick-reply
  cases run on (`scriptedBrains.ts`), and the deterministic runner that drives
  those two through a test composition's own planner and composer and the others
  through a real `VoiceTurnService` over a scripted chat backend
- `backend/scripts/runEvals.ts`, `backend/scripts/evalRunnerAdapter.ts` and
  `backend/scripts/evalRunnerSupport.ts` (the live scope, the baseline file, agent
  preparation and shutdown the runner, its tests and the deterministic harness
  share) — headless CLI that seeds fixtures (voice settings and the voice-eval routine included,
  when a voice case is selected; publishes the agent, as a review case does),
  drives text turns through `WorkbenchReplayRunner` and voice turns through
  `AppDependencies.voiceTurns` (`evalRunnerAdapter.ts`'s
  `createVoiceTurnRunnerPort`/`observeVoiceTurn`), scores, and gates on the
  baseline; every selected case must have a committed baseline entry, and
  `scopeCasesForLiveRun` keeps deterministic-only voice assertions (the ones
  only latency decides) and the cases made only of them out of the live gate
- `backend/tests/support/evalInfrastructureFailure.ts`, `backend/scripts/evalPartsRun.ts`,
  `backend/tests/support/classificationEvalRun.ts` and `documentIngestQuota.ts` — the shared
  infrastructure verdict (provider quota exhausted: stop, print partial results, exit 75, no
  baseline comparison) the three live runners use; the document worker records
  `provider_quota_exhausted` on a document job that failed for it; `EvalProviderQuotaExhaustedError` in
  `backend/src/modules/eval/suite/`
- `.github/workflows/conversation-quality-evals.yml` — nightly live run,
  voice cases included

Full-assistant runs use the same conversation turn assembly as production chat
when the Workbench runner and a full agent-config snapshot are available.
`WorkbenchReplayRunner` supplies in-memory conversation, message, routine,
clarification, and directive state adapters, so engine behavior is exercised
without writing conversation history, audit events, actions, or decisions.
Eval-driven Workbench turns carry the eval run ID and `eval` surface through
the prepared session so retrieval and model usage remain attributed to the run.
Legacy snapshots and hosts without Workbench replay configured retain the
legacy full-assistant path. `retrieval_only` runs keep the retrieval pipeline
path because they measure retrieval independently of assistant behavior.

Useful searches:

- `rg "SuiteTraceAssertion|reduceSamples|diffAgainstBaseline" backend/src/modules/eval/suite`
- `rg "conversationQualityCases|conversationQualityRoutines" backend/tests/fixtures/conversation-quality`

Focused checks:

- `cd backend && pnpm exec vitest run tests/unit/eval-suite` — deterministic
  harness (runs in normal CI), including `voice-behaviour.test.ts` and
  `eval-infrastructure-failure.test.ts`
- `cd backend && pnpm run evals:ci` — live sampled run (needs Postgres,
  `OPENAI_API_KEY`, and a running document worker); nightly, not per-PR; runs
  the voice cases against the real brain too

Related docs:

- `backend/tests/fixtures/conversation-quality/README.md`
