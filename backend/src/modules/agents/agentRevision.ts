import { z } from "zod";

import { AppError, notFound } from "../../shared/domain/errors.js";
import type { ReviewedChangeEffect } from "../../shared/domain/reviewedChangeEffect.js";
import {
  exactContentItemSchema,
  validateExactContentItem,
} from "../../shared/domain/exactContent.js";
import { routineDefinitionSchema, toSafeRoutineValidationDiagnostic, validateExposureAcrossSnapshot, validateRoutineDefinition, type RoutineDefinition, type RoutineValidationResult } from "../routines/public.js";
import { CONTEXT_VARIABLE_SOURCES, type AvailableContextVariable } from "../context-variables/public.js";
import { authoredDirectiveInputSchema } from "./authoredDirectives.js";
import { canonicalGreeting, readAgentRevisionGreeting } from "./agentRevisionGreeting.js";
import { describeCandidateReleaseDiff, type CandidateReleaseChange } from "./candidateReleaseReview.js";
import { describeCandidateReleasePreview } from "./candidateReleasePreview.js";
import { sameVisitorImagesSwitch } from "./agentRevisionVisitorImages.js";
import { diffAgentRevisionSkills, redactedRevisionSkill } from "./agentRevisionSkills.js";
import { canonicalContentHash } from "../../shared/domain/canonicalContentHash.js";
import { DEFAULT_AGENT_LOCALE_FALLBACK } from "../../shared/domain/locale.js";
import { errorClassOf } from "../../shared/observability/errorClass.js";
import type { AppLogger } from "../../shared/observability/logger.js";

/**
 * How many changed items the publication approval page shows by name. Bounded and redacted like
 * every other reviewed preview; `changeCount` still reports the true total so a reviewer knows
 * when the list was cut.
 */
const PUBLICATION_REVIEW_CHANGE_LIMIT = 20;
interface CandidatePublicationReview {
  readonly changeCount: number;
  readonly changes: ReadonlyArray<CandidateReleaseChange>;
  readonly changesTruncated: boolean;
  /** Deterministic content hash of the immutable candidate snapshot this review describes. */
  readonly contentHash: string;
}

export { DEFAULT_AGENT_LOCALE_FALLBACK };

/**
 * Publishing a candidate makes the draft's current content the one customers see, and an earlier
 * publication remains reachable only by publishing again — never by this candidate's own undo. This
 * module owns that fact; the reviewed-confirmation boundary only reads it.
 */
export const agentPublicationReviewedEffect: ReviewedChangeEffect = { exposure: "live", reversibility: "reversible", metered: false };

const persistedDate = z.coerce.date();
// A routine finding takes the routine owner's safe message, which names the field, step or consent
// to fix from its structural location and never quotes authored text.
const safeRevisionDiagnostic = (diagnostic: { readonly routineId: string | null; readonly code: string; readonly location: string }): { readonly safeDiagnostic: true; readonly routineId: string | null; readonly code: string; readonly location: string; readonly message: string } => ({
  safeDiagnostic: true,
  routineId: diagnostic.routineId,
  code: diagnostic.code,
  location: diagnostic.location.slice(0, 240),
  message: diagnostic.code === "missing_exact_greeting_content"
    ? "Exact greeting content is required when exact words is enabled."
    : diagnostic.code.startsWith("missing_scoped_routine")
      ? "A directive references a routine or step that is unavailable in this revision."
      : diagnostic.routineId !== null
        ? toSafeRoutineValidationDiagnostic(diagnostic).message
        : "The agent revision contains content that is not valid for serving.",
});
const revisionConflict = (message: string): AppError => new AppError(409, "revision_conflict", message);
const authoredDirectiveSnapshotSchema = authoredDirectiveInputSchema.extend({
  id: z.string().uuid(), agentId: z.string().uuid(), createdAt: persistedDate, updatedAt: persistedDate,
}).strict();
// Stripping, not strict: every revision frozen before routines became plainly enabled or
// disabled carries a retired `status` key, and a pinned conversation re-parses its snapshot
// on every turn. Refusing the retired key would take out every in-flight conversation, while
// `enabled`'s default reads those snapshots back as enabled. The authoring
// `routineDefinitionSchema` stays strict.
const routineSnapshotSchema = routineDefinitionSchema
  .extend({ createdAt: persistedDate, updatedAt: persistedDate })
  .strip();
