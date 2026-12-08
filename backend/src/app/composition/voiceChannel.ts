import { randomUUID } from "node:crypto";

import { voiceRuntimeCompletionsAddress } from "./voiceRuntimeCompletionsAddress.js";
import type {
  AgentGreetingReader,
  ChatStreamEvent,
  OperatorReplySpeechClaims,
  ReplyInterruptionMarker,
  VoiceTurnFactsRecorder,
} from "../../modules/chat/contracts/index.js";
import {
  agentAccountReaderOver,
  PostgresVoiceRuntimeConnectionLock,
  TestChatVoiceTurnService,
  VoiceCallMeter,
  VoiceCallMeterRepository,
  VoiceRecordingErasureDrain,
  VoiceRecordingErasureRepository,
  VoiceRecordingErasureService,
  VoiceRecordingService,
  VoiceRuntimeConnectionRepository,
  runtimeCredentialCheckOver,
  VoiceRuntimeConnectionService,
  releaseVendorAgentsOfDeletedWorkspaces,
  VoiceSessionRepository,
  VoiceSessionStartService,
  VoiceSessionTurnRouter,
  VoiceTurnService,
  createElevenLabsRecordingSource,
  createElevenLabsRuntimeProvisioner,
  createElevenLabsSessionStarter,
  recoverStrandedVoiceRecordingErasures,
  voiceRecordingErasureJobHandler,
  voiceRecordingErasureRequest,
  type VoiceCallMeterStore,
  type VoiceChatTurnRequest,
  type VoiceGreetingSource,
  type VoiceRecordingAudit,
  type VoiceRecordingErasureBacklog,
  type VoiceRecordingStore,
  type VoiceRuntimeChannelCredentials,
  type VoiceRuntimeConnectionAudit,
  type VoiceRuntimeConnectionLock,
  type VoiceRuntimeConnectionStore,
  type VoiceAgentAccountReader,
  type VoiceAgentRuntimeSource,
  type VoicePlatformAccounts,
  type VoiceRuntimeProvisioner,
  type VoiceSessionLanguageSource,
  type VoiceVendorCredentialReader,
  type VoiceVendorCredentialSealer,
  type VoiceSessionAvailabilityPort,
  type VoiceSessionStartLookup,
  type VoiceSessionStartPort,
  type VoiceSessionStartRegistry,
  type VoiceSessionStore,
  type VoiceStoredReplyReader,
  type VoiceTestChatBindingLookup,
  type VoiceTestChatTurns,
  type VoiceTurnNotes,
  type VoiceTurnPort,
  VOICE_REPLY_INTERRUPTED_EVENT,
} from "../../modules/voiceChannel/public.js";
import type { TestExecutionService } from "../../modules/test-execution/public.js";
import type { AccessGrantService } from "../../modules/accessGrants/public.js";
import type { AgentPublicationReader, AgentRecord, AgentService } from "../../modules/agents/public.js";
import type { AuditEventInput, AuditPort } from "../../modules/audit/contracts/index.js";
import type { BackgroundJobHandlerRegistration, BackgroundJobQueue } from "../../shared/background-jobs/index.js";
import type { ErrorReporter } from "../../shared/errors/errorReporter.js";
import type { ApplicationPeriodicTaskHandle } from "./applicationModule.js";
import type { WorkspaceDeletionParticipant } from "./workspaceDeletion.js";
import { isHumanOwned, type ConversationOwnershipReader } from "../../modules/handoff/public.js";
import type { AppLogger } from "../../shared/observability/logger.js";
import type { Db } from "../../shared/infra/kysely/types.js";
import type { UsageLimitPolicy } from "../../shared/domain/usageLimitPolicy.js";
import type { PinnableDatabase } from "../../shared/infra/database.js";
import type { MetricsRegistry } from "../../shared/observability/metrics/metricsRegistry.js";
import { isHumanAuthoredMessageSource } from "../../shared/domain/messageAuthorship.js";
import { isVoiceVendor, type VoiceVendor } from "../../shared/domain/voiceVendor.js";
import { ProviderConfigurationError } from "../../shared/infra/llm/providerTypes.js";

type AgentVoiceProfileRepository = {
  findByIdAndWorkspaceId(agentId: string, workspaceId: string): Promise<Pick<AgentRecord, "voice" | "assistantDefaultLocale"> | null>;
};

/** The runtime each agent is bound to, from its voice settings. */
const voiceRuntimeSource = (agentRepository: AgentVoiceProfileRepository): VoiceAgentRuntimeSource => ({
  findRuntime: async ({ workspaceId, agentId }) => (await agentRepository.findByIdAndWorkspaceId(agentId, workspaceId))?.voice.runtime ?? null,
});

/** The agent's voice block and default language, which both the turn and the session start read. */
const voiceProfileSource = (agentRepository: AgentVoiceProfileRepository) => ({
  findVoiceProfile: async ({ workspaceId, agentId }: { workspaceId: string; agentId: string }) => {
    const agent = await agentRepository.findByIdAndWorkspaceId(agentId, workspaceId);
    return agent ? { voice: agent.voice, defaultLocale: agent.assistantDefaultLocale } : null;
  },
});

