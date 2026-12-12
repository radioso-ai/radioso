import type { Kysely } from "kysely";

import { AuditEventRetention } from "../../db/repositories/auditEventRepository.js";
import { BackgroundJobRepository } from "../../db/repositories/backgroundJobRepository.js";
import { ConversationSummaryRetention } from "../../db/repositories/conversationSummaryRepository.js";
import { ConsentRecordRetention, ConsentWordingVersionRetention } from "../../db/repositories/routineConsentRepository.js";
import { RoutineStateRetention } from "../../db/repositories/routineStateRepository.js";
import { WorkspacePrivacySettingsRepository } from "../../db/repositories/workspacePrivacySettingsRepository.js";
import { WorkspaceEventLogRetention } from "../../db/repositories/workspaceEventLogRepository.js";
import { A2aMessageReceiptRetention, A2aTaskRetention } from "../../modules/a2a/public.js";
import { EmailRawMimeRetention } from "../../modules/emailChannel/public.js";
import { UnboundToolImageRetention } from "../../modules/toolImages/composition.js";
import { UnboundVisitorImageRetention } from "../../modules/visitorImages/composition.js";
import { createRoutineRunCloseTelemetry } from "../../modules/routines/public.js";
import {
  ConversationRetentionSweep,
  type ConversationRetentionBudget,
  type InactiveConversationErasure,
} from "../../modules/privacy/public.js";
import type { ConversationDataRetentionRule, RetentionAuditRecorder } from "../../shared/domain/conversationDataRetention.js";
import type { DB } from "../../shared/infra/kysely/types.js";
import type { AppLogger } from "../../shared/observability/logger.js";
import type { MetricsRegistry } from "../../shared/observability/metrics/metricsRegistry.js";
import type { ApplicationPeriodicTaskHandle } from "./applicationModule.js";

type ConversationDataRetentionRuleBinding = (db: Kysely<DB>) => ConversationDataRetentionRule;

/**
 * Every module's fixed retention window over conversation-derived rows that outlive their
 * conversation's own window. A module that keeps a copy of conversation content with a shorter life
 * than the conversation registers its rule here. Takes the audit recorder rather than closing over
 * one built at module scope, since the audit event rule records its own run through it.
 */
const defaultConversationDataRetentionRules = (
  audit: RetentionAuditRecorder,
  metrics: Pick<MetricsRegistry, "incrementCounter"> | null,
): readonly ConversationDataRetentionRuleBinding[] => [
  (db) => new ConversationSummaryRetention(db),
  // A routine state it deletes closes the run it held open as abandoned, counted by closer.
  (db) => new RoutineStateRetention(db, createRoutineRunCloseTelemetry(metrics)),
  // Consent proof follows the workspace's own window from its decision; a wording goes once no
  // record names it, so records come first.
  (db) => new ConsentRecordRetention(db),
  (db) => new ConsentWordingVersionRetention(db),
  (db) => new EmailRawMimeRetention(db),
  (db) => new A2aTaskRetention(db),
  (db) => new A2aMessageReceiptRetention(db),
  // Photos no message carries, 24 hours after upload; their objects go to the deletion job.
  (db) => new UnboundVisitorImageRetention(db, (trx) => new BackgroundJobRepository(trx)),
  // Pictures a skill's cards showed that no message carries, a day after they were written.
  (db) => new UnboundToolImageRetention(db, (trx) => new BackgroundJobRepository(trx)),
  // The workspace event log's 30 days, across every workspace; an event goes sooner with its conversation.
  (db) => new WorkspaceEventLogRetention(db),
  (db) => new AuditEventRetention(db, audit),
];

/** The registration id the worker task route runs it by, and the Cloud Scheduler job names. */
const CONVERSATION_RETENTION_TASK_ID = "conversation-retention";
/** The poll worker's cadence; the Cloud Scheduler job in `infra/terraform/scheduler.tf` matches it. */
const CONVERSATION_RETENTION_INTERVAL_MS = 15 * 60 * 1_000;

export const createConversationRetentionSweep = (deps: {
  db: Kysely<DB>;
  erasure: InactiveConversationErasure;
  audit: RetentionAuditRecorder;
  logger: Pick<AppLogger, "info" | "warn">;
  metrics: Pick<MetricsRegistry, "incrementCounter"> | null;
  rules?: readonly ConversationDataRetentionRuleBinding[];
  clock?: () => Date;
  budget?: Partial<ConversationRetentionBudget>;
}): ConversationRetentionSweep => new ConversationRetentionSweep({
  policies: new WorkspacePrivacySettingsRepository(deps.db),
  erasure: deps.erasure,
  rules: (deps.rules ?? defaultConversationDataRetentionRules(deps.audit, deps.metrics)).map((bind) => bind(deps.db)),
  clock: deps.clock ?? (() => new Date()),
  logger: deps.logger,
  metrics: deps.metrics,
  ...(deps.budget ? { budget: deps.budget } : {}),
});

/**
 * The sweep as a periodic task: the poll worker runs it on its interval, and the push worker's
 * `/internal/tasks/periodic-tasks/:taskId/run` route runs it when Cloud Scheduler calls. A run with a
 * failed batch rejects, so the scheduled call is reported as failed instead of as done.
 */
export const conversationRetentionPeriodicTask = (sweep: Pick<ConversationRetentionSweep, "run">): {
  id: string;
  intervalMs: number;
  handle: ApplicationPeriodicTaskHandle;
} => ({
  id: CONVERSATION_RETENTION_TASK_ID,
  intervalMs: CONVERSATION_RETENTION_INTERVAL_MS,
  handle: {
    run: async () => {
      const result = await sweep.run();
      if (result.failed > 0) {
        throw new Error(`Conversation retention sweep left ${result.failed} failed batch(es) for the next run`);
      }
    },
  },
});