const contextVariableEnablementSnapshotSchema = z.object({
  id: z.string().uuid(), agentId: z.string().uuid(), variableId: z.string().uuid(),
  source: z.enum(CONTEXT_VARIABLE_SOURCES), resolverSkillId: z.string().uuid().nullable(),
  maxAgeSeconds: z.number().int().nonnegative().nullable(), resolverTimeoutMs: z.number().int().positive().nullable(),
  surfacing: z.enum(["always", "on_reference", "operator_only"]), enabled: z.boolean(),
  createdAt: persistedDate, updatedAt: persistedDate,
}).strict();
// Mirrors AgentSkillSpine (agentSkills/domain.ts) structurally, but deliberately without
// importing agentSkills' kind/invocationMode enums: agents already exports types agentSkills
// consumes (AgentSkillRepositoryPort is type-only there), and agentSkills' repository needs
// this module's snapshot-parsing helpers to project its writes into the draft snapshot, so a
// value-level import in the other direction here would create a runtime module cycle. `kind`/
// `invocationMode` stay as validated-shape-but-open strings for the same reason a frozen
// historical snapshot should not re-validate against an enum that may evolve after the
// snapshot was written; readers that need the narrower `AgentSkillSpine` type (see
// `applyAgentRevisionSnapshot`) cast at that boundary, same as this repository's own row
// mapper already does for a raw DB column.
//
// Optional on the snapshot itself (see agentSkills below) rather than required-with-a-
// backfill-migration: repository writers (AgentSkillRepository,
// AgentRevisionRepository#createCandidate) lazily seed it from the live agent_skills table
// the first time they touch a draft/candidate whose snapshot predates this field, so no batch
// migration has to touch every existing agent_drafts/agent_revisions row.
const agentSkillSnapshotSchema = z.object({
  id: z.string().uuid(), agentId: z.string().uuid(), workspaceId: z.string().uuid(),
  skillName: z.string(), kind: z.string(), invocationMode: z.string(),
  enabled: z.boolean(), targetType: z.string().nullable().optional(), targetId: z.string().nullable().optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  createdAt: persistedDate, updatedAt: persistedDate,
}).strict();
// Optional on the snapshot for the same reason as `agentSkills` above: absent means "no
// exact greeting has ever been authored/carried into this draft/revision", not "exact
// words is off with empty content" — those two states happen to read back the same way
// (see `readAgentRevisionGreeting`), but only the absent case needs no migration.
const agentGreetingSnapshotSchema = z.object({
  exactWordsEnabled: z.boolean(),
  exactContent: exactContentItemSchema.nullable(),
}).strict();

/** The four fields whose behavior is released together for an agent. */
export const agentRevisionSnapshotSchema = z.object({
  customInstruction: z.string().nullable(), directives: z.array(authoredDirectiveSnapshotSchema),
  routines: z.array(routineSnapshotSchema),
  // Cutover-only continuation closure. It never participates in draft selection,
  // candidate validation, or new-routine activation; it exists solely to resume a
  // legacy conversation whose exact non-current definition was safely identified.
  retainedRoutineDefinitions: z.array(routineSnapshotSchema).optional(),
  contextVariableEnablements: z.array(contextVariableEnablementSnapshotSchema),
  // Exact greeting content (spec 1150 Slice A). See `agentGreetingSnapshotSchema` above for
  // why this is optional rather than defaulted.
  greeting: agentGreetingSnapshotSchema.optional(),
  // Agent-selectable/routine-named skill definitions (MCP tools, webhooks, etc.), frozen
  // the same way directives/routines are so a pinned conversation's turn dispatch cannot
  // read an operator's in-flight live edit. Optional/absent means "not yet tracked for
  // this draft/revision" (see the writers above), not "this agent has no skills" — a
  // reader with an absent value must fall back to the live agent_skills table rather than
  // treat it as an empty list.
  agentSkills: z.array(agentSkillSnapshotSchema).optional(),
  // Whether visitors may attach photos in this release. The agent's own setting is the draft's
  // value; publishing freezes it here. Optional: a release that holds none takes no photos
  // (`revisionTakesPhotos`).
  visitorImagesEnabled: z.boolean().optional(),
}).strict();
export type AgentRevisionSnapshot = z.infer<typeof agentRevisionSnapshotSchema>;
export { visitorImagesSwitchChanged } from "./agentRevisionVisitorImages.js";
export type AgentGreetingSnapshot = z.infer<typeof agentGreetingSnapshotSchema>;
export const parseAgentRevisionSnapshot = (value: unknown): AgentRevisionSnapshot => agentRevisionSnapshotSchema.parse(value);
export type ContextVariableEnablementSnapshot = AgentRevisionSnapshot["contextVariableEnablements"][number];
/** One routine as a release froze it. */
export type AgentRevisionRoutineSnapshot = AgentRevisionSnapshot["routines"][number];
/** One of a release's `routines`, read without the rest of its snapshot and checked the same way. */
export const parseAgentRevisionRoutineSnapshot = (value: unknown): AgentRevisionRoutineSnapshot => routineSnapshotSchema.parse(value);
/** A release's `contextVariableEnablements`, read without the rest of its snapshot and checked the same way. */
export const parseContextVariableEnablementSnapshots = (value: unknown): ContextVariableEnablementSnapshot[] =>
  agentRevisionSnapshotSchema.shape.contextVariableEnablements.parse(value);