/**
 * Notes on a turn's stored replies. An interrupted reply is marked on the message first and
 * audited after, so a note that rejects is one the session writes again; the mark is idempotent. A
 * reply the conversation no longer holds is not marked and not audited, and the note resolves: a
 * retry would find it no more. (The heard part of a reply cut off mid-stream is stored marked,
 * with its audit event, by chat.) A teammate's replies the turn recorded as spoken are audited (the
 * turn marks them through chat's claims port first). A finished turn's facts are kept on the reply
 * it stored, with no audit event; a reply the conversation no longer holds keeps none, and the
 * note resolves. Notes name replies by id and carry counts, timings and closed values; they never
 * carry what was said.
 */
export const createVoiceTurnNotes = (deps: {
  replies: ReplyInterruptionMarker & VoiceTurnFactsRecorder;
  auditService: Pick<AuditPort, "record">;
  logger: Pick<AppLogger, "warn">;
}): VoiceTurnNotes => ({
  replyInterrupted: async (note) => {
    const { workspaceId, ...metadata } = note;
    const { assistantMessageId, ...reply } = note;
    const marked = await deps.replies.markReplyInterrupted({ ...reply, messageId: assistantMessageId });
    if (!marked) {
      deps.logger.warn(
        { workspaceId, conversationId: note.conversationId, messageId: assistantMessageId },
        "Voice reply to mark interrupted was not found",
      );
      return;
    }
    // The same shape as the record of a reply cut off mid-stream, which chat writes with `partial: true`.
    await deps.auditService.record({ workspaceId, eventType: VOICE_REPLY_INTERRUPTED_EVENT, eventStatus: "success", metadata: { ...metadata, partial: false } });
  },
  replyReplayed: ({ workspaceId, ...metadata }) =>
    deps.auditService.record({ workspaceId, eventType: "voice.reply_replayed", eventStatus: "success", metadata }),
  operatorRepliesSpoken: ({ workspaceId, ...metadata }) =>
    deps.auditService.record({ workspaceId, eventType: "voice.operator_reply_spoken", eventStatus: "success", metadata }),
  turnFacts: async ({ workspaceId, conversationId, assistantMessageId, facts }) => {
    const kept = await deps.replies.recordVoiceTurnFacts({ workspaceId, conversationId, messageId: assistantMessageId, ...facts });
    if (!kept) {
      deps.logger.warn(
        { workspaceId, conversationId, messageId: assistantMessageId },
        "Voice reply to keep the turn's facts on was not found",
      );
    }
  },
});

/**
 * The voice channel's turn port: sessions and their starts over one store (`VoiceSessionRepository`
 * in production, the same instance the session start records into), the same streaming chat turn the REST
 * agent channel runs, the agent's voice settings and the conversation's routine state and owner for
 * the turn policy, the teammate replies the caller has not heard, and notes on a turn's stored
 * replies. The message repository is chat's side of the replies: it reads a teammate's pending
 * replies, marks them spoken, marks an interrupted one, and keeps each turn's facts. Vendor adapters mount over this port
 * in the HTTP layer.
 */
/** The conversation's newest messages of the roles asked for, as the message store lists them, oldest first. */
interface RecentMessages {
  listRecentByConversationId(
    workspaceId: string,
    conversationId: string,
    limit: number,
    options?: { roles?: readonly ("user" | "assistant" | "system")[] },
  ): Promise<ReadonlyArray<{ id: string; role: string; content: string; source?: string; createdAt: Date }>>;
}

/**
 * How many of the conversation's newest assistant messages are searched for the agent's answer:
 * teammate replies written in the seconds after the caller's message sit among them.
 */
const STORED_REPLY_SEARCH_LIMIT = 20;

/**
 * The conversation's newest user message, read on its own, and the agent's reply to it: the
 * first assistant message after it with words written by the agent (a teammate's reply is spoken
 * through its own claims), however many teammate replies came in between.
 */
export const createVoiceStoredReplyReader = (messages: RecentMessages): VoiceStoredReplyReader => ({
  newestExchange: async ({ workspaceId, conversationId }) => {
    const [utterance] = (await messages.listRecentByConversationId(workspaceId, conversationId, 1, { roles: ["user"] }))
      .filter((message) => message.role === "user");
    if (!utterance) {
      return null;
    }
    const reply = (await messages.listRecentByConversationId(workspaceId, conversationId, STORED_REPLY_SEARCH_LIMIT, { roles: ["assistant"] }))
      .find((message) =>
        message.role === "assistant"
        && message.createdAt.getTime() >= utterance.createdAt.getTime()
        && !isHumanAuthoredMessageSource(message.source)
        && message.content.trim().length > 0);
    return { utterance: utterance.content, reply: reply ? { messageId: reply.id, text: reply.content } : null };
  },
});

/**
 * A Test Chat session's turns as turns of the private test: the test-execution module runs and
 * records each one as spoken on the revision under test, and its single side's events become what
 * the voice turn speaks. The voice module never learns what a test is beyond its id.
 */
