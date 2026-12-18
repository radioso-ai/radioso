import type { AgentRepositoryPort } from "../../db/repositories/agentRepository.js";
import { agentRevisionLockKey } from "../../db/repositories/agentDraftMutation.js";
import { AgentStarterPackApplyRepository } from "../../db/repositories/agentStarterPackApplyRepository.js";
import type { AuthoredDirectiveService } from "../../modules/agents/public.js";
import {
  ModelFallbackRoutineTextWriter,
  StarterPackApplyService,
  StarterPackDraftGenerator,
  StarterPackDraftService,
  type StarterPackApplyTransaction,
  type StarterPackNameReads,
} from "../../modules/agentStarterPack/public.js";
import type { AuditPort } from "../../modules/audit/contracts/index.js";
import type { Db } from "../../shared/infra/kysely/types.js";
import { transactionAdvisoryLock } from "../../shared/infra/kysely/sqlHelpers.js";
import type { RoutineDefinitionService, RoutineDraftAssistService } from "../../modules/routines/public.js";
import type { ModelInferencePipeline } from "../../shared/infra/llm/modelInferencePipeline.js";
import type { AppLogger } from "../../shared/observability/logger.js";
import type { TelemetryService } from "../../shared/observability/telemetry/telemetryService.js";
import type { ResponseLanguageDetector } from "../../shared/services/responseLanguageDetector.js";
import type { ChatReadiness } from "../../shared/infra/llm/chatReadiness.js";

type StarterPackNameServices = {
  authoredDirectiveService: Pick<AuthoredDirectiveService, "list">;
  routineDefinitionService: Pick<RoutineDefinitionService, "findCreateConflict">;
};

/** The name reads apply makes, through the owning services, on whichever connection they are bound to. */
const nameReadsOn = (services: StarterPackNameServices, workspaceId: string, agentId: string): StarterPackNameReads => ({
  listDirectiveNames: async () =>
    (await services.authoredDirectiveService.list(workspaceId, agentId)).map((directive) => directive.name),
  routineNameTaken: async (name) =>
    (await services.routineDefinitionService.findCreateConflict(workspaceId, agentId, name)) !== null,
});

export type StarterPackAuthoringServices = {
  authoredDirectiveService: Pick<AuthoredDirectiveService, "list" | "create" | "coherenceContextToken">;
  routineDefinitionService: Pick<RoutineDefinitionService, "findCreateConflict" | "createDraft">;
};

/**
 * A pack's writes on a transaction that already holds the agent's draft lock: the owning directive
 * and routine services bound to it, and the idempotency record beside them.
 */
export const starterPackTransactionOn = (
  trx: Db,
  services: StarterPackAuthoringServices,
  workspaceId: string,
  agentId: string,
): StarterPackApplyTransaction => {
  const applies = new AgentStarterPackApplyRepository(trx);
  return {
    ...nameReadsOn(services, workspaceId, agentId),
    coherenceContextToken: (candidates) =>
      services.authoredDirectiveService.coherenceContextToken(workspaceId, agentId, candidates),
    createDirective: async (directive, assessedCoherence) =>
      (await services.authoredDirectiveService.create(workspaceId, agentId, directive, { assessedCoherence })).directive,
    createRoutine: (routine) => services.routineDefinitionService.createDraft(workspaceId, agentId, routine),
    findApply: (idempotencyKey) => applies.findByKey(workspaceId, agentId, idempotencyKey),
    recordApply: (record) => applies.insert({ ...record, workspaceId, agentId }),
  };
};

/**
 * Transaction assembly for applying a starter pack, the same shape as the copilot's atomic
 * routine apply (`copilotRoutineAtomicApply.ts`): one unit of work, the agent's draft lock taken
 * first, and the owning directive and routine services bound to that transaction, so every
 * created item and the idempotency record commit together or not at all.
 *
 * The shared services answer the checks made before any model call: the name reads and the
 * directive coherence assessment, both outside the transaction. Inside it, the transaction-bound
 * services repeat the name reads, recompute the coherence context token, and save with the
 * verdict they are given, so no model call happens while the lock is held.
 */