export { readAgentRevisionGreeting };

/**
 * A directive or routine as an operator authored it. `createdAt`/`updatedAt` record when a row was
 * written, not what it says: a save that restores earlier content moves them without changing
 * anything publishable, so the draft-dirty check and the review diff both compare without them.
 */
export const withoutWriteTimestamps = <T extends { createdAt: Date; updatedAt: Date }>(
  value: T,
): Omit<T, "createdAt" | "updatedAt"> => {
  const { createdAt: _createdAt, updatedAt: _updatedAt, ...authored } = value;
  return authored;
};

/**
 * The authorable release surface deliberately excludes cutover-only retained
 * pins. It also gives routine arrays the same priority-first ordering used by
 * draft selection, so equivalent published and draft closures compare cleanly.
 * Context-variable enablements compare as the review diff reads them: enabled
 * rows only, by their settings.
 */
const projectScopedAuthoringSnapshot = (snapshot: AgentRevisionSnapshot) => ({
  customInstruction: snapshot.customInstruction,
  directives: snapshot.directives.map(withoutWriteTimestamps),
  // createdAt orders routines of equal priority, as draft selection does, and is not compared.
  routines: [...snapshot.routines].sort((left, right) =>
    right.activation.priority - left.activation.priority ||
    left.createdAt.getTime() - right.createdAt.getTime() ||
    left.id.localeCompare(right.id)).map(withoutWriteTimestamps),
  contextVariableEnablements: snapshot.contextVariableEnablements
    .filter((enablement) => enablement.enabled)
    .map(({ variableId, source, resolverSkillId, maxAgeSeconds, resolverTimeoutMs, surfacing }) =>
      ({ variableId, source, resolverSkillId, maxAgeSeconds, resolverTimeoutMs, surfacing }))
    .sort((left, right) => left.variableId.localeCompare(right.variableId)),
  greeting: canonicalGreeting(snapshot),
});

/** Whether a draft holds exactly what a release serves: the draft-dirty check. */
export const equalScopedAuthoringSnapshots = (
  left: AgentRevisionSnapshot,
  right: AgentRevisionSnapshot,
): boolean => JSON.stringify(projectScopedAuthoringSnapshot(left)) === JSON.stringify(projectScopedAuthoringSnapshot(right))
  && sameVisitorImagesSwitch(left, right)
  && diffAgentRevisionSkills(right, left).length === 0;