export const createTestChatVoiceTurns = (executions: Pick<TestExecutionService, "streamSpokenMessage">): VoiceTestChatTurns => ({
  async *streamTurn(input) {
    const turn = executions.streamSpokenMessage({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      accountId: input.accountId,
      executionId: input.testExecutionId,
      message: input.utterance,
      ...(input.answerUsage ? { answerUsage: input.answerUsage } : {}),
      signal: input.signal,
    });
    for await (const event of turn) {
      if (event.type === "message_delta") yield { type: "text", text: event.delta };
      else if (event.type === "side_completed") yield { type: "answered", answer: event.answer };
      else if (event.type === "side_failed") yield { type: "failed", code: event.code };
    }
  },
});

/**
 * The voice turn port the vendor adapters call: a router over the conversation path (`VoiceTurnService`
 * over `AssistantChatService.streamAnswer`, the agent's published release) and the Test Chat path
 * (`TestChatVoiceTurnService` over the test-execution module), chosen by what the session was started for.
 * Both meter each caller turn's call time through one `VoiceCallMeter`, charged to the account by the
 * usage policy.
 */
export const createVoiceChannelComposition = (deps: {
  sessions: VoiceSessionStore & VoiceSessionStartLookup & VoiceTestChatBindingLookup;
  /** The private tests a session started from Test Chat runs its turns on. */
  testExecutions: Pick<TestExecutionService, "streamSpokenMessage">;
  assistantChatService: {
    streamAnswer(input: VoiceChatTurnRequest & { stream: true }): AsyncIterable<ChatStreamEvent>;
  };
  agentRepository: AgentVoiceProfileRepository;
  routineStates: { loadActive(input: { sessionId: string }): Promise<unknown> };
  conversationOwnership: ConversationOwnershipReader;
  replies: ReplyInterruptionMarker & VoiceTurnFactsRecorder & OperatorReplySpeechClaims & RecentMessages;
  auditService: Pick<AuditPort, "record">;
  metricsRegistry: MetricsRegistry | null;
  logger: AppLogger;
  /** Where each call's meter is kept (`VoiceCallMeterRepository`, which `wireVoiceTurns` builds). */
  callMeters: VoiceCallMeterStore;
  /** Each agent's connection, which names the account a call Radioso did not start is metered on. */
  connections: Pick<VoiceRuntimeConnectionStore, "find">;
  usageLimitPolicy: Pick<UsageLimitPolicy, "recordVoiceTime">;
  /** Overrides `VOICE_BEHAVIOR`'s turn timing; tests only. */
  timing?: ConstructorParameters<typeof VoiceTurnService>[0]["timing"];
}): VoiceTurnPort => {
  const meter = new VoiceCallMeter({
    store: deps.callMeters,
    accounts: agentAccountReaderOver({ connections: deps.connections, runtimes: voiceRuntimeSource(deps.agentRepository) }),
    usage: deps.usageLimitPolicy,
    metrics: deps.metricsRegistry,
    logger: deps.logger,
  });
  return new VoiceSessionTurnRouter({
    bindings: deps.sessions,
    conversations: new VoiceTurnService({
      sessions: deps.sessions,
      starts: deps.sessions,
      chat: { streamTurn: (request) => deps.assistantChatService.streamAnswer({ ...request, stream: true }) },
      agents: voiceProfileSource(deps.agentRepository),
      // A conversation's routine state is keyed by the conversation id.
      routines: { isRoutineActive: async (conversationId) => (await deps.routineStates.loadActive({ sessionId: conversationId })) !== null },
      ownership: { isHumanOwned: async (conversationId) => isHumanOwned(await deps.conversationOwnership.load(conversationId)) },
      operatorReplies: { claims: deps.replies, newClaimTurnId: randomUUID },
      storedReplies: createVoiceStoredReplyReader(deps.replies),
      notes: createVoiceTurnNotes({ replies: deps.replies, auditService: deps.auditService, logger: deps.logger }),
      metrics: deps.metricsRegistry,
      logger: deps.logger,
      meter,
      ...(deps.timing ? { timing: deps.timing } : {}),
    }),
    testChats: new TestChatVoiceTurnService({ turns: createTestChatVoiceTurns(deps.testExecutions), meter, logger: deps.logger, metrics: deps.metricsRegistry }),
    logger: deps.logger,
  });
};

/** The voice turn port with each call's meter kept in Postgres. */
export const wireVoiceTurns = ({ database, ...deps }: Omit<Parameters<typeof createVoiceChannelComposition>[0], "callMeters" | "connections"> & { database: PinnableDatabase }): VoiceTurnPort =>
  createVoiceChannelComposition({ ...deps, callMeters: new VoiceCallMeterRepository(database.kysely), connections: new VoiceRuntimeConnectionRepository(database.kysely) });

/** A stored key the store cannot decrypt, as opposed to a store that cannot be read at all. */
const isUnreadableCredential = (error: unknown): boolean =>
  error instanceof ProviderConfigurationError
  && typeof error.details === "object" && error.details !== null
  && (error.details as { kind?: unknown }).kind === "credential_unreadable";

/** The workspace credential store's reads of a voice vendor's key. */
type VoiceVendorCredentialStore = {
  getApiKey(workspaceId: string, provider: VoiceVendor): Promise<string | undefined>;
  hasCredentials(workspaceId: string, provider: VoiceVendor): Promise<boolean>;
  isEncryptionConfigured(): boolean;
};

