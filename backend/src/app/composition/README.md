# Application Composition

Application composition assembles the default runtime. Start here when a change
adds or swaps adapters, registries, lifecycle hooks, sinks, capability policies,
storage implementations, worker dispatchers, providers, or optional modules.

For the broader repository map, see
[`docs/architecture/code-map.md`](../../../../docs/architecture/code-map.md).

## Boundaries

Composition knows how implementations are selected and wired for the running
application.

Composition should not own product rules, domain decisions, validation details,
or user-facing behavior. Domain modules expose narrow construction helpers;
composition calls them and assembles the result.

## Read First

- `defaultComposition.ts`: baseline OSS application wiring.
- `abuseControl.ts`: selects the Postgres counter or the Redis counter with Postgres failover.
- `applicationModule.ts`: module registration shape. Besides its `register*`
  calls, the registration context carries `voicePlatform`, whether any voice
  runtime this stack wires runs calls on Radioso's own vendor account;
  `voicePlatformOffer` in `voiceChannel.ts` decides it, and Enterprise billing
  sells voice minutes only where it is offered.
- `builtIn/`: built-in module registrations for optional surfaces that ship
  with the default app.
- `workspaceLlmCapabilityResolver.ts`: workspace-scoped LLM capability wiring. Precedence is agent override → workspace preference → env default, then a registered `ManagedModelPolicy` (`shared/domain/managedModelPolicy.ts`, `registerManagedModelPolicy`) may replace the candidate for a workspace that holds no key of its own for the candidate provider; a workspace key for that provider keeps the candidate, and removing the key restores the managed selection. A chat, rewrite, or rerank selection the workspace cannot run (on an Azure platform endpoint, a model with no deployment) runs the capability's env default instead; `resolve` logs one warning per call, `resolveSelection` reports the substitute without warning. Embeddings never swap. `resolvedBy` on the result names the winning model-selection step.
- `workspaceModelAvailability.ts`: which models a workspace can run — any model on a provider it holds its own key for, otherwise the catalog models the platform key serves (`shared/infra/llm/platformModelAvailability.ts`, derived from `ResolvedLlmConfig.openAIPlatformEndpoint`). `documentRetrievalGraph.ts` builds one instance and hands it to the resolver (what a call runs), the settings and agent write paths, and bundle import (`shared/domain/workspaceModelAvailability.ts`).
- `backend/src/modules/*/composition.ts`: module-owned construction helpers.
- `agentSkillKindRuntimes.ts`: each agent skill kind's runtime, as the module that
  owns the kind declares it. `builtIn/agentSkillTurnSkillProvider.ts` builds
  agentSkills' turn policy over it for chat's agent-skill turn provider, and
  `builtIn/contextResolverModule.ts` passes it, with the capability policy, to
  agentSkills' `contextResolverSkillRun`, which decides whether the resolver
  skill runs and what it runs as.
- `backgroundJobs.ts`: the durable background job queue, the runtime the worker
  drains, and the dead-letter retention sweep. Modules enqueue through the
  `BackgroundJobQueue` port and return handlers; `backgroundJobHandlers.ts`
  lists every kind's handler, and `dependencies.ts` passes that list to
  `createRuntime`. A new job kind adds an input field to `backgroundJobHandlers`
  and an entry to its list, and `dependencies.ts` passes the module's handler
  as that argument. See `backend/src/shared/background-jobs/README.md`.
- `onboarding.ts`: the onboarding brief's service and its four job handlers. It
  adapts the wizard's `readKeyPages`, the crawler's discovery, source registration
  and crawl start, pasted-text ingestion, Test Chat's keyed turns and the rewrite-tier model
  onto the ports in `modules/onboarding/contracts/reading.ts`;
  `app/server/builders/onboarding.ts` hands it the app's instances.
- `conversationErasure.ts` and `conversationRetention.ts`: every module's eraser
  for conversation-derived rows no foreign key reaches, and every module's fixed
  retention window (`ConversationDataRetentionRule`), run on its own schedule
  rather than any workspace's conversation window — a summary or routine state
  that outlives its conversation (the routine state rule closes the run a state
  still held open as `abandoned`, counted through the routine run close
  telemetry), the raw copy of an email, or audit events
  swept by age alone across every workspace. A rule may also read a workspace's
  own window for proof kept past its conversation, as the routine consent
  record and wording rules do. The retention sweep is a built-in
  periodic task (`conversation-retention`), prepended to the
  `registerPeriodicTask` entries in `dependencies.ts`, so the poll worker's
  interval loop and the push worker's `/internal/tasks/periodic-tasks/:taskId/run`
  route both run it. A module whose rows need their own fixed window registers
  its rule here; a rule whose own removal needs a record beyond the sweep's row
  count implements the rule's optional `onRunComplete`.