/** Candidate/release validation happens after draft saves: incomplete graphs can
 * be authored, but cannot become a runnable immutable revision.
 *
 * `agentDefaultLocale` defaults to `DEFAULT_AGENT_LOCALE_FALLBACK` only so the small number
 * of pre-existing unit tests that call this without the option keep compiling; both real
 * callers (`AgentRevisionRepository#createCandidate`/`#publish`) always pass the agent's
 * live `assistantDefaultLocale`, because FR-005 requires re-checking against the *current*
 * default locale, not one frozen at authoring time. The routine consent rules (#1544) run only
 * when it is passed, against the same language.
 *
 * `publishedSnapshot` is the agent's currently published revision, when it has one: the
 * routines module's cross-snapshot exposure rules freeze a routine's tool name from the
 * revision that first published it, so the candidate is checked against what calling agents
 * already see. Both real callers pass it; a unit test of the other rules may leave it out.
 *
 * `saveTargetAttributes` are the attributes the candidate's own enablements keep, read as they are
 * now: a field's save target (#1884) is checked against them, so a release never saves to an
 * attribute it disabled or stopped keeping. Both real callers pass them. */
export const assertCandidateSnapshotIsRunnable = (
  snapshot: AgentRevisionSnapshot,
  options: {
    agentDefaultLocale?: string;
    publishedSnapshot?: AgentRevisionSnapshot | null;
    saveTargetAttributes?: ReadonlyMap<string, AvailableContextVariable>;
  } = {},
): void => {
  // Consents are checked against the agent's language as it is now, like the greeting below.
  const consentValidationContext = {
    ...(options.agentDefaultLocale === undefined ? {} : { agentDefaultLocale: options.agentDefaultLocale }),
    ...(options.saveTargetAttributes ? { saveTargetAttributes: options.saveTargetAttributes } : {}),
  };
  // A disabled routine cannot activate, so it cannot break a conversation: parking a
  // half-finished flow must not block the agent's release. Directive scope closure below
  // still spans every routine, because a tag naming a parked routine is still a real one.
  const diagnostics: Array<{ routineId: string | null; code: string; location: string; message: string }> = snapshot.routines.flatMap((routine) =>
    routine.enabled
      ? validateRoutineDefinition(routine, consentValidationContext).diagnostics.map((diagnostic) => ({ routineId: routine.id, ...toSafeRoutineValidationDiagnostic(diagnostic) }))
      : []
  );
  diagnostics.push(...validateExposureAcrossSnapshot(snapshot.routines, options.publishedSnapshot?.routines ?? []));
  const routines = new Map(snapshot.routines.map((routine) => [routine.id, routine]));
  for (const directive of snapshot.directives) {
    for (const tag of directive.tags) {
      const routineMatch = /^routine:([0-9a-f-]{36})$/iu.exec(tag);
      const stepMatch = /^step:([0-9a-f-]{36}):(.+)$/iu.exec(tag);
      if (routineMatch && !routines.has(routineMatch[1])) {
        diagnostics.push({ routineId: null, code: "missing_scoped_routine", location: `directive:${directive.id}`, message: `directive scope references a routine outside this revision: ${tag}` });
      }
      if (stepMatch) {
        const routine = routines.get(stepMatch[1]);
        if (!routine || !routine.steps.some((step) => step.stableStepId === stepMatch[2])) {
          diagnostics.push({ routineId: null, code: "missing_scoped_routine_step", location: `directive:${directive.id}`, message: `directive scope references a routine step outside this revision: ${tag}` });
        }
      }
    }
  }
  const greeting = readAgentRevisionGreeting(snapshot);
  if (greeting.exactWordsEnabled) {
    if (!greeting.exactContent) {
      diagnostics.push({ routineId: null, code: "missing_exact_greeting_content", location: "greeting", message: "Exact words is enabled for the greeting but no content is authored" });
    } else {
      const validation = validateExactContentItem(greeting.exactContent, {
        agentDefaultLocale: options.agentDefaultLocale ?? DEFAULT_AGENT_LOCALE_FALLBACK,
        // Bootstrap supplies no context variables and the greeting has no routine slots
        // (spec 1150 F4); every `{{…}}` in greeting content is therefore unknown.
        availableReferenceKeys: new Set(),
      });
      if (!validation.ok) {
        diagnostics.push(...validation.issues.map((issue) => ({ routineId: null, code: issue.code, location: `greeting.${issue.path}`, message: issue.message })));
      }
    }
  }
  if (diagnostics.length > 0) {
    throw new AppError(422, "revision_invalid", "The draft contains content that cannot be released.", { diagnostics: diagnostics.map(safeRevisionDiagnostic) });
  }
};

