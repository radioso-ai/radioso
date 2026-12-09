# Directives Module

Directives own **authored, standing behavioral steering** the assistant turn
matches per turn and injects into answer composition. A Directive is a
`condition → action` rule that shapes *how* the agent behaves — the standing
counterpart of a skill's transient guidance. Start here when a feature changes
how behavioral rules are declared, matched, capability-gated, or rendered into
the answer prompt.

For the broader repository map, see
[`docs/architecture/code-map.md`](../../../../docs/architecture/code-map.md).
The design rationale lives in `specs/067-conversational-directives/`.

## Boundaries

Directive writes participate in the agent draft revision through the agents
authoring boundary. This module owns directive validation and steering; it does
not publish revisions or resolve candidate state. For draft generation,
candidate selection, and publication, start at
`../agents/README.md` and `../agents/agentRevision.ts`.

The generic directive defaults now live in `@radioso/conversation-defaults`:
catalog registration, deterministic/contextual matching, prompt construction,
classification parsing, relationship resolution, and steering-rule mapping.
This backend module owns Radioso product content and host composition around
those defaults.

A Directive **steers, it never acts**: it has no executor, no `dispatch`, and no
result channel. Skills act; Directives steer. This module depends on no other
domain module (not skills, not retrieval, not chat). Chat answer turns receive
route-scoped directive candidates and the matcher through the engine input, then
resolve the engine-produced matches through the same capability and relationship
filtering used by `DirectiveSteeringPort`. Direct retrieval surfaces still use
`DirectiveSteeringPort` directly.

An operator's reversible off switch (`AuthoredDirective.enabled`) is not a
concept this module or its `Directive` contract knows about — a disabled
directive is filtered out before it is ever mapped into a `Directive`, in
`modules/agents/authoredDirectiveMapper.ts`'s `steeringDirectivesFromAuthored`,
the only supported way to turn an agent's authored directives into candidates
for the matcher. Do not reintroduce filtering here or in a new call site that
maps `authoredDirectives` directly; route it through that one helper instead.
This is a different axis from lifecycle below: `enabled` decides whether a
directive is in play at all, `lifecycle` decides how often an in-play
directive may fire.

Matching stays **stateless per turn**. Cross-turn firing policy
(`once_per_conversation` / `cooldown` / `repeatable`, the default) is an authored
`Directive.lifecycle` field enforced *outside* the matcher: the chat host loads a
conversation's firing memory, suppresses ineligible directives before matching,
and advances the memory at turn completion. A directive counts as "fired" only
when it renders into steering, not when it merely matched. The host calls the
named `partitionDirectivesByLifecycle` seam (eligible / tracked-for-capture /
suppressed split) rather than composing the eligibility primitives inline. See
`directiveLifecycle.ts` (pure eligibility + firing-state helpers + partition),
`directiveStateStore.ts` (the `DirectiveStateStore` port), the host wiring in
`../chat/services/conversationProcessTurnInput.ts` +
`../chat/services/directives/deferredDirectiveStateStore.ts` +
`../chat/services/directives/directiveSurfaceRendering.ts` (records that a later
generator ran, and spends any lifecycle budget it owed), and the
`directive_states` table (persistence in `db/repositories/directiveStateRepository.ts`).
Before matching, the state-store port reserves the conversation's lifecycle turn;
the repository renews that short lease while generation runs and atomically writes
the next state while releasing it. The reservation is separate from firing, so a
failed or non-rendered turn releases it without consuming a once/cooldown budget,
while concurrent application instances cannot render from the same baseline.

## Public Surfaces

- `public.ts`: the `Directive` contract, package re-exports for the catalog and
  matcher defaults, the `DirectiveSteeringPort`, the
  `createDirectiveSteering` composition helper, and
  `createWithholdCommitmentCheck`, the default withhold check application
  composition hands the chat turn runtime.

`SteeringRule` itself is a shared value type in
`shared/domain/steeringRule.ts` — it unifies authored Directives with
skill-emitted `SkillTransientGuidance` so the composer reads one steering set.

