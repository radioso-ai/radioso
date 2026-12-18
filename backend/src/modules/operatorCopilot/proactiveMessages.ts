import { createHash } from "node:crypto";

import { z } from "zod";

import type { AgentBudgets, AgenticCapabilityRunner } from "../../shared/agent-runtime/index.js";
import {
  backgroundJobHandler,
  backgroundJobRequest,
  defineBackgroundJob,
  NonRetryableBackgroundJobError,
  type BackgroundJobContext,
  type BackgroundJobHandlerRegistration,
  type BackgroundJobQueue,
} from "../../shared/background-jobs/index.js";
import type { MetricsRegistry } from "../../shared/observability/metrics/metricsRegistry.js";
import { traceOperation } from "../../shared/observability/tracing/operations.js";
import { renderPromptTemplate } from "../../shared/infra/prompts/promptLoader.js";
import type { CopilotWorkspaceRouteKeyResolver } from "./contracts.js";
import { CARD_TYPE_PATTERN, type CopilotCardRegistry } from "./messageCards.js";
import type { CopilotPostedMessage, CopilotThreadStore } from "./threadStore.js";
import { buildCopilotSystemPrompt } from "./turnPrompt.js";

/** Event kinds are stored identifiers; the dot separates an owner from its event. */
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
    z.object({ card: z.object({ cardType: z.string().regex(CARD_TYPE_PATTERN), cardRef: z.record(z.string(), z.unknown()) }).strict() }).strict(),
    z.object({ proposal: z.object({ proposalId: uuid }).strict() }).strict(),
  ]).optional(),
}).strict();

export type CopilotProactiveMessage = z.infer<typeof proactiveMessageSchema>;

/**
 * `copilot.proactive_message`: one Ray line about something that happened while nobody typed,
 * posted with its card or proposal. A post waits for a running turn, so it retries quickly at
 * first and then every 30 s, past the 90 s a turn may run; the last attempt posts anyway. The
 * deadline fits three model calls.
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
interface CopilotProactiveMessages {
  post(message: CopilotProactiveMessage): Promise<void>;
}

/** A card the job could never post is refused here, before anything is queued. */
const unregisteredCardType = (cards: CopilotCardRegistry, message: CopilotProactiveMessage): string | null =>
  message.attach && "card" in message.attach && !cards.has(message.attach.card.cardType) ? message.attach.card.cardType : null;

export const createCopilotProactiveMessages = (queue: Pick<BackgroundJobQueue, "enqueue">, cards: CopilotCardRegistry): CopilotProactiveMessages => ({
  post: async (message) => {
    const unregistered = unregisteredCardType(cards, message);
    if (unregistered) throw new Error(`Copilot card type is not registered: ${unregistered}`);
    await queue.enqueue(backgroundJobRequest(copilotProactiveMessageJob, message, { idempotencyKey: `${message.conversationId}:${message.eventId}` }));
  },
});

/** Two sentences and no tools; a model that has not answered in 20 seconds is not going to. */
const MESSAGE_BUDGET: AgentBudgets = { maxSteps: 2, maxToolResultTokens: 1_000, maxWallTimeMs: 20_000 };
const MODEL_TRIES = 3;
const MAX_MESSAGE_CHARS = 1_000;

type PostOutcome = "posted" | "posted_empty" | "posted_on_dead_letter" | "duplicate" | "skipped" | "lock_busy" | "failed";

/** The thread is mid-turn; the attempt fails so the job retries once the turn is over. */
class CopilotThreadBusyError extends Error {
  constructor() {
    super("The Ray conversation is running a turn");
    this.name = "CopilotThreadBusyError";
  }
}