/**
 * The skill/capability/webhook-aware half of "can this actually serve?" — what
 * `RoutineDefinitionService.validateForServing` already knows how to check, but which
 * `assertCandidateSnapshotIsRunnable` above cannot run itself: that check is pure and
 * synchronous so the repository can call it inside its own transaction, with no workspace-scoped
 * catalog, capability policy, or webhook-destination reader in scope there. This narrow port lets
 * the revision service run the same servability check the old per-routine `publish`/`restore`
 * ran, from a layer that does have those dependencies, before a routine goes live.
 */
export interface RoutineServingValidator {
  validateForServing(workspaceId: string, routine: RoutineDefinition): Promise<RoutineValidationResult>;
  /**
   * Optional batched capability: every routine served to this method belongs to one agent, so the
   * workspace-scoped skill/capability/context-variable state a servability check needs is the same
   * for all of them and only has to be resolved once. Absent on a narrower test double (or a caller
   * that never got the batched service wired up) — `assertCandidateSnapshotIsServable` falls back to
   * one `validateForServing` call per routine when this is missing.
   */
  validateManyForServing?(
    workspaceId: string,
    routines: readonly RoutineDefinition[],
  ): Promise<Map<string, RoutineValidationResult>>;
}

/**
 * A disabled routine cannot activate, so a stale skill/capability/webhook reference on one
 * cannot break a conversation — only an enabled routine's servability blocks a release, mirroring
 * the structural check's own enabled-only scope above.
 */
const assertCandidateSnapshotIsServable = async (
  workspaceId: string,
  snapshot: AgentRevisionSnapshot,
  validator: RoutineServingValidator,
): Promise<void> => {
  const enabledRoutines = snapshot.routines.filter((routine) => routine.enabled);
  const results = validator.validateManyForServing
    ? await validator.validateManyForServing(workspaceId, enabledRoutines)
    : new Map(await Promise.all(
        enabledRoutines.map(async (routine) => [routine.id, await validator.validateForServing(workspaceId, routine)] as const),
      ));
  const diagnostics = enabledRoutines.flatMap((routine) => {
    const result = results.get(routine.id);
    return result && !result.ok ? result.diagnostics.map((diagnostic) => ({ routineId: routine.id, ...toSafeRoutineValidationDiagnostic(diagnostic) })) : [];
  });
  if (diagnostics.length > 0) {
    throw new AppError(422, "revision_invalid", "The draft contains a routine that cannot be released.", { diagnostics: diagnostics.map(safeRevisionDiagnostic) });
  }
};

export interface AgentDraft { generation: number; basePublishedRevisionId: string | null; snapshot: AgentRevisionSnapshot; updatedAt: Date; }
export interface AgentRevision {
  id: string;
  snapshot: AgentRevisionSnapshot;
  sourceDraftGeneration: number;
  sourceBasePublishedRevisionId: string | null;
  createdAt: Date;
  publishedAt: Date | null;
  /** Allocated only by a successful publication; draft generations are not releases. */
  publishedVersion: number | null;
}
export interface AgentRevisionState {
  agentId: string;
  status: "unpublished" | "draft_clean" | "draft_dirty" | "published_changed_since_draft";
  draft: Pick<AgentDraft, "generation" | "basePublishedRevisionId" | "updatedAt">;
  publishedRevision: AgentRevision | null;
  canPublish: boolean;
}
export interface PublicationResult { publicationId: string; publishedAt: Date; revisionId: string; idempotentReplay: boolean; }
interface CandidateReleaseReview { candidateRevisionId: string; basePublishedRevisionId: string | null; validation: { status: "valid" }; changes: ReadonlyArray<CandidateReleaseChange>; truncated: boolean; nextOffset: number | null; }