/** The workspace credential store's own encryption, for a key held where the store's rows cannot outlive it. */
type CredentialSealing = {
  sealSecret(plaintext: string): string;
  openSealedSecret(sealed: string): string;
};

/** A voice vendor's key sealed for the recording erasure backlog the way the credential store seals its own. */
const voiceVendorCredentialSealer = (store: CredentialSealing): VoiceVendorCredentialSealer => ({
  seal: ({ apiKey }) => store.sealSecret(apiKey),
  open: (sealed) => ({ apiKey: store.openSealedSecret(sealed) }),
});

/**
 * A vendor's key as the voice channel reads it from the workspace credential store: decrypted only
 * by `read`, inside the request that needs it, and `presence` from the stored row and the
 * backend's master key alone.
 */
const voiceVendorCredentialReader = (credentials: VoiceVendorCredentialStore): VoiceVendorCredentialReader => ({
  read: async ({ workspaceId, vendor }) => {
    try {
      const apiKey = await credentials.getApiKey(workspaceId, vendor);
      return apiKey ? { kind: "present", credential: { apiKey } } : { kind: "missing" };
    } catch (error) {
      if (isUnreadableCredential(error)) return { kind: "unreadable" };
      throw error;
    }
  },
  presence: async ({ workspaceId, vendor }) => {
    if (!await credentials.hasCredentials(workspaceId, vendor)) return "missing";
    return credentials.isEncryptionConfigured() ? "stored" : "unreadable";
  },
});

/** Audit events about an organization and a workspace that may be gone by the time they are written. */
type GoneSubjectAudit = {
  recordNamingGoneSubjects(event: Omit<AuditEventInput, "metadata"> & {
    accountId: string;
    workspaceId: string;
    metadata: readonly Record<string, unknown>[];
  }): Promise<void>;
};

/**
 * The audit events a recording leaves, ids and closed codes only: who played which conversation's
 * recording, and how each deletion at the vendor ended, with the organization and workspace it
 * belonged to, named by id alone once either is gone. A recording given up on is the same event as
 * a failure, with why and the vendor's id for it, so the organization can delete it there.
 */
const createVoiceRecordingAudit = (auditService: Pick<AuditPort, "record"> & GoneSubjectAudit): VoiceRecordingAudit => ({
  played: ({ workspaceId, ...metadata }) =>
    auditService.record({ workspaceId, eventType: "conversation.recording_played", eventStatus: "success", metadata }),
  deleted: ({ accountId, workspaceId, conversationId, vendor, outcome }) =>
    auditService.recordNamingGoneSubjects({
      accountId,
      workspaceId,
      eventType: "conversation.recording_deleted",
      eventStatus: "success",
      metadata: [{ conversationId, vendor, outcome }],
    }),
  // One event per recording, written together.
  left: ({ accountId, workspaceId, vendor, recordings }) =>
    auditService.recordNamingGoneSubjects({
      accountId,
      workspaceId,
      eventType: "conversation.recording_deleted",
      eventStatus: "failure",
      metadata: recordings.map(({ conversationId, vendorConversationId, reason }) => ({
        conversationId,
        vendor,
        outcome: "left_at_vendor",
        reason,
        vendorConversationId,
      })),
    }),
});

/**
 * Voice recordings, kept by the vendor: the ElevenLabs recording source over `fetch`, the
 * workspace's vendor key from the workspace credential store or Radioso's own account (`platform`,
 * from `wireVoiceVendors`) by the account each call ran on, `voice_sessions` for where each
 * recording lives (`VoiceSessionRepository` in production, the same store the session start
 * records into), and the audit service for each play and each deletion. A deletion hands its
 * recordings, and the key sealed by the credential store's own encryption, to the erasure backlog
 * in its own transaction (`erasureIn`), with the erasure job queued beside them; the job's handler
 * deletes them at the vendor through the same source and audit, and reports every recording it
 * leaves there to the error sinks.
 */