export const buildStarterPackApplyService = (input: {
  db: Db;
  authoredDirectiveService: Pick<AuthoredDirectiveService, "assessCoherence" | "list">;
  authoringServicesOn: (db: Db) => StarterPackAuthoringServices;
  routineDefinitionService: Pick<RoutineDefinitionService, "completeExternalDraftMutation" | "findCreateConflict">;
  auditService?: Pick<AuditPort, "record">;
  logger?: Pick<AppLogger, "warn">;
}): StarterPackApplyService =>
  new StarterPackApplyService({
    findCompletedApply: (workspaceId, agentId, idempotencyKey) =>
      new AgentStarterPackApplyRepository(input.db).findByKey(workspaceId, agentId, idempotencyKey),
    readNames: (workspaceId, agentId) => nameReadsOn(input, workspaceId, agentId),
    assessCoherence: (workspaceId, agentId, candidates) =>
      input.authoredDirectiveService.assessCoherence(workspaceId, agentId, candidates),
    unitOfWork: {
      run: (workspaceId, agentId, work) => input.db.transaction().execute(async (trx) => {
        // The lock every directive and routine draft writer for this agent takes. Holding it from
        // the first read means the replay and name checks below cannot be invalidated by another
        // writer before this transaction commits.
        await transactionAdvisoryLock(agentRevisionLockKey(workspaceId, agentId)).execute(trx);
        return work(starterPackTransactionOn(trx, input.authoringServicesOn(trx), workspaceId, agentId));
      }),
    },
    // Apply only ever creates a routine, so its authoring audit records a create.
    afterRoutineCommitted: (workspaceId, agentId, routine) =>
      input.routineDefinitionService.completeExternalDraftMutation(workspaceId, agentId, routine, "create"),
    audit: input.auditService,
    logger: input.logger,
  });

/**
 * Assembles the starter pack draft path from existing services. Every port handed to the draft
 * service reads; the services' write methods are deliberately not exposed to it.
 */
export const buildStarterPackDraftService = (input: {
  agentRepository: Pick<AgentRepositoryPort, "findByIdAndWorkspaceId">;
  authoredDirectiveService: Pick<AuthoredDirectiveService, "list">;
  routineDefinitionService: Pick<RoutineDefinitionService, "list" | "findCreateConflict">;
  routineDraftAssistService: Pick<RoutineDraftAssistService, "draft">;
  chatInferencePipeline: Pick<ModelInferencePipeline, "complete">;
  languageDetector: ResponseLanguageDetector;
  chatReadiness: Pick<ChatReadiness, "assertChatConfigured">;
  logger: Pick<AppLogger, "info" | "warn">;
  telemetryService?: Pick<TelemetryService, "emit">;
}): StarterPackDraftService => {
  // Forwards the abort signal, so a client that disconnects stops the model call.
  const textGenerationClient = {
    complete: async (request: Parameters<ModelInferencePipeline["complete"]>[0]) => (await input.chatInferencePipeline.complete(request)).text,
  };
  return new StarterPackDraftService({
    agents: input.agentRepository,
    directives: { list: (workspaceId, agentId) => input.authoredDirectiveService.list(workspaceId, agentId) },
    routines: {
      list: (workspaceId, agentId) => input.routineDefinitionService.list(workspaceId, agentId),
      findCreateConflict: (workspaceId, agentId, name) => input.routineDefinitionService.findCreateConflict(workspaceId, agentId, name),
    },
    routineDrafter: {
      draft: (workspaceId, agentId, request, options) =>
        input.routineDraftAssistService.draft(workspaceId, agentId, request, options),
    },
    chatReadiness: input.chatReadiness,
    logger: input.logger,
    ...(input.telemetryService ? { telemetryService: input.telemetryService } : {}),
    fallbackText: new ModelFallbackRoutineTextWriter({ textGenerationClient, logger: input.logger }),
    generator: new StarterPackDraftGenerator({
      textGenerationClient,
      languageDetector: input.languageDetector,
      logger: input.logger,
      telemetryService: input.telemetryService,
    }),
  });
};