interface ProactiveMessageDeps {
  readonly threads: Pick<CopilotThreadStore, "postState" | "postMessage">;
  /** The card types this deployment registers: a card of any other type is never posted. */
  readonly cards: CopilotCardRegistry;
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
const writeLine = async (deps: ProactiveMessageDeps, message: CopilotProactiveMessage, context: BackgroundJobContext): Promise<string> => {
  const { signal } = context;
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
    // The gateway keys usage by request and step, so each try of each job attempt is its own request.
    const usageContext = { workspaceId: message.workspaceId, copilotConversationId: message.conversationId, requestId: `${context.jobId}:${context.attempt}:${attempt}`, surface: "operator_copilot", attemptKey: `copilot_proactive_message:${attempt}` };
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

/** The rows a post writes, with ids derived from its event so every rerun writes the same ones. */
const postedMessage = (message: CopilotProactiveMessage, content: string, whileTurnRuns: CopilotPostedMessage["whileTurnRuns"]): CopilotPostedMessage => {
  const key = `${copilotProactiveMessageJob.kind}:${message.conversationId}:${message.eventId}`;
  const attach = message.attach && "card" in message.attach
    ? { card: { ...message.attach.card, cardId: stableUuid(`${key}:card`) } }
    : message.attach;
  return { workspaceId: message.workspaceId, conversationId: message.conversationId, messageId: stableUuid(key), content, whileTurnRuns, ...(attach ? { attach } : {}) };
};

/**
 * Writes the line first and touches the thread only in the write itself, so a running turn is
 * never held up and this job never leaves a thread locked. A rerun of a post that happened, or a
 * thread mid-turn, is found before any model call. The last attempt posts even mid-turn.
 */
const post = async (deps: ProactiveMessageDeps, message: CopilotProactiveMessage, context: BackgroundJobContext): Promise<PostOutcome> => {
  if (unregisteredCardType(deps.cards, message)) throw new NonRetryableBackgroundJobError("The proactive message carries a card type this deployment does not register");
  const lastAttempt = context.attempt >= copilotProactiveMessageJob.policy.maxAttempts;
  const target = postedMessage(message, "", lastAttempt ? "post" : "wait");
  const state = await deps.threads.postState(target);
  if (state === "conversation_gone") return "skipped";
  if (state === "posted") return "duplicate";
  if (state === "turn_running" && !lastAttempt) throw new CopilotThreadBusyError();
  const content = await writeLine(deps, message, context);
  const written = await deps.threads.postMessage({ ...target, content });
  if (written === "turn_running") throw new CopilotThreadBusyError();
  if (written === "conversation_gone") return "skipped";
  if (written === "duplicate") return "duplicate";
  return content ? "posted" : "posted_empty";
};

const countOutcome = (deps: ProactiveMessageDeps, message: CopilotProactiveMessage, outcome: PostOutcome): void => {
  deps.metrics?.incrementCounter("copilot_proactive_messages_total", {
    help: "Messages Ray posted outside a turn, by event and how the post ended.",
    labels: { event: message.event.kind, outcome },
  });
};

/**
 * A job that used up its attempts still posts what it carries, with no words: a `first_answer`
 * card is the operator's way to the answer, so it is never lost to a busy thread or a provider.
 */
const postOnDeadLetter = async (deps: ProactiveMessageDeps, message: CopilotProactiveMessage | null): Promise<void> => {
  if (!message?.attach || unregisteredCardType(deps.cards, message)) return;
  const written = await deps.threads.postMessage(postedMessage(message, "", "post"));
  if (written === "posted") countOutcome(deps, message, "posted_on_dead_letter");
};

/** Runs the post under its span, counting how it ended by event kind; ids and enums only. */
export const createCopilotProactiveMessageHandler = (deps: ProactiveMessageDeps): BackgroundJobHandlerRegistration =>
  backgroundJobHandler(copilotProactiveMessageJob, (message, context) => {
    const count = (outcome: PostOutcome) => countOutcome(deps, message, outcome);
    return traceOperation({
      name: "copilot.proactive_message",
      attributes: { "radioso.workspace_id": message.workspaceId, "radioso.copilot_conversation_id": message.conversationId, "copilot.event": message.event.kind, "copilot.attempt": context.attempt },
      run: async () => {
        let outcome: PostOutcome;
        try {
          outcome = await post(deps, message, context);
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
  }, { onDeadLetter: (message) => postOnDeadLetter(deps, message) });
