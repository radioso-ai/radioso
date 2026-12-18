import { createSignedWebhookHeaders } from "../../shared/infra/http/signedWebhook.js";
import { AgentRepository } from "../../db/repositories/agentRepository.js";
import { TestNoticeRepository } from "../../db/repositories/testNoticeRepository.js";
import { WorkspaceRepository } from "../../db/repositories/workspaceRepository.js";
import {
  NoticeReceiptTokenSigner,
  NoticeReceipts,
  NoticeTestService,
  noticeTestRefusalError,
  TestNoticeAdmission,
  type NotificationDeliveryRecorderPort,
  type NotificationRecipientPolicyPort,
} from "../../modules/operatorNotifications/public.js";
import type { AuditService } from "../../modules/audit/contracts/index.js";
import type { Database } from "../../shared/infra/database.js";
import type { AppLogger } from "../../shared/observability/logger.js";
import type { MetricsRegistry } from "../../shared/observability/metrics/metricsRegistry.js";
import type { TelemetryService } from "../../shared/observability/telemetry/telemetryService.js";
import type { Env } from "../config/env.js";
import type { MailTransportPort } from "./applicationModule.js";
import type { NotificationRecipientStateRepository } from "../../db/repositories/notificationRecipientStateRepository.js";
import type { UsageLimitPolicy } from "../../shared/domain/usageLimitPolicy.js";
import {
  buildContactDeliveryResolver,
  buildNotificationDeliveryReader,
  buildNotificationDeliveryRecorder,
  buildOperatorNoticeDestinationsReader,
} from "./contactDelivery.js";
import { buildContactWebhookClient } from "./contactWebhookClient.js";
import { publicApiBaseUrl } from "./publicApiBase.js";

const receiptSigner = (env: Pick<Env, "SESSION_COOKIE_SECRET">): NoticeReceiptTokenSigner =>
  new NoticeReceiptTokenSigner(env.SESSION_COOKIE_SECRET);

/**
 * The test notice: it resolves the destination through the same resolver a real hand-off uses, so
 * what is tested is where the next hand-off goes, and sends through the same recipient policy, mail
 * transport and signed webhook. The receipt link of each copy is built from the public API origin.
 */
const buildNoticeTestService = (input: {
  database: Database;
  env: Pick<Env, "SESSION_COOKIE_SECRET" | "NODE_ENV" | "WEBHOOK_DESTINATIONS_ALLOW_HTTP_LOOPBACK" | "APP_BASE_URL" | "CONNECTOR_PUBLIC_BASE_URL" | "PORT">;
  logger: AppLogger;
  mailer: MailTransportPort;
  assertPublicUrl: (url: string) => Promise<void>;
  recipientPolicy: Pick<NotificationRecipientPolicyPort, "prepareDelivery">;
  recorder: NotificationDeliveryRecorderPort;
  audit: AuditService;
  telemetry: TelemetryService;
  metrics: MetricsRegistry | null;
}): NoticeTestService => {
  const agents = new AgentRepository(input.database.kysely);
  const workspaces = new WorkspaceRepository(input.database.kysely);
  const signer = receiptSigner(input.env);
  const baseUrl = publicApiBaseUrl(input.env);
  const webhookClient = buildContactWebhookClient(input.env, input.assertPublicUrl);
  const resolver = buildContactDeliveryResolver(input.database);
  const tests = new TestNoticeRepository(input.database.kysely);
  return new NoticeTestService({
    destinations: { resolveForAgent: (request) => resolver.resolveForAgent(request) },
    labels: {
      read: async ({ workspaceId, agentId }) => {
        const [agent, workspace] = await Promise.all([agents.findByIdAndWorkspaceId(agentId, workspaceId), workspaces.findById(workspaceId)]);
        return agent && workspace ? { agentName: agent.name, workspaceName: workspace.name } : null;
      },
    },
    recipientPolicy: input.recipientPolicy,
    admission: new TestNoticeAdmission(tests),
    lock: tests,
    recorder: input.recorder,
    mailer: input.mailer,
    webhooks: {
      post: async ({ url, payload, idempotencyKey }) => {
        const rawBody = JSON.stringify(payload);
        await webhookClient.post({ url, rawBody, headers: createSignedWebhookHeaders({ rawBody, secret: url, idempotencyKey }) });
      },
    },
    receiptUrl: (deliveryId, issuedAt) => `${baseUrl}/api/v1/notice-receipts?token=${encodeURIComponent(signer.sign(deliveryId, issuedAt))}`,
    audit: input.audit,
    telemetry: input.telemetry,
    metrics: input.metrics,
    logger: input.logger,
  });
};

/** Records the click on a test copy's link, once, against the delivery row the link names. */
const buildNoticeReceipts = (input: {
  database: Database;
  env: Pick<Env, "SESSION_COOKIE_SECRET">;
  audit: AuditService;
  telemetry: TelemetryService;
  metrics: MetricsRegistry | null;
  logger: AppLogger;
}): NoticeReceipts => new NoticeReceipts({
  signer: receiptSigner(input.env),
  store: new TestNoticeRepository(input.database.kysely),
  audit: input.audit,
  telemetry: input.telemetry,
  metrics: input.metrics,
  logger: input.logger,
});

/**
 * Everything an operator reads or does about where notices go: the destinations and the delivery
 * log (read), and the test notice with its receipt (act). `copilotNoticeTests` is the same test as
 * the route runs, answering its refusals as the typed errors Ray and operator MCP read.
 */
export const buildNoticeServices = (input: {
  infrastructure: {
    database: Database;
    mailService: MailTransportPort;
    usageLimitPolicy: UsageLimitPolicy;
    auditService: AuditService;
    telemetryService: TelemetryService;
    metricsRegistry: MetricsRegistry | null;
  };
  env: Parameters<typeof buildNoticeTestService>[0]["env"];
  logger: AppLogger;
  assertPublicUrl: (url: string) => Promise<void>;
  recipientPolicy: NotificationRecipientPolicyPort;
  states: NotificationRecipientStateRepository;
}) => {
  const { infrastructure: infra, env, logger } = input;
  const noticeTests = buildNoticeTestService({
    database: infra.database,
    env,
    logger,
    mailer: infra.mailService,
    assertPublicUrl: input.assertPublicUrl,
    recipientPolicy: input.recipientPolicy,
    recorder: buildNotificationDeliveryRecorder({ database: infra.database, env, mailer: infra.mailService, logger, metrics: infra.metricsRegistry, states: input.states }),
    audit: infra.auditService,
    telemetry: infra.telemetryService,
    metrics: infra.metricsRegistry,
  });
  return {
    noticeTests,
    noticeReceipts: buildNoticeReceipts({ database: infra.database, env, audit: infra.auditService, telemetry: infra.telemetryService, metrics: infra.metricsRegistry, logger }),
    copilotNoticeTests: {
      send: async (request: Parameters<NoticeTestService["send"]>[0]) => {
        const result = await noticeTests.send(request);
        if ("refused" in result) throw noticeTestRefusalError(result);
        return result;
      },
    },
    notificationDeliveries: buildNotificationDeliveryReader(infra.database),
    operatorNoticeDestinations: buildOperatorNoticeDestinationsReader(infra.database, input.recipientPolicy, infra.usageLimitPolicy),
  };
};
