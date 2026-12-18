import { agentRevisionLockKey } from "../../db/repositories/agentDraftMutation.js";
import type { AgentRepositoryPort } from "../../db/repositories/agentRepository.js";
import { AgentRevisionRepository } from "../../db/repositories/agentRevisionRepository.js";
import { OnboardingBriefRepository } from "../../db/repositories/onboardingBriefRepository.js";
import { RoutineDefinitionRepository } from "../../db/repositories/routineDefinitionRepository.js";
import { WorkspaceSetupStateRepository } from "../../db/repositories/workspaceSetupStateRepository.js";
import { DEFAULT_AGENT_LOCALE_FALLBACK, type AgentGreetingSnapshot, type AgentRecord, type AgentService } from "../../modules/agents/public.js";
import {
  starterPackApplyRequestSchema,
  type PreparedStarterPackApply,
  type StarterPackApplyOutcome,
  type StarterPackApplyService,
} from "../../modules/agentStarterPack/public.js";
import {
  JobDescriptionService,
  type JobDescriptionAgentFacts,
  type JobDescriptionAgentState,
  type JobDescriptionSigned,
  type JobDescriptionSigning,
  type JobDescriptionStaleReason,
  type JobDescriptionWrites,
} from "../../modules/onboarding/public.js";
import type { BackgroundJobQueue } from "../../shared/background-jobs/index.js";
import { validateExactContentItem } from "../../shared/domain/exactContent.js";
import { transactionAdvisoryLock } from "../../shared/infra/kysely/sqlHelpers.js";
import type { Db } from "../../shared/infra/kysely/types.js";
import type { AppLogger } from "../../shared/observability/logger.js";
import type { TelemetryService } from "../../shared/observability/telemetry/telemetryService.js";
import { starterPackTransactionOn, type StarterPackAuthoringServices } from "./agentStarterPackComposition.js";

type AgentWriters = Pick<AgentRepositoryPort, "findByIdAndWorkspaceId" | "listDirectives" | "update" | "updateDraftGreeting">;

export interface JobDescriptionCompositionInput {
  readonly db: Db;
  readonly queue: Pick<BackgroundJobQueue, "enqueueInTransaction" | "wake">;
  /** The agent's writers bound to a connection: the signing's transaction, or the pool for reads. */
  readonly agentRepositoryOn: (db: Db) => AgentWriters;
  readonly authoringServicesOn: (db: Db) => StarterPackAuthoringServices;
  readonly starterPack: Pick<StarterPackApplyService, "prepare" | "applyPrepared" | "completeApplied">;
  readonly agentWrites: Pick<AgentService, "completeExternalWrite">;
  readonly telemetry?: Pick<TelemetryService, "emit"> | null;
  readonly logger: Pick<AppLogger, "warn">;
}

type Target = Pick<JobDescriptionSigning, "workspaceId" | "agentId">;

/** The agent as the job description reads it, on whichever connection it is given. */
const readAgent = async (db: Db, agents: AgentWriters, { workspaceId, agentId }: Target): Promise<{ record: AgentRecord; state: JobDescriptionAgentState } | null> => {
  const record = await agents.findByIdAndWorkspaceId(agentId, workspaceId);
  if (!record) return null;
  const revision = await new AgentRevisionRepository(db).readState(workspaceId, agentId);
  const directives = await agents.listDirectives(agentId, workspaceId);
  const routines = await new RoutineDefinitionRepository(db).listByAgent(agentId);
  return {
    record,
    state: {
      name: record.name,
      assistantDefaultLocale: record.assistantDefaultLocale,
      published: revision !== null && revision.status !== "unpublished",
      members: {
        draftGeneration: revision?.draft.generation ?? null,
        updatedAt: record.updatedAt,
        directiveNames: directives.map((directive) => directive.name),
        routineNames: routines.map((routine) => routine.name),
      },
    },
  };
};

const packItems = (writes: JobDescriptionWrites) => [
  ...writes.directives.map(({ itemKey, directive }) => ({ itemKey, kind: "directive", directive })),
  ...(writes.routine ? [{ itemKey: writes.routine.itemKey, kind: "routine", routine: writes.routine.draft }] : []),
];

/**
 * The exact greeting as the draft stores it. A greeting the exact-content rules refuse is kept
 * switched off rather than failing the signing; the operator sees it in the greeting editor.
 */
const draftGreeting = (greeting: NonNullable<JobDescriptionWrites["greeting"]>, defaultLocale: string | null): { snapshot: AgentGreetingSnapshot; refused: string[] } => {
  const exactContent = { chips: [], variants: [{ locale: greeting.locale, body: greeting.body, chipLabels: {} }] };
  const validation = validateExactContentItem(exactContent, { agentDefaultLocale: defaultLocale ?? DEFAULT_AGENT_LOCALE_FALLBACK, availableReferenceKeys: new Set() });
  return { snapshot: { exactWordsEnabled: validation.ok, exactContent }, refused: validation.ok ? [] : validation.issues.map((issue) => issue.code) };
};

type Committed =
  | { readonly outcome: "stale"; readonly reason: JobDescriptionStaleReason }
  | { readonly outcome: "signed"; readonly previous: AgentRecord; readonly updated: AgentRecord; readonly pack: StarterPackApplyOutcome | null; readonly greetingRefused: string[] };

