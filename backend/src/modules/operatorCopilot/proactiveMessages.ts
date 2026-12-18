import { createHash } from "node:crypto";

import { z } from "zod";

import type { AgentBudgets, AgenticCapabilityRunner } from "../../shared/agent-runtime/index.js";
import {
  backgroundJobHandler,
  backgroundJobRequest,
  defineBackgroundJob,
  type BackgroundJobHandlerRegistration,
  type BackgroundJobQueue,
} from "../../shared/background-jobs/index.js";
import type { MetricsRegistry } from "../../shared/observability/metrics/metricsRegistry.js";
import { traceOperation } from "../../shared/observability/tracing/operations.js";
import { renderPromptTemplate } from "../../shared/infra/prompts/promptLoader.js";
import type { CopilotWorkspaceRouteKeyResolver } from "./contracts.js";
import type { CopilotRepositoryPort } from "./service.js";
import type { CopilotThreadStore } from "./threadStore.js";
import { buildCopilotSystemPrompt } from "./turnPrompt.js";

/** Event kinds, fact keys and card types are stored identifiers; the dot separates an owner from its event. */
const identifier = z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/u).max(63);
const uuid = z.string().uuid();
/** Fact keys read like the fields of a typed record. */
const factKey = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/u).max(63);

/**
 * A fact is an id, a count, an enum, a flag or a short name the operator gave: never visitor or
 * document text, so nothing a visitor wrote reaches Ray's thread through a server-written line.
 */
const factValue = z.union([
  z.string().max(200),
  z.number().finite(),
  z.boolean(),
  z.null(),
  z.array(z.union([z.string().max(200), z.number().finite()])).max(20),
]);

const proactiveMessageSchema = z.object({
  workspaceId: uuid,
  conversationId: uuid,
  operatorUserId: uuid,
  /** Names what happened, once: the job's key, and what the posted message's id is derived from. */
  eventId: z.string().min(1).max(200),
  event: z.object({
    kind: identifier,
    facts: z.record(factKey, factValue).refine((facts) => Object.keys(facts).length <= 30, "At most 30 facts"),
  }).strict(),
  /** The operator's language tag; null writes in English. */
  language: z.string().min(2).max(35).nullable(),
  attach: z.union([
    z.object({ card: z.object({ cardType: identifier, cardRef: z.record(z.string(), z.unknown()) }).strict() }).strict(),
    z.object({ proposal: z.object({ proposalId: uuid }).strict() }).strict(),
  ]).optional(),
}).strict();

export type CopilotProactiveMessage = z.infer<typeof proactiveMessageSchema>;

/**
 * `copilot.proactive_message`: one Ray line about something that happened while nobody typed,
 * posted with its card or proposal. A running turn holds the thread, so the post retries quickly at
 * first and then every 30 s, past the 90 s a turn may run. The deadline fits three model calls.
 */
export const copilotProactiveMessageJob = defineBackgroundJob({
  kind: "copilot.proactive_message",
  payload: proactiveMessageSchema,
  onDuplicateKey: "ignore",
  maxAttempts: 8,
  retryDelaysSeconds: [2, 4, 8, 15, 30],
  timeoutSeconds: 75,
  leaseSeconds: 120,
});

/** What the onboarding composition asks of Ray: write this line into that thread. */
export interface CopilotProactiveMessages {
  post(message: CopilotProactiveMessage): Promise<void>;
}

export const createCopilotProactiveMessages = (queue: Pick<BackgroundJobQueue, "enqueue">): CopilotProactiveMessages => ({
  post: async (message) => {
    await queue.enqueue(backgroundJobRequest(copilotProactiveMessageJob, message, { idempotencyKey: `${message.conversationId}:${message.eventId}` }));
  },
});

/** Two sentences and no tools; a model that has not answered in 20 seconds is not going to. */
const MESSAGE_BUDGET: AgentBudgets = { maxSteps: 2, maxToolResultTokens: 1_000, maxWallTimeMs: 20_000 };
const MODEL_TRIES = 3;
const MAX_MESSAGE_CHARS = 1_000;

type PostOutcome = "posted" | "posted_empty" | "duplicate" | "skipped" | "lock_busy" | "failed";

/** The thread is mid-turn; the attempt fails so the job retries once the turn is over. */
class CopilotThreadBusyError extends Error {
  constructor() {
    super("The Ray conversation is running a turn");
    this.name = "CopilotThreadBusyError";
  }
}

interface ProactiveMessageDeps {
  readonly repository: Pick<CopilotRepositoryPort, "acquireTurn" | "finishTurn">;
  readonly threads: Pick<CopilotThreadStore, "postMessage">;
  readonly capabilityRunner: Pick<AgenticCapabilityRunner, "runStreaming">;
  /** Ray's system prompt, so the line is in Ray's voice and under Ray's boundaries. */
  readonly prompt: string;
  readonly workspaceRouteKeyResolver: CopilotWorkspaceRouteKeyResolver;
  readonly metrics?: Pick<MetricsRegistry, "incrementCounter"> | null;
  readonly logger?: { warn(fields: Record<string, unknown>, message: string): void } | null;
}