export const createVoiceRecordingComposition = (deps: {
  recordings: VoiceRecordingStore;
  /** The same store over another handle: a deletion's transaction. */
  recordingsIn: (db: Db) => VoiceRecordingStore;
  erasures: VoiceRecordingErasureBacklog;
  /** The same backlog over another handle: a deletion's transaction, or a dead letter's. */
  erasuresIn: (db: Db) => VoiceRecordingErasureBacklog;
  credentials: VoiceVendorCredentialStore & CredentialSealing;
  platform: Pick<VoicePlatformAccounts, "accountFor">;
  fetch: typeof globalThis.fetch;
  auditService: Pick<AuditPort, "record"> & GoneSubjectAudit;
  queue: Pick<BackgroundJobQueue, "enqueue" | "enqueueInTransaction" | "wake">;
  errorReporter: Pick<ErrorReporter, "report"> | null;
  metricsRegistry: MetricsRegistry | null;
  logger: AppLogger;
}): {
  recordings: VoiceRecordingService;
  /** The hand-off of a deletion's recordings, reading and writing in the deletion's transaction. */
  erasureIn: (db: Db) => VoiceRecordingErasureService;
  /** Deletes handed-off recordings at the vendor, on the background-job runtime. */
  erasureJobHandler: BackgroundJobHandlerRegistration;
  /** Queues a run again for erasures whose pending recordings no job is working on. */
  erasureRecoveryTask: { id: string; intervalMs: number; handle: ApplicationPeriodicTaskHandle };
} => {
  const credentials = voiceVendorCredentialReader(deps.credentials);
  const sealer = voiceVendorCredentialSealer(deps.credentials);
  const sources = { elevenlabs: createElevenLabsRecordingSource({ fetch: deps.fetch }) };
  const audit = createVoiceRecordingAudit(deps.auditService);
  const drain = new VoiceRecordingErasureDrain({
    backlog: deps.erasures,
    backlogIn: deps.erasuresIn,
    sealer,
    platform: deps.platform,
    sources,
    audit,
    queue: deps.queue,
    errorReporter: deps.errorReporter,
    metrics: deps.metricsRegistry,
    logger: deps.logger,
  });
  return {
    recordings: new VoiceRecordingService({
      recordings: deps.recordings,
      credentials,
      platform: deps.platform,
      sources,
      audit,
      metrics: deps.metricsRegistry,
      logger: deps.logger,
    }),
    erasureIn: (db) => new VoiceRecordingErasureService({
      recordings: deps.recordingsIn(db),
      backlog: deps.erasuresIn(db),
      credentials,
      sealer,
      jobs: {
        queue: async (erasureId) => {
          await deps.queue.enqueueInTransaction(db, voiceRecordingErasureRequest(erasureId));
        },
        wake: () => deps.queue.wake(),
      },
      logger: deps.logger,
    }),
    erasureJobHandler: voiceRecordingErasureJobHandler(drain),
    erasureRecoveryTask: {
      id: VOICE_RECORDING_ERASURE_RECOVERY_TASK_ID,
      intervalMs: VOICE_RECORDING_ERASURE_RECOVERY_INTERVAL_MS,
      handle: {
        run: async () => {
          await recoverStrandedVoiceRecordingErasures({ backlog: deps.erasures, queue: deps.queue, logger: deps.logger });
        },
      },
    },
  };
};

/** The recovery sweep's id: the poll worker's loop and the push worker's task route both run it by this name. */
const VOICE_RECORDING_ERASURE_RECOVERY_TASK_ID = "voice-recording-erasure-recovery";
/** Every 15 minutes, matching `voice_recording_erasure_recovery_schedule` in Terraform. */
const VOICE_RECORDING_ERASURE_RECOVERY_INTERVAL_MS = 15 * 60 * 1_000;

/**
 * One store for voice sessions: the turn's bindings, the starts the turn and the session start
 * share, and where each call's recording lives. Recordings stay with the vendor; the Inbox plays
 * them through the backend with the key of the account the call ran on, Ray reads whether one
 * exists, and a deletion hands them, with the workspace's key sealed, to the erasure backlog the
 * background-job worker drains.
 */
export const wireVoiceRecordings = (deps: {
  database: PinnableDatabase;
  credentials: VoiceVendorCredentialStore & CredentialSealing;
  platform: Pick<VoicePlatformAccounts, "accountFor">;
  fetch: typeof globalThis.fetch;
  auditService: Pick<AuditPort, "record"> & GoneSubjectAudit;
  queue: Pick<BackgroundJobQueue, "enqueue" | "enqueueInTransaction" | "wake">;
  errorReporter: Pick<ErrorReporter, "report"> | null;
  metricsRegistry: MetricsRegistry | null;
  logger: AppLogger;
}) => {
  const voiceSessions = new VoiceSessionRepository(deps.database.kysely);
  const voiceRecordingErasures = new VoiceRecordingErasureRepository(deps.database.kysely);
  const voiceRecordings = createVoiceRecordingComposition({
    recordings: voiceSessions,
    recordingsIn: (db) => new VoiceSessionRepository(db),
    erasures: voiceRecordingErasures,
    erasuresIn: (db) => new VoiceRecordingErasureRepository(db),
    credentials: deps.credentials,
    platform: deps.platform,
    fetch: deps.fetch,
    auditService: deps.auditService,
    queue: deps.queue,
    errorReporter: deps.errorReporter,
    metricsRegistry: deps.metricsRegistry,
    logger: deps.logger,
  });
  return { voiceSessions, voiceRecordingErasures, voiceRecordings };
};

/**
 * The embed config says whether the embed offers calls, which follows the agent's voice readiness,
 * and a CDN may hold it for minutes: storing or removing a voice vendor key, or an agent's first
 * publication, drops the workspace's cached embed configs, so the Talk button follows at once.
 * Model provider keys and later publications leave them alone.
 */
export const refreshEmbedConfigsOnVoiceReadinessChange = (deps: {
  credentials: { onChange(listener: (change: { workspaceId: string; provider: string }) => Promise<void>): void };
  publications: { onFirstPublication(listener: (publication: { workspaceId: string }) => Promise<void>): void };
  embedConfigs: { invalidateEmbedConfigs(workspaceId: string): Promise<void> };
}): void => {
  deps.credentials.onChange(async ({ workspaceId, provider }) => {
    if (isVoiceVendor(provider)) await deps.embedConfigs.invalidateEmbedConfigs(workspaceId);
  });
  deps.publications.onFirstPublication(({ workspaceId }) => deps.embedConfigs.invalidateEmbedConfigs(workspaceId));
};