/** Every write of the signing, on one transaction that holds the agent's draft lock before its first read. */
const signInTransaction = (deps: JobDescriptionCompositionInput, input: JobDescriptionSigning, prepared: PreparedStarterPackApply | null): Promise<Committed> =>
  deps.db.transaction().execute(async (trx): Promise<Committed> => {
    const { workspaceId, agentId, briefId, writes } = input;
    await transactionAdvisoryLock(agentRevisionLockKey(workspaceId, agentId)).execute(trx);
    const briefs = new OnboardingBriefRepository(trx);
    const agents = deps.agentRepositoryOn(trx);
    const brief = await briefs.find({ workspaceId, briefId });
    const agent = await readAgent(trx, agents, input);
    if (!brief || !agent) return { outcome: "stale", reason: "agent_changed" };
    const reason = input.staleReason({ brief: { id: brief.id, version: brief.version, agentLanguage: brief.agentLanguage }, agent: agent.state.members });
    if (reason) return { outcome: "stale", reason };
    const signed = await briefs.sign({ briefId, expectedVersion: input.expectedBriefVersion, signedByUserId: input.signedByUserId, proposalId: input.proposalId, slotWrites: writes.slotWrites });
    if (!signed) return { outcome: "stale", reason: "brief_changed" };

    const pack = prepared ? await deps.starterPack.applyPrepared(starterPackTransactionOn(trx, deps.authoringServicesOn(trx), workspaceId, agentId), prepared) : null;
    const updated = await agents.update(agentId, workspaceId, {
      name: writes.name,
      ...(writes.assistantDefaultLocale ? { assistantDefaultLocale: writes.assistantDefaultLocale } : {}),
      customInstruction: writes.customInstruction,
    });
    const greeting = writes.greeting ? draftGreeting(writes.greeting, updated.assistantDefaultLocale) : null;
    if (greeting) await agents.updateDraftGreeting(agentId, workspaceId, greeting.snapshot);
    // The setup state's purpose belongs to the workspace's default agent.
    if ((await briefs.resolveAgentId({ workspaceId, agentId: null })) === agentId) {
      await new WorkspaceSetupStateRepository(trx).update(workspaceId, { purpose: writes.setupPurpose });
    }
    if (input.notesJob) await deps.queue.enqueueInTransaction(trx, input.notesJob);
    return { outcome: "signed", previous: agent.record, updated, pack, greetingRefused: greeting?.refused ?? [] };
  });

/**
 * Signing's unit of work. The coherence calls on the rules run first, outside any lock; every write
 * then runs on one transaction, and the follow-ups that belong after a commit run once it has.
 */
const signJobDescription = async (deps: JobDescriptionCompositionInput, input: JobDescriptionSigning): Promise<JobDescriptionSigned> => {
  const { workspaceId, agentId, briefId } = input;
  const items = packItems(input.writes);
  const pack = items.length === 0
    ? null
    : await deps.starterPack.prepare(workspaceId, agentId, { accountId: input.accountId }, starterPackApplyRequestSchema.parse({ idempotencyKey: `onboarding-bundle:${input.proposalId}`, items }));
  // A pack under this proposal committed with its signing, so the brief has moved on.
  if (pack?.kind === "replayed") return { outcome: "stale", reason: "brief_changed" };
  const prepared = pack?.apply ?? null;

  const committed = await signInTransaction(deps, input, prepared);
  if (committed.outcome === "stale") return committed;

  const followUp = async (step: string, work: () => Promise<void>) => {
    try {
      await work();
    } catch (error) {
      // The signing committed; a follow-up that fails cannot undo it.
      deps.logger.warn({ workspaceId, agentId, briefId, step, errorClass: error instanceof Error ? error.name : typeof error }, "A signed job description's follow-up failed");
    }
  };
  const applied = committed.pack;
  if (prepared && applied) await followUp("starter_pack", () => deps.starterPack.completeApplied(prepared, applied));
  await followUp("agent", () => deps.agentWrites.completeExternalWrite(workspaceId, committed.previous, committed.updated));
  await deps.queue.wake();
  if (committed.greetingRefused.length > 0) {
    deps.logger.warn({ workspaceId, agentId, briefId, issueCodes: committed.greetingRefused }, "A signed greeting was kept switched off");
  }

  const created = applied?.result.items ?? [];
  return {
    outcome: "signed",
    directiveIds: created.flatMap((item) => (item.kind === "directive" ? [item.id] : [])),
    routineId: created.find((item) => item.kind === "routine")?.id ?? null,
  };
};

/** The job description over Postgres: the agent read for its token, and the signing's unit of work. */
export const buildJobDescriptionService = (deps: JobDescriptionCompositionInput): JobDescriptionService => {
  const agents: JobDescriptionAgentFacts = {
    read: async (target) => (await readAgent(deps.db, deps.agentRepositoryOn(deps.db), target))?.state ?? null,
  };
  return new JobDescriptionService({
    briefs: new OnboardingBriefRepository(deps.db),
    agents,
    unitOfWork: { sign: (input) => signJobDescription(deps, input) },
    telemetry: deps.telemetry ?? null,
  });
};