/** A stable UUID for a stable key, so a rerun of the same post writes the same rows. */
const stableUuid = (key: string): string => {
  const hex = createHash("sha256").update(key).digest("hex");
  const variant = ((Number.parseInt(hex.charAt(16), 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
};

const attachmentLabel = (attach: CopilotProactiveMessage["attach"]): string => {
  if (!attach) return "nothing";
  return "card" in attach ? `a ${attach.card.cardType} card` : "a proposal card";
};

/**
 * The model's line, asked for up to three times. Empty when every try failed or said nothing: the
 * card or proposal it carries then speaks for itself, and the job does not retry a test turn or a
 * read that already happened.
 */
const writeLine = async (deps: ProactiveMessageDeps, message: CopilotProactiveMessage, jobId: string, signal: AbortSignal): Promise<string> => {
  const workspaceKey = await deps.workspaceRouteKeyResolver.resolveWorkspaceKey(message.workspaceId);
  const request = {
    systemPrompt: buildCopilotSystemPrompt(deps.prompt, workspaceKey),
    userMessage: renderPromptTemplate("copilot/proactive-message.md", {
      language: message.language ?? "unknown",
      event_kind: message.event.kind,
      facts_json: JSON.stringify(message.event.facts),
      attachment: attachmentLabel(message.attach),
    }),
    requireFinalMessage: true,
    signal,
  };
  for (let attempt = 1; attempt <= MODEL_TRIES; attempt += 1) {
    if (signal.aborted) break;
    const usageContext = { workspaceId: message.workspaceId, copilotConversationId: message.conversationId, requestId: jobId, surface: "operator_copilot", attemptKey: `copilot_proactive_message:${attempt}` };
    try {
      const result = await deps.capabilityRunner.runStreaming({ ...request, usageContext }, [], MESSAGE_BUDGET).result;
      const line = result.finalMessage?.trim() ?? "";
      if (line) return line.slice(0, MAX_MESSAGE_CHARS);
      deps.logger?.warn({ workspaceId: message.workspaceId, conversationId: message.conversationId, event: message.event.kind, attempt, failure: "no_reply", terminatedReason: result.terminatedReason }, "operator_copilot_proactive_message_model_failed");
    } catch (error) {
      deps.logger?.warn({ workspaceId: message.workspaceId, conversationId: message.conversationId, event: message.event.kind, attempt, failure: "model_failed", errorClass: error instanceof Error ? error.name : typeof error }, "operator_copilot_proactive_message_model_failed");
    }
  }
  return "";
};

const post = async (deps: ProactiveMessageDeps, message: CopilotProactiveMessage, jobId: string, signal: AbortSignal): Promise<PostOutcome> => {
  const lock = { id: message.conversationId, workspaceId: message.workspaceId, operatorUserId: message.operatorUserId };
  const conversation = await deps.repository.acquireTurn(lock);
  if (conversation === null) return "skipped";
  if (conversation === "running") throw new CopilotThreadBusyError();
  try {
    const content = await writeLine(deps, message, jobId, signal);
    const messageId = stableUuid(`${copilotProactiveMessageJob.kind}:${message.conversationId}:${message.eventId}`);
    const attach = message.attach && "card" in message.attach
      ? { card: { ...message.attach.card, cardId: stableUuid(`${copilotProactiveMessageJob.kind}:${message.conversationId}:${message.eventId}:card`) } }
      : message.attach;
    const written = await deps.threads.postMessage({ workspaceId: message.workspaceId, conversationId: message.conversationId, messageId, content, ...(attach ? { attach } : {}) });
    if (written === "duplicate") return "duplicate";
    return content ? "posted" : "posted_empty";
  } finally {
    await deps.repository.finishTurn(lock);
  }
};

/** Runs the post under its span, counting how it ended by event kind; ids and enums only. */
export const createCopilotProactiveMessageHandler = (deps: ProactiveMessageDeps): BackgroundJobHandlerRegistration =>
  backgroundJobHandler(copilotProactiveMessageJob, (message, context) => {
    const count = (outcome: PostOutcome) => deps.metrics?.incrementCounter("copilot_proactive_messages_total", {
      help: "Messages Ray posted outside a turn, by event and how the post ended.",
      labels: { event: message.event.kind, outcome },
    });
    return traceOperation({
      name: "copilot.proactive_message",
      attributes: { "radioso.workspace_id": message.workspaceId, "radioso.copilot_conversation_id": message.conversationId, "copilot.event": message.event.kind, "copilot.attempt": context.attempt },
      run: async () => {
        let outcome: PostOutcome;
        try {
          outcome = await post(deps, message, context.jobId, context.signal);
        } catch (error) {
          const busy = error instanceof CopilotThreadBusyError;
          count(busy ? "lock_busy" : "failed");
          deps.logger?.warn({ workspaceId: message.workspaceId, conversationId: message.conversationId, event: message.event.kind, attempt: context.attempt, failure: busy ? "lock_busy" : "post_failed", errorClass: error instanceof Error ? error.name : typeof error }, "operator_copilot_proactive_message_not_posted");
          throw error;
        }
        count(outcome);
        return outcome === "skipped" ? { skipped: "conversation_gone" } : undefined;
      },
      resultAttributes: (result) => ({ "copilot.outcome": result ? `skipped:${result.skipped}` : "completed" }),
    });
  });