- `consentWithdrawal.ts`: a routine consent withdrawal's unit of work and every
  module's `MessageCopyWithholder` (`shared/domain/messageWithholding.ts`) for
  its copies of a withheld message's text: the turn's content audit, the
  coverage request, the inbound email, the photos, the conversation's summary
  and title. A module that keeps a copy of a message's text registers its
  withholder here. `bindConsentMessageWithholding` binds the messages and every
  withholder to a transaction; the chat builder hands it to the turn
  persistence, which withholds what a turn wrote after a withdrawal it raced.
- `workspaceDeletion.ts`: what deleting a workspace, or an organization with
  its workspaces, does beyond the cascade. Inside the deletion's transaction it
  hands what vendors hold (each call recording, with the workspace's vendor key
  sealed, to the `voice.recording_erasure` job) off first, then runs the
  conversation erasers and hands each workspace's stored files to the
  `documents.workspace_storage_purge` background job; after the commit it wakes
  the worker. `PersonalCredentialLifecycleRepository` runs both hooks;
  `app/server/builders/infra.ts`'s `buildPersonalCredentialLifecycleRepository`
  builds it, after the voice recording composition it hands recordings to.
  That composition's `erasureRecoveryTask` (`voice-recording-erasure-recovery`)
  is a built-in periodic task beside the conversation retention sweep.
- `websiteRecrawl.ts`: scheduled website recrawl. It adapts the usage limit
  policy's optional `getFastestRecrawlCadence` into the crawler's
  `RecrawlPlanPort` (no plan, no ceiling: `daily`), builds the cadence and
  held-page services, and wraps the crawler's `WebsiteRecrawlSweep` as the
  built-in `website-recrawl` periodic task (every 15 minutes), which
  `periodicTasks.ts` lists beside the other built-in tasks.
- `websiteCrawlAllowance.ts`: joins the registered `DocumentCapacityReadPort`
  (the account's stored documents and plan limit) with the crawled source's own
  document count into the crawler's `CrawlDocumentAllowancePort`, which caps
  every crawl `WebsiteCrawlJobService` starts (no plan, no cap).
- `conversationLockOrder.ts`: the conversation lock protocol every unit of work
  touching a conversation's ownership, held replies or mailbox policy follows,
  and the bounded deadlock retry for the units that can still meet one. Read it
  before adding a unit of work that locks any of those rows.

## Common Change Paths

- New replaceable runtime behavior: add a narrow port in the owning module,
  provide default behavior, then wire the default here.
- Optional feature behavior: register it through an application module instead
  of importing optional implementation details into routes or domain services.
- Operator copilot tools from an optional module: `registerCopilotTools` in
  `applicationModule.ts`, assembled by `copilotToolCatalog.ts`. The contribution
  declares the operation and application-primitive identities its descriptors
  cite, since this repository's public contract and owning-port registry describe
  first-party surfaces only. The catalog serves tenant operators: every
  descriptor takes a workspace-scoped invocation context and every permission
  resolves through workspace membership, so a staff principal that holds no
  membership needs its own catalog rather than a filter over this one.
- Operator copilot proposals from an optional module:
  `registerCopilotProposalAdapter` in `applicationModule.ts`.
  `copilotContributions.ts` resolves it, with the tool registrations, right after
  the infrastructure is built, and assembles the proposal target-type set the
  copilot repository, service, catalog, and routes read. A contribution that names
  a first-party or already-contributed target type stops the boot there.
- Handing a service to another module's port: adapt the service into an object
  of closures, as `websiteCrawlerIngestionPort.ts` does. Ports are structural
  interfaces, so a service instance satisfies one directly, and its methods then
  carry a `this` the consumer knows nothing about; a consumer that holds such a
  method as a value loses the receiver at runtime. Closures make the port's
  surface explicit and keep it callable however a consumer holds it.
- Capability checks: define stable capability names and keep checks close to
  the mutation or privileged workflow.
- Storage, queue, telemetry, and provider changes: keep provider-specific code
  behind adapters and select those adapters here.
- Realtime mutation acceleration: `realtimePublisherComposition.ts` selects the
  disabled no-op or the bounded producer backed by a lazy, publisher-only Redis
  adapter. It exposes only the synchronous publisher port to API/worker graphs;
  subscriber/admission clients belong to the dedicated realtime composition and
  broker adapters remain outside mutation services.
- Chat turn coordination: `conversationTurnCoordination.ts` assembles the
  cross-instance turn registry from chat's Postgres lease store and notices over
  the process's shared `PostgresNotificationListener`, and gives every runtime a
  `shutdown` that stops lease renewal.
- Public conversation events: `publicConversationEvents.ts` assembles chat's
  cross-instance event bus over a Postgres `NOTIFY` relay and the same
  listener, so a visitor's event stream hears a message whichever instance
  stored it. The listener is built with the database pool in
  `server/builders/infra.ts`, one `LISTEN` session per process for every
  channel, and closes as the last shutdown step in
  `server/closeDependencies.ts`.

## Tests

Focused starting points:

- `cd backend && pnpm run test:composition`
- `cd backend && pnpm run build`
- `cd backend && pnpm run validate:architecture` when boundaries change.

The default composition must build and run without optional Enterprise modules.