export interface AgentRevisionRepositoryPort {
  initializeDraft(workspaceId: string, agentId: string, customInstruction: string): Promise<void>;
  mutateDraft(workspaceId: string, agentId: string, mutate: (snapshot: AgentRevisionSnapshot) => AgentRevisionSnapshot): Promise<AgentDraft | null>;
  readDraft(workspaceId: string, agentId: string): Promise<AgentDraft | null>;
  readState(workspaceId: string, agentId: string): Promise<AgentRevisionState | null>;
  findRevision(workspaceId: string, agentId: string, revisionId: string): Promise<AgentRevision | null>;
  findRevisionByWorkspace(input: { workspaceId: string; revisionId: string }): Promise<{ agentId: string; revision: AgentRevision } | null>;
  listRevisions(workspaceId: string, agentId: string): Promise<AgentRevision[]>;
  createCandidate(workspaceId: string, agentId: string, candidate: { id: string; expectedDraftGeneration: number }): Promise<AgentRevision | "conflict">;
  publish(input: { workspaceId: string; agentId: string; actorAccountId: string | null; revisionId: string; expectedDraftGeneration: number; expectedPublishedRevisionId: string | null; idempotencyKey: string }): Promise<"conflict" | "idempotency_mismatch" | PublicationResult>;
}

/** An agent's first publication: from it on, new conversations can run on the agent. */
interface AgentFirstPublication { workspaceId: string; agentId: string }

export class AgentRevisionService {
  private readonly firstPublicationListeners: Array<(publication: AgentFirstPublication) => Promise<void>> = [];

