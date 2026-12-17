# Onboarding Module

Onboarding owns what "set up" means for a workspace: the five setup outcomes (job
description signed, reading finished, hand-off tested, live, first conversation)
and the onboarding state a workspace is in. Start here when a change alters how an
outcome is derived or what a setup consumer reads. The briefs, sources and the
interview that fill the job description arrive in later changes; their tables
(`onboarding_briefs`, `onboarding_brief_sources`, `onboarding_brief_slots`) exist
and the outcomes already read them.

For the broader repository map, see
[`docs/architecture/code-map.md`](../../../../docs/architecture/code-map.md).
The design is in `specs/1153-colleague-onboarding/spec.md`. The setup API is
documented in `docs-portal/content/api/workspace-setup.mdx`.

## Boundaries

- **Rules live here, rows do not.** `setupOutcomes.ts` turns facts into outcomes
  and onboarding state with pure functions. It never reads a table.
- **Two ports feed it, both in `contracts/setupOutcomes.ts`.**
  `SetupOutcomeFactsStore` answers with the facts of one workspace's setup agent;
  `src/db/repositories/setupOutcomeFactsRepository.ts` implements it over Postgres.
  `HandOffDestinationPort` asks whether a hand-off would reach anyone; composition
  implements it over `ConfiguredContactDeliveryResolver`, so the owner fallback
  counts as a destination.
- **One port goes out.** `SetupOutcomesReader` is what the workspace summary, the
  setup-state route and Ray's context read. `app/composition/setupOutcomes.ts`
  wires the service over both ports.
- **It imports only `shared/` and its own contracts.** It never imports
  `operatorCopilot`. Ray renders the outcomes through `deriveSetupGuidance`, to
  which it passes the outcomes that have a dashboard surface.

## What the outcomes mean

- The setup agent is the agent of the workspace's open brief, else the default
  agent, else none (every outcome `todo`).
- `first_conversation` counts a production conversation on `anonymous` or
  `website_embed` with an assistant message that is not a teammate's takeover
  reply. Test Chat, Ray's probe turns and API channels never count.
- `hand_off_tested` reaches `in_progress` at most. Its detail reports the latest
  production notice (`notice_sent`, `mail_not_sent` for the `log` driver's
  `not_dispatched`, `notice_refused`).
- `onboarding.state` is `eligible` (no brief, not dismissed, nothing published,
  nothing counted), `open`, `done` or `ineligible`.

## Public Surfaces

- `public.ts`: the contract types, `SetupOutcomesService`, `deriveSetupOutcomes`,
  `deriveSetupGuidance`.
- `contracts/setupOutcomes.ts`: the outcome ids, states, details and the ports.

## Tests

- `cd backend && pnpm exec vitest run tests/unit/onboarding` (outcome derivation and guidance)
- `cd backend && pnpm exec vitest run tests/unit/workspace-summary-setup-signals.test.ts tests/unit/operatorCopilot/copilot-setup-context.test.ts`
- `cd backend && pnpm exec vitest run tests/integration/setup-outcomes.integration.test.ts` (needs `INTEGRATION_DATABASE_URL`; the first-conversation rule, hand-off deliveries, material and brief reads against Postgres)