/**
 * The greeting a call says first, read from chat: the words the agent's web chat opens with in the
 * same language, so a visitor who opened the panel hears the greeting they were shown. A generated
 * greeting reserves its usage on the `voice` surface.
 */
const voiceGreetingSource = (greetings: AgentGreetingReader): VoiceGreetingSource => ({
  greetingFor: ({ workspaceId, agentId, locale }) => greetings.readGreeting({ workspaceId, agentId, locale, surface: "voice" }),
});

/** The vendor account each agent's calls run on, by its bound runtime and connection record, for Ray's `agent_configuration`. */
export const createVoiceAgentAccounts = (database: PinnableDatabase, agentRepository: AgentVoiceProfileRepository): VoiceAgentAccountReader =>
  agentAccountReaderOver({ connections: new VoiceRuntimeConnectionRepository(database.kysely), runtimes: voiceRuntimeSource(agentRepository) });

/**
 * Each vendor's adapter for the vendor agents Radioso maintains, built once: Connect sets them up
 * with it as a `VoiceRuntimeProvisioner`, and a session start reads the language a session may set
 * with the same instance as a `VoiceSessionLanguageSource`.
 */
export const createVoiceRuntimeProvisioners = (fetch: typeof globalThis.fetch): Readonly<Record<VoiceVendor, VoiceRuntimeProvisioner & VoiceSessionLanguageSource>> => ({
  elevenlabs: createElevenLabsRuntimeProvisioner({ fetch }),
});

/**
 * Starts voice sessions on the vendor agent each Radioso agent is bound to: the ElevenLabs session
 * starter over `fetch`, the vendor key of the account the agent's vendor agent lives on (the
 * workspace's own from the workspace credential store, or Radioso's from `platform`, whose policy
 * also says whether a call on it may start), and a registry of started sessions
 * (`VoiceSessionRepository` in production). On a vendor agent Radioso
 * maintains (the runtime connections, `VoiceRuntimeConnectionRepository` in production) the start
 * also hands the page the call's first message, with the agent's greeting from chat's
 * `AgentGreetingReader` (`ChatBootstrapService`), and the call's language, which each vendor's
 * `VoiceSessionLanguageSource` (the provisioner from `createVoiceRuntimeProvisioners`) reads off the
 * vendor agent it keeps. The same service tells a page
 * whether to offer sessions, from the agent's publication (the agents module's
 * `AgentPublicationReader`), the key's presence alone (`hasCredentials` decrypts nothing) and
 * whether the backend holds the master key to read it.
 */
export const createVoiceSessionStartComposition = (deps: {
  agentRepository: AgentVoiceProfileRepository;
  publication: AgentPublicationReader;
  starts: VoiceSessionStartRegistry;
  connections: Pick<VoiceRuntimeConnectionStore, "find">;
  greetings: AgentGreetingReader;
  sessionLanguages: Readonly<Record<VoiceVendor, VoiceSessionLanguageSource>>;
  credentials: VoiceVendorCredentialStore;
  platform: Pick<VoicePlatformAccounts, "accountFor" | "mayConnect" | "mayStartCall">;
  fetch: typeof globalThis.fetch;
  metricsRegistry: MetricsRegistry | null;
  logger: AppLogger;
}): VoiceSessionStartPort & VoiceSessionAvailabilityPort =>
  new VoiceSessionStartService({
    agents: voiceProfileSource(deps.agentRepository),
    publication: deps.publication,
    credentials: voiceVendorCredentialReader(deps.credentials),
    platform: deps.platform,
    starters: { elevenlabs: createElevenLabsSessionStarter({ fetch: deps.fetch }) },
    starts: deps.starts,
    connections: deps.connections,
    greetings: voiceGreetingSource(deps.greetings),
    sessionLanguages: deps.sessionLanguages,
    newSessionKey: randomUUID,
    metrics: deps.metricsRegistry,
    logger: deps.logger,
  });

/** The label the dashboard's REST credential list shows for the credential a maintained vendor agent carries. */
const VOICE_RUNTIME_CREDENTIAL_LABEL = "Voice calls";
const VOICE_RUNTIME_CREDENTIAL_REVOKE_REASON = "voice_runtime_connection";

type VoiceRuntimeGrants = Pick<AccessGrantService, "issueGrant" | "revokeGrant" | "findGrantById" | "findAdmittingAgentChannelGrant">;

/**
 * The REST agent-channel credential a maintained vendor agent sends, over the access grants: an
 * `agent-api` grant on the `agent-api` channel, admitting any origin, that never expires (the
 * vendor holds it, and Radioso rotates it on Connect), listed on the agent's API card like any other.
 * Its fingerprint is the grant's token prefix, the part of the secret the API card shows.
 */
