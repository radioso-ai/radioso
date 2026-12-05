import type { ConnectorLogger } from "@radioso/connector-api";

import { classifyDatabaseConnectionFailure } from "../../../../shared/infra/databaseConnectionFailure.js";
import { pgErrorMeta } from "../../../../shared/infra/kysely/sqlHelpers.js";
import { failureFieldsOf } from "../../../../shared/observability/errorClass.js";
import type { WhatsAppMessageHandler } from "./whatsappMessageHandler.js";
import type { WhatsAppPersistencePort } from "./whatsappPersistence.js";
import { findInboundMessageInPayload } from "./whatsappWebhook.js";

// A SQLSTATE ("57P01") or a socket errno ("ECONNRESET"); anything else could carry text and is dropped.
const ERROR_CODE_SHAPE = /^[A-Z0-9_]{2,32}$/;

/**
 * What a failure was, for a log line: its class, the bounded connection-failure reason when the
 * database connection was the problem, and the SQLSTATE or errno it carries. Never the message.
 */
export const failureCauseOf = (error: unknown): Record<string, string | number> => {
  const connection = classifyDatabaseConnectionFailure(error);
  const code = pgErrorMeta(error).code;
  return {
    ...failureFieldsOf(error),
    ...(connection ? { reason: connection.kind === "unavailable" ? connection.reason : "pool_exhausted" } : {}),
    ...(code && ERROR_CODE_SHAPE.test(code) ? { sqlstate: code } : {}),
  };
};

/** A failure that repeats this many sweeps in a row stops reading as a blip and is logged as an error. */
const ESCALATE_AFTER_CONSECUTIVE_FAILURES = 3;

type SweepPersistence = Pick<WhatsAppPersistencePort, "claimRecoverableInboundLogs" | "updateMessageLogStatus">;
type SweepHandler = Pick<WhatsAppMessageHandler, "holds" | "handleInboundMessage">;

interface RecoverySweepDeps {
  connectorId: string;
  persistence: SweepPersistence;
  messageHandler: SweepHandler;
  logger: ConnectorLogger;
  leaseMs: number;
}

/**
 * Hands the unanswered inbound messages nobody is working on to the message handler. A message that
 * cannot be handed over is logged and skipped, so one bad row never keeps the others waiting out a
 * lease; the claim itself throws, since nothing was claimed.
 */
export const recoverPendingInboundMessages = async (deps: RecoverySweepDeps): Promise<void> => {
  const { connectorId, persistence, messageHandler, logger } = deps;
  const pendingLogs = await persistence.claimRecoverableInboundLogs(deps.leaseMs);
  if (pendingLogs.length > 0) {
    logger.info({ connectorId, messageLogIds: pendingLogs.map((log) => log.id) }, "WhatsApp recovery claimed unanswered inbound messages");
  }
  let failed = 0;
  for (const log of pendingLogs) {
    try {
      if (messageHandler.holds(log.wamid)) {
        continue;
      }
      const message = findInboundMessageInPayload(log.workspaceId, log.payload, log.wamid);
      if (!message) {
        await persistence.updateMessageLogStatus(log.wamid, "failed", "Unable to recover inbound payload after restart");
        logger.warn({ connectorId, messageLogId: log.id }, "WhatsApp recovery skipped malformed inbound payload");
        continue;
      }
      await messageHandler.handleInboundMessage(message);
    } catch (error) {
      failed += 1;
      logger.warn(
        { connectorId, messageLogId: log.id, phase: "hand_over", ...failureCauseOf(error) },
        "WhatsApp recovery could not hand over an inbound message; it is taken again once its lease runs out",
      );
    }
  }
  if (failed > 0) {
    logger.warn({ connectorId, claimed: pendingLogs.length, failed }, "WhatsApp recovery sweep left messages for a later sweep");
  }
};

/** Counts failed sweeps in a row, so a blip logs as a warning and a persistent failure as an error. */
export class RecoverySweepFailureLog {
  private consecutive = 0;

  constructor(
    private readonly connectorId: string,
    private readonly logger: ConnectorLogger,
  ) {}

  succeeded(): void {
    this.consecutive = 0;
  }

  failed(error: unknown): void {
    this.consecutive += 1;
    const fields = { connectorId: this.connectorId, phase: "claim", consecutiveFailures: this.consecutive, ...failureCauseOf(error) };
    if (this.consecutive >= ESCALATE_AFTER_CONSECUTIVE_FAILURES) {
      this.logger.error(fields, "WhatsApp recovery sweep failed");
    } else {
      this.logger.warn(fields, "WhatsApp recovery sweep failed; the next sweep retries");
    }
  }
}

interface RecoverySweepScheduleDeps {
  connectorId: string;
  logger: ConnectorLogger;
  intervalMs: number;
  sweep: () => Promise<void>;
}

/**
 * Runs the sweep once now and then on every interval, never overlapping, whatever a sweep throws:
 * a database blip at startup or on a tick is logged and the next tick retries. `stop` clears the
 * timer and resolves once a running sweep finishes.
 */
export const startRecoverySweeps = async (deps: RecoverySweepScheduleDeps): Promise<{ stop: () => Promise<void> }> => {
  const failures = new RecoverySweepFailureLog(deps.connectorId, deps.logger);
  let running: Promise<void> | undefined;
  const run = (): Promise<void> => {
    running = deps.sweep()
      .then(() => failures.succeeded())
      .catch((error) => failures.failed(error))
      .finally(() => { running = undefined; });
    return running;
  };
  await run();
  const timer = setInterval(() => {
    if (!running) {
      void run();
    }
  }, deps.intervalMs);
  return {
    stop: async () => {
      clearInterval(timer);
      await running;
    },
  };
};