  constructor(
    private readonly repository: AgentRevisionRepositoryPort,
    private readonly createId: () => string,
    /**
     * Optional: absent in a context with no workspace-scoped skill/capability/webhook services
     * (e.g. a unit test exercising draft/publish plumbing alone), in which case only the
     * repository's own structural + directive-scope check still runs.
     */
    private readonly routineServingValidator?: RoutineServingValidator,
    /** Where a first-publication listener's failure is logged; absent in a test that needs no log. */
    private readonly logger?: Pick<AppLogger, "warn">,
  ) {}
  /**
   * Runs `listener` after each agent's first publication, which changes what a channel may offer
   * for it (the website embed's calls, which wait for a published release). Not awaited: a
   * listener that fails never fails the publication, and is logged with ids and its error class.
   */
  onFirstPublication(listener: (publication: AgentFirstPublication) => Promise<void>): void {
    this.firstPublicationListeners.push(listener);
  }
  initializeDraft(workspaceId: string, agentId: string, customInstruction: string): Promise<void> {
    return this.repository.initializeDraft(workspaceId, agentId, customInstruction);
  }
  async mutateDraft(workspaceId: string, agentId: string, mutate: (snapshot: AgentRevisionSnapshot) => AgentRevisionSnapshot): Promise<AgentDraft> {
    const draft = await this.repository.mutateDraft(workspaceId, agentId, mutate);
    if (!draft) throw notFound("Agent draft not found");
    return draft;
  }
  async state(workspaceId: string, agentId: string): Promise<AgentRevisionState> {
    const state = await this.repository.readState(workspaceId, agentId);
    if (!state) throw notFound("Agent draft not found");
    return state;
  }
  /**
   * The greeting the agent's draft holds, which is what the dashboard edits and what the next
   * candidate freezes. Every agent has a draft row (creation and the revision migration both
   * insert one), so a missing row is the same not-found as `state`; a draft that never authored a
   * greeting reads as Automatic mode with no content.
   */
  async readDraftGreeting(workspaceId: string, agentId: string): Promise<AgentGreetingSnapshot> {
    const draft = await this.repository.readDraft(workspaceId, agentId);
    if (!draft) throw notFound("Agent draft not found");
    return readAgentRevisionGreeting(draft.snapshot);
  }
  async createCandidate(workspaceId: string, agentId: string, expectedDraftGeneration: number): Promise<AgentRevision> {
    // Checked against the current draft before the repository freezes it: a stale reference
    // (a deleted skill, a since-denied capability, a removed webhook destination) must not
    // become a candidate a reviewer is invited to publish. A benign race with a concurrent
    // draft edit is caught below anyway, by the repository's own generation guard.
    if (this.routineServingValidator) {
      const draft = await this.repository.readDraft(workspaceId, agentId);
      if (draft) await assertCandidateSnapshotIsServable(workspaceId, draft.snapshot, this.routineServingValidator);
    }
    const candidate = await this.repository.createCandidate(workspaceId, agentId, { id: this.createId(), expectedDraftGeneration });
    if (candidate === "conflict") throw revisionConflict("Agent draft changed before the candidate was created.");
    return candidate;
  }
  /**
   * The revision a test runs when the operator names none: a fresh candidate of the saved draft,
   * or the published revision when the draft holds exactly what is published. An agent that was
   * never published has only its candidate to test. The generation lets the caller fence the test
   * start against a draft edit made after the choice.
   */
  async resolveDefaultTestRevision(workspaceId: string, agentId: string): Promise<{ revisionId: string; expectedDraftGeneration: number }> {
    const state = await this.state(workspaceId, agentId);
    const expectedDraftGeneration = state.draft.generation;
    if (state.status === "draft_clean" && state.publishedRevision) return { revisionId: state.publishedRevision.id, expectedDraftGeneration };
    const candidate = await this.createCandidate(workspaceId, agentId, expectedDraftGeneration);
    return { revisionId: candidate.id, expectedDraftGeneration };
  }
  async list(workspaceId: string, agentId: string): Promise<AgentRevision[]> { await this.state(workspaceId, agentId); return this.repository.listRevisions(workspaceId, agentId); }
  async detail(workspaceId: string, agentId: string, revisionId: string): Promise<AgentRevision> {
    const revision = await this.repository.findRevision(workspaceId, agentId, revisionId);
    if (!revision) throw notFound("Agent revision not found");
    return revision;
  }
  async describeCandidateRelease(workspaceId: string, agentId: string, revisionId: string, page?: { offset?: number; limit?: number }): Promise<CandidateReleaseReview> {
    const candidate = await this.detail(workspaceId, agentId, revisionId);
    assertCandidateSnapshotIsRunnable(candidate.snapshot);
    const base = candidate.sourceBasePublishedRevisionId ? await this.detail(workspaceId, agentId, candidate.sourceBasePublishedRevisionId) : null;
    return { candidateRevisionId: candidate.id, basePublishedRevisionId: candidate.sourceBasePublishedRevisionId, validation: { status: "valid" }, ...describeCandidateReleaseDiff(base?.snapshot ?? null, candidate.snapshot, page) };
  }
  /**
   * A bounded, redacted change summary plus a content hash of the exact immutable candidate a
   * publication review binds to. Reuses `describeCandidateReleaseDiff`'s existing per-field
   * redaction (it already strips `agentSkills` config and clips long text) rather than the
   * reviewed-operation boundary re-deriving a diff of its own from the raw snapshot.
   */
  async describeCandidatePublicationReview(workspaceId: string, agentId: string, revisionId: string): Promise<CandidatePublicationReview> {
    const candidate = await this.detail(workspaceId, agentId, revisionId);
    assertCandidateSnapshotIsRunnable(candidate.snapshot);
    const base = candidate.sourceBasePublishedRevisionId ? await this.detail(workspaceId, agentId, candidate.sourceBasePublishedRevisionId) : null;
    const all = describeCandidateReleaseDiff(base?.snapshot ?? null, candidate.snapshot, { limit: Number.MAX_SAFE_INTEGER });
    const changes = all.changes.slice(0, PUBLICATION_REVIEW_CHANGE_LIMIT);
    return {
      changeCount: all.changes.length,
      changes,
      changesTruncated: all.changes.length > PUBLICATION_REVIEW_CHANGE_LIMIT || all.truncated,
      // The snapshot may carry live `Date` values (e.g. directive/routine `createdAt`); round-trip
      // through JSON first so the hash commits to the same plain values `JSON.stringify` would
      // already reduce them to, rather than teaching the canonical hasher about domain types.
      contentHash: canonicalContentHash(JSON.parse(JSON.stringify(candidate.snapshot)) as unknown),
    };
  }
  /** The readable face of `describeCandidatePublicationReview`: named changes an operator can read, bounded to `limit` rows. */
  async describeCandidatePublicationPreview(workspaceId: string, agentId: string, revisionId: string, limit: number) {
    const candidate = await this.detail(workspaceId, agentId, revisionId);
    const base = candidate.sourceBasePublishedRevisionId ? await this.detail(workspaceId, agentId, candidate.sourceBasePublishedRevisionId) : null;
    return describeCandidateReleasePreview(base?.snapshot ?? null, candidate.snapshot, limit);
  }
  async readCandidateReleaseChange(workspaceId: string, agentId: string, revisionId: string, input: { field: "customInstruction" | "greeting" | "directives" | "routines" | "contextVariableEnablements" | "agentSkills"; id: string; side: "before" | "after"; offset: number; limit: number }): Promise<{ text: string | null; nextOffset: number | null; totalLength: number }> {
    if (!Number.isInteger(input.offset) || input.offset < 0 || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > 2000) throw new AppError(400, "invalid_release_review_chunk", "Invalid release review chunk range.");
    const candidate = await this.detail(workspaceId, agentId, revisionId);
    const base = candidate.sourceBasePublishedRevisionId ? await this.detail(workspaceId, agentId, candidate.sourceBasePublishedRevisionId) : null;
    // Instructions and the greeting are one value per agent; the other fields are collections of ids.
    const { field } = input;
    const isAgentLevel = field === "customInstruction" || field === "greeting";
    if (isAgentLevel && input.id !== "agent") throw new AppError(404, "release_review_change_not_found", "Release review change was not found.");
    const beforeCollection = isAgentLevel ? [] : (base?.snapshot[field] as ReadonlyArray<{ id: string }> | undefined) ?? [];
    const afterCollection = isAgentLevel ? [] : (candidate.snapshot[field] as ReadonlyArray<{ id: string }> | undefined) ?? [];
    if (!isAgentLevel && !beforeCollection.some((entry) => entry.id === input.id) && !afterCollection.some((entry) => entry.id === input.id)) throw new AppError(404, "release_review_change_not_found", "Release review change was not found.");
    const snapshot = input.side === "before" ? base?.snapshot : candidate.snapshot;
    const value = field === "customInstruction"
      ? snapshot?.customInstruction ?? null
      : field === "greeting"
        ? (snapshot ? readAgentRevisionGreeting(snapshot) : null)
        : (input.side === "before" ? beforeCollection : afterCollection).find((entry) => entry.id === input.id) ?? null;
    if (value === null) return { text: null, nextOffset: null, totalLength: 0 };
    const safeValue = field === "agentSkills" && typeof value === "object"
      ? redactedRevisionSkill(value as NonNullable<AgentRevisionSnapshot["agentSkills"]>[number])
      : value;
    const full = typeof safeValue === "string" ? safeValue : JSON.stringify(safeValue);
    return { text: full.slice(input.offset, input.offset + input.limit), nextOffset: input.offset + input.limit < full.length ? input.offset + input.limit : null, totalLength: full.length };
  }
  async publish(workspaceId: string, agentId: string, actorAccountId: string | null, input: { revisionId: string; expectedDraftGeneration: number; expectedPublishedRevisionId: string | null; idempotencyKey: string }): Promise<PublicationResult> {
    // A candidate is checked for servability when it is created, but the workspace can still
    // move under it before it is published (a skill deleted, a capability revoked, a webhook
    // destination removed) — old `restore` re-checked at exactly this moment, so publish does
    // too. Skipped for a revision that is already the published one: that publish call can only
    // be an idempotent replay, which must keep returning its original result regardless of what
    // has changed in the workspace since.
    if (this.routineServingValidator) {
      const revision = await this.repository.findRevision(workspaceId, agentId, input.revisionId);
      // An older revision can be retried after another revision becomes current. It is still
      // already published, and the repository will return its saved idempotency result (or an
      // idempotency conflict), so current workspace dependencies must not revalidate it first.
      if (revision && revision.publishedAt === null) {
        await assertCandidateSnapshotIsServable(workspaceId, revision.snapshot, this.routineServingValidator);
      }
    }
    const result = await this.repository.publish({ workspaceId, agentId, actorAccountId, ...input });
    if (result === "idempotency_mismatch") throw revisionConflict("This idempotency key was already used for another publication command.");
    if (result === "conflict") throw revisionConflict("The agent draft or published revision changed before publication.");
    // The repository published only if no revision was published before, when that is what the command expected.
    if (!result.idempotentReplay && input.expectedPublishedRevisionId === null) {
      for (const listener of this.firstPublicationListeners) {
        void Promise.resolve().then(() => listener({ workspaceId, agentId })).catch((error: unknown) => {
          this.logger?.warn({ workspaceId, agentId, errorClass: errorClassOf(error) }, "Agent first-publication listener failed");
        });
      }
    }
    return result;
  }
}