const voiceRuntimeChannelCredentials = (grants: VoiceRuntimeGrants): VoiceRuntimeChannelCredentials => {
  const lifecycleActor = (userId: string | null) => (userId ? { kind: "user" as const, id: userId } : null);
  return {
    issue: async ({ workspaceId, agentId, actor }) => {
      const { grant, token } = await grants.issueGrant({
        agentId,
        workspaceId,
        accountId: actor.accountId,
        actor: lifecycleActor(actor.userId),
        principalKind: "agent-api",
        channel: "agent-api",
        originConstraint: { mode: "allow-all", origins: [] },
        label: VOICE_RUNTIME_CREDENTIAL_LABEL,
        expiresAt: null,
      });
      return { credential: { id: grant.id, fingerprint: grant.tokenPrefix }, secret: token };
    },
    // The rule the completions route admits the vendor's turns by, from the access grants, for the
    // secret the vendor was handed: a rotation on the API card keeps the grant and swaps its secret.
    admitsHeldSecret: async ({ workspaceId, agentId, credential }) => {
      const grant = await grants.findAdmittingAgentChannelGrant(credential.id, { workspaceId, agentId, channel: "agent-api" });
      return grant !== null && grant.tokenPrefix === credential.fingerprint;
    },
    revoke: async ({ credentialId, actor }) => {
      const grant = await grants.findGrantById(credentialId);
      if (!grant || grant.revokedAt) return;
      await grants.revokeGrant({
        grantId: credentialId,
        accountId: actor.accountId,
        actor: lifecycleActor(actor.userId),
        reason: VOICE_RUNTIME_CREDENTIAL_REVOKE_REASON,
      });
    },
  };
};

/** The audit events a runtime connection leaves: ids, the vendor, its region and closed values. */
const createVoiceRuntimeConnectionAudit = (auditService: Pick<AuditPort, "record">): VoiceRuntimeConnectionAudit => ({
  connected: ({ accountId, workspaceId, ...metadata }) =>
    auditService.record({ accountId, workspaceId, eventType: "agent.voice_runtime.connected", eventStatus: "success", metadata }),
  disconnected: ({ accountId, workspaceId, ...metadata }) =>
    auditService.record({ accountId, workspaceId, eventType: "agent.voice_runtime.disconnected", eventStatus: "success", metadata }),
});

type AgentRuntimeProfileRepository = {
  findByIdAndWorkspaceId(agentId: string, workspaceId: string): Promise<Pick<AgentRecord, "name" | "voice" | "assistantDefaultLocale"> | null>;
};

/**
 * Connects agents' voice channels to vendor agents Radioso creates and maintains: each vendor's
 * provisioner (from `createVoiceRuntimeProvisioners`), the workspace's vendor key from the credential store or Radioso's
 * own account (`platform`) for a workspace that stores none and whose plan includes it, the connection
 * records and their per-agent lock, the access grants for the REST credential each vendor agent carries, and the agent
 * service as the binding's writer, so a binding is an agent write like any other.
 */
export const createVoiceRuntimeConnectionComposition = (deps: {
  connections: VoiceRuntimeConnectionStore;
  /** One change of an agent's connection at a time across instances (`PostgresVoiceRuntimeConnectionLock` in production). */
  lock: VoiceRuntimeConnectionLock;
  agentRepository: AgentRuntimeProfileRepository;
  agentService: Pick<AgentService, "get" | "update">;
  accessGrants: VoiceRuntimeGrants;
  credentials: VoiceVendorCredentialStore;
  platform: Pick<VoicePlatformAccounts, "accountFor" | "mayConnect">;
  provisioners: Readonly<Record<VoiceVendor, VoiceRuntimeProvisioner>>;
  /** `APP_BASE_URL`; unset, or its host unreachable from the public internet, nothing can be connected. */
  appBaseUrl: string | undefined;
  auditService: Pick<AuditPort, "record">;
  metricsRegistry: MetricsRegistry | null;
  logger: AppLogger;
}): VoiceRuntimeConnectionService =>
  new VoiceRuntimeConnectionService({
    lock: deps.lock,
    agents: {
      findRuntimeProfile: async ({ workspaceId, agentId }) => {
        const agent = await deps.agentRepository.findByIdAndWorkspaceId(agentId, workspaceId);
        return agent
          ? { name: agent.name, defaultLocale: agent.assistantDefaultLocale, runtime: agent.voice.runtime, enabled: agent.voice.enabled }
          : null;
      },
    },
    connections: deps.connections,
    credentials: voiceVendorCredentialReader(deps.credentials),
    platform: deps.platform,
    provisioners: deps.provisioners,
    channelCredentials: voiceRuntimeChannelCredentials(deps.accessGrants),
    binder: {
      bind: async ({ workspaceId, agentId, runtime, enabled }) => {
        const agent = await deps.agentService.get(workspaceId, agentId);
        await deps.agentService.update(workspaceId, agentId, { voice: { ...agent.voice, runtime, ...(enabled === undefined ? {} : { enabled }) } });
      },
    },
    completionsAddress: voiceRuntimeCompletionsAddress(deps.appBaseUrl),
    audit: createVoiceRuntimeConnectionAudit(deps.auditService),
    metrics: deps.metricsRegistry,
    logger: deps.logger,
  });

