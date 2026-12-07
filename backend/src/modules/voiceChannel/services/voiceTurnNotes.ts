import type { VoiceTurnFacts } from "../../chat/contracts/index.js";
import { errorClassOf } from "../../../shared/observability/errorClass.js";
import type { AppLogger } from "../../../shared/observability/logger.js";
import type { VoiceTurnInput } from "../domain.js";
import type { ReplayableVoiceExchange, VoiceSessionMemory } from "./voiceSessionMemory.js";
import { recordVoiceReplyInterrupted, type VoiceTurnMetricsSink } from "./voiceTurnMetrics.js";
import type { VoiceTurnRecord } from "./voiceTurnRecord.js";
import { turnFactsOf } from "./voiceTurnReport.js";

/** Durable notes on a session's turns, keyed to their stored replies. Never the reply's text. */
export interface VoiceTurnNotes {
  /**
   * The vendor replayed a reply that had finished cut short: how much of it the caller heard. (A
   * reply cut off while it streamed is stored marked, and audited, by chat with its heard part.)
   */
  replyInterrupted(note: {
    workspaceId: string;
    conversationId: string;
    assistantMessageId: string;
    heardCharacterCount: number;
    spokenCharacterCount: number;
  }): Promise<void>;
  /** An identical re-request heard the stored reply again, without a new turn. */
  replyReplayed(note: { workspaceId: string; conversationId: string; assistantMessageId: string }): Promise<void>;
  /** A turn spoke a teammate's replies and completed, and they are recorded as spoken: by id only. */
  operatorRepliesSpoken(note: { workspaceId: string; conversationId: string; messageIds: string[] }): Promise<void>;
  /** How the turn went for its caller, kept on the reply it stored and spoke: timings and closed values only. */
  turnFacts(note: { workspaceId: string; conversationId: string; assistantMessageId: string; facts: VoiceTurnFacts }): Promise<void>;
}

/** How long a turn's audit note may take before it is reported as not recorded. */
const NOTE_TIMEOUT_MS = 5_000;

class VoiceTurnNoteTimeoutError extends Error {
  constructor() {
    super(`Voice turn note took longer than ${NOTE_TIMEOUT_MS} ms`);
    this.name = "VoiceTurnNoteTimeoutError";
  }
}

/** The note, or a timeout error once it has taken too long; the write itself goes on either way. */
export const withinNoteTimeout = <T>(note: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new VoiceTurnNoteTimeoutError()), NOTE_TIMEOUT_MS);
  });
  return Promise.race([note, timeout]).finally(() => clearTimeout(timer));
};

interface VoiceTurnNoteWriterDependencies {
  notes?: VoiceTurnNotes | undefined;
  logger: Pick<AppLogger, "info" | "warn">;
  metrics?: VoiceTurnMetricsSink | null | undefined;
}

/**
 * Writes a session's turn notes off the turn's path: the turn neither waits for a write nor fails
 * with it, and a note that fails or takes too long is logged by name. Ids and counts only.
 */
export class VoiceTurnNoteWriter {
  constructor(private readonly dependencies: VoiceTurnNoteWriterDependencies) {}

  replayed(input: VoiceTurnInput, exchange: ReplayableVoiceExchange): void {
    const { notes } = this.dependencies;
    if (!notes) {
      return;
    }
    const note = {
      workspaceId: input.session.workspaceId,
      conversationId: exchange.conversationId,
      assistantMessageId: exchange.reply.messageId,
    };
    withinNoteTimeout(notes.replyReplayed(note)).catch((error: unknown) => this.warnNoteFailed(input, "reply_replayed", note.conversationId, error));
  }

  /** Writes a finished reply's interruption note, once the session reserved it. */
  interruption(input: VoiceTurnInput, reservation: ReturnType<VoiceSessionMemory["reserveInterruption"]>): void {
    if (!reservation) {
      return;
    }
    const { interruption } = reservation;
    const recorded = (): void => {
      reservation.recorded();
      this.reportInterruption(input, { ...interruption, partial: false });
    };
    const notes = this.dependencies.notes;
    if (!notes) {
      recorded();
      return;
    }
    withinNoteTimeout(notes.replyInterrupted({ workspaceId: input.session.workspaceId, ...interruption })).then(recorded, (error: unknown) => {
      reservation.failed();
      this.warnNoteFailed(input, "reply_interrupted", interruption.conversationId, error);
    });
  }

  /** Counts and logs an interrupted reply once its record is durable. Ids and counts only. */
  reportInterruption(
    input: VoiceTurnInput,
    interruption: { conversationId: string; assistantMessageId: string; heardCharacterCount: number; spokenCharacterCount: number; partial: boolean },
  ): void {
    recordVoiceReplyInterrupted(this.dependencies.metrics, interruption.partial);
    this.dependencies.logger.info({
      agentId: input.session.agentId,
      vendor: input.session.vendor,
      ...interruption,
    }, "Voice reply was interrupted");
  }

  /** Keeps the finished turn's facts on the reply it stored. */
  turnFacts(input: VoiceTurnInput, record: VoiceTurnRecord): void {
    const { notes } = this.dependencies;
    const { conversationId } = record;
    const kept = turnFactsOf(record);
    if (!notes || !conversationId || !kept) {
      return;
    }
    withinNoteTimeout(notes.turnFacts({ workspaceId: input.session.workspaceId, conversationId, ...kept }))
      .catch((error: unknown) => this.warnNoteFailed(input, "turn_facts", conversationId, error));
  }

  /** Names the note that failed (the teammate replies' audit warns the same way from the speaker). */
  private warnNoteFailed(input: VoiceTurnInput, note: "reply_interrupted" | "reply_replayed" | "turn_facts", conversationId: string, error: unknown): void {
    this.dependencies.logger.warn({
      agentId: input.session.agentId,
      vendor: input.session.vendor,
      conversationId,
      errorClass: errorClassOf(error),
      note,
    }, "Voice turn note could not be recorded");
  }
}