A rule carries the generators it addresses (`surfaces`, vocabulary in
`shared/domain/generationSurface.ts`). Rendering narrows the set to one surface
and frames it for that generator, so the follow-up question generator reads the
rules aimed at it inside its own prompt block while the answer body reads its
own. An empty scope means the answering voice. Ordering and line format live in
`@radioso/conversation-defaults`, shared with the clarifier;
`shared/infra/prompts/steeringPromptRenderer.ts` is the host adapter that
supplies each surface's framing from `backend/prompts/`. When the steering
carries a routine step's rule (a retrieval-fed routine step composing a grounded
answer), the adapter renders that rule as the controlling instruction and the
directives as subordinate guidance, as the routine step renderer does (#1351).

## Read First

- `domain.ts`: the Radioso-facing `Directive` / `DirectiveCondition` /
  `DirectiveMatch` types and steering helpers retained for backend callers.
- `packages/conversation-defaults/src/`: generic catalog registry, matcher
  defaults, parser, prompt, and relationship helpers.
- `directiveSteeringService.ts`: matches the standing set, capability-filters,
  and maps survivors to an ordered `SteeringRule[]`; chat can also reuse its
  filtering after the engine matcher has already produced matches.
- `defaultAnswerDirectives.ts`: built-in answer steering registered by
  application composition, plus the operator view of each built-in
  (`BuiltInDirectiveView`), which adds a display `title` the engine `Directive`
  does not carry. Steering tells the model the earlier rule wins a genuine
  conflict, so a built-in ranked above the authored default priority (50) that
  asks for content outranks an authored directive that withholds it (#1743).
  `concise-readable-formatting` (60) and `represent-organization` (40) ask only
  for how the answer reads; `represent-organization` has the answer speak in
  the organization's own voice, never attributing what it says to a page or
  document. It ranks below the authored default, so an authored directive at
  the default priority or above lists ahead of it, and steering gives that
  directive any conflict between them; one ranked below 40 still lists after
  it (#1959). `inline-supported-links` (90) is the exception: it asks the
  answer to include a supported link when it points the visitor to a resource,
  so it can outrank an authored "never link X" directive below 90.
  Keep any new built-in's action to how the answer reads.
- `withholdCommitmentCheck.ts`: the withhold check (#1959). A grounded answer
  types each `adherencePlan` commitment `include`, `withhold`,
  `withhold_and_include`, `style`, or `not_applicable`. A withhold kind means
  the answer to this request would state something the rule keeps out; a rule
  whose kept-out subject is in neither the request nor the Results is
  `not_applicable`. When one of the agent's own directives types a withhold
  kind, this check sends the finished answer and only those commitments to the
  turn's chat model (`backend/prompts/chat/answer-withhold-check.md`) and reads
  one typed `kept` verdict per commitment. Application directives (the
  built-ins registered in composition) never trigger it:
  `defaultComposition.ts` hands the check their names as
  `applicationDirectiveNames`. A broken commitment regenerates the answer once
  with `answer-withhold-revision.md`, which names what it broke. The review
  state machine and its outcomes (`kept`, `regenerated_kept`,
  `regenerated_broken`, `regeneration_failed`, `check_failed`,
  `regenerated_check_failed`) live in `shared/domain/directiveWithholdReview.ts`.
  The check is best-effort: a verdict that does not parse or does not name
  every commitment, or a regeneration that errors or comes back empty, lets the
  answer it has through and logs the outcome, so the check never blocks an
  answer. A shipped answer the check found breaking a commitment lists that
  directive in the turn's `unmetDirectives`; for a `withhold` commitment (one
  that asks for nothing else), a `kept` verdict removes the directive the
  answer's own grade put there.
- `../chat/services/routeScopedDirectiveSteering.ts`: host-side route enactment
  for composition-registered answer directives; it exposes the candidate catalog
  and matcher used by the conversation engine.
- `../chat/services/answerDirectiveRoutePolicy.ts`: chat-owned default route
  policy for built-in answer directives.

## Tests

- `cd backend && pnpm test -- tests/unit/directives.test.ts`
- `cd backend && pnpm test -- tests/unit/default-composition.test.ts`
- `cd backend && pnpm test -- tests/unit/directive-lifecycle-partition.test.ts` (lifecycle partition seam)
- `cd backend && pnpm test -- tests/unit/route-scoped-directive-steering.test.ts`
- `cd backend && pnpm test -- tests/unit/steering-rule.test.ts`
- `cd backend && pnpm test -- tests/unit/grounded-answer-steering.test.ts` (compose injection)
- `cd backend && pnpm test -- tests/unit/directive-trace.test.ts` (activity-trace parity)
- `cd backend && pnpm test -- tests/unit/withhold-commitment-check.test.ts tests/unit/directive-withhold-review.test.ts tests/unit/retrieval-answer-withhold-check.test.ts` (withhold check)