/**
 * Keeps each maintained vendor agent in step with its agent: a write that changes the agent's
 * default locale sets the vendor agent's language again, and an agent about to be deleted takes
 * its vendor agent and credential with it. Neither ever fails the agent write.
 */
export const keepVoiceRuntimesInStepWithAgents = (deps: {
  agents: Pick<AgentService, "onDefaultLocaleChange" | "onBeforeDelete">;
  connections: Pick<VoiceRuntimeConnectionService, "syncPrimaryLanguage" | "releaseForDeletedAgent">;
}): void => {
  deps.agents.onDefaultLocaleChange(({ workspaceId, agentId }) => deps.connections.syncPrimaryLanguage({ workspaceId, agentId }));
  deps.agents.onBeforeDelete((agent) => deps.connections.releaseForDeletedAgent(agent));
};

/**
 * Workspace and organization deletion's part for the vendor agents on Radioso's own account: a
 * workspace's cascade takes its agents without their delete hook, so the deletion reads those
 * connections inside its transaction and, once it committed, deletes each vendor agent with
 * Radioso's key, in the background. The deletion never waits on the vendor.
 */
export const releaseVoiceRuntimesOfDeletedWorkspaces = (deps: {
  platform: Pick<VoicePlatformAccounts, "accountFor">;
  provisioners: Readonly<Record<VoiceVendor, Pick<VoiceRuntimeProvisioner, "releaseAgent">>>;
  metricsRegistry: MetricsRegistry | null;
  logger: Pick<AppLogger, "info" | "warn">;
}): WorkspaceDeletionParticipant => {
  const release = releaseVendorAgentsOfDeletedWorkspaces({ ...deps, metrics: deps.metricsRegistry });
  return async (trx, workspaceIds) => {
    const held = await new VoiceRuntimeConnectionRepository(trx).findOnPlatform(workspaceIds);
    return async () => {
      if (held.length > 0) void release(held);
    };
  };
};

/**
 * Starts voice sessions on each agent's vendor agent and, over the same voice-runtime-connection
 * store, connects agents to vendor agents Radioso creates and maintains, keeping each maintained
 * vendor agent in step with its agent from then on, and tells the voice door which credential each
 * maintained vendor agent holds. One store and one per-agent lock
 * (`VoiceRuntimeConnectionRepository`/`PostgresVoiceRuntimeConnectionLock` in production) back
 * both compositions, since a session start reads a maintained vendor agent's binding to hand the
 * page its first message, and the connection composition writes that same binding.
 */
export const wireVoiceRuntimeConnections = (deps: {
  database: PinnableDatabase;
  publication: AgentPublicationReader;
  starts: VoiceSessionStartRegistry;
  greetings: AgentGreetingReader;
  agentRepository: AgentRuntimeProfileRepository;
  agentService: AgentService;
  accessGrants: VoiceRuntimeGrants;
  credentials: VoiceVendorCredentialStore;
  platform: VoicePlatformAccounts;
  fetch: typeof globalThis.fetch;
  /** Each vendor's provisioner, from `createVoiceRuntimeProvisioners`, the one `platform` locates its accounts with. */
  provisioners: Readonly<Record<VoiceVendor, VoiceRuntimeProvisioner & VoiceSessionLanguageSource>>;
  /** `APP_BASE_URL`; unset, or its host unreachable from the public internet, nothing can be connected. */
  appBaseUrl: string | undefined;
  auditService: Pick<AuditPort, "record">;
  metricsRegistry: MetricsRegistry | null;
  logger: AppLogger;
}) => {
  const voiceRuntimeConnectionStore = new VoiceRuntimeConnectionRepository(deps.database.kysely);
  const { provisioners } = deps;
  const voiceSessionStarts = createVoiceSessionStartComposition({
    agentRepository: deps.agentRepository,
    publication: deps.publication,
    starts: deps.starts,
    connections: voiceRuntimeConnectionStore,
    greetings: deps.greetings,
    sessionLanguages: provisioners,
    credentials: deps.credentials,
    platform: deps.platform,
    fetch: deps.fetch,
    metricsRegistry: deps.metricsRegistry,
    logger: deps.logger,
  });
  const voiceRuntimeConnections = createVoiceRuntimeConnectionComposition({
    connections: voiceRuntimeConnectionStore,
    lock: new PostgresVoiceRuntimeConnectionLock(deps.database),
    agentRepository: deps.agentRepository,
    agentService: deps.agentService,
    accessGrants: deps.accessGrants,
    credentials: deps.credentials,
    platform: deps.platform,
    provisioners,
    appBaseUrl: deps.appBaseUrl,
    auditService: deps.auditService,
    metricsRegistry: deps.metricsRegistry,
    logger: deps.logger,
  });
  keepVoiceRuntimesInStepWithAgents({ agents: deps.agentService, connections: voiceRuntimeConnections });
  return {
    voiceSessionStarts,
    voiceSessionAvailability: voiceSessionStarts,
    voiceRuntimeConnections,
    voiceRuntimeCredentials: runtimeCredentialCheckOver(voiceRuntimeConnectionStore),
  };
};
