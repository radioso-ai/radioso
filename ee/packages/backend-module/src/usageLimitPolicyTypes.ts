/**
 * The usage-limit port EE implements, mirrored from OSS's `backend/src/shared/domain/usageLimitPolicy.ts`
 * so EE can price a reservation without importing OSS types directly. Re-exported by
 * `radiosoModuleTypes.ts`.
 */

export interface UsageLimitReservation {
  commit(): Promise<void>;
  release(): Promise<void>;
}

export interface IndexedStorageReservationInput {
  accountId?: string | null;
  workspaceId: string;
  contentSizeBytes: number;
  sourceKind?: string;
  externalDocumentId?: string | null;
}

export interface MonthlyIndexedContentReservationInput {
  accountId?: string | null;
  workspaceId: string;
  contentSizeBytes: number;
  sourceKind?: string;
  externalDocumentId?: string | null;
}

/**
 * Mirrors OSS's `AnswerUsageKind` (in `backend/src/shared/domain/usageLimitPolicy.ts`). Kept
 * structurally compatible so EE can price a reservation without importing OSS types directly, the
 * same arrangement the rest of this file uses.
 */
export type AnswerUsageKind =
  | "conversation_reply"
  | "standalone_answer"
  | "greeting"
  | "copilot_turn"
  | "test_run" | "pulse_report" | "page_read"
  | "voice_call_turn"
  | "onboarding";

/** Mirrors OSS's `VoiceVendorAccount` (in `backend/src/shared/domain/voiceVendor.ts`). */
type VoiceVendorAccount = "workspace" | "platform";

/** Mirrors OSS's `VoiceTimeRecordInput` (in `backend/src/shared/domain/usageLimitPolicy.ts`). */
export interface VoiceTimeRecordInput {
  accountId?: string | null;
  workspaceId: string;
  /** Call time since the call was last charged, in whole seconds. */
  seconds: number;
  /** Whose vendor account the call runs on, and so who the vendor bills for it. */
  vendorCredential: VoiceVendorAccount;
}

/**
 * Mirrors OSS's `UsageLimitResource` (in `backend/src/shared/domain/usageLimitPolicy.ts`): the
 * allowances a refusal may name, which OSS reads off `details.resource`.
 */
export type UsageLimitResource =
  | "monthly_answers"
  | "monthly_conversations"
  | "stored_documents"
  | "stored_indexed_bytes"
  | "monthly_indexed_bytes"
  | "voice_minutes"
  | "onboarding_turns";

/**
 * Mirrors OSS's `DocumentCapacityUsage` (in `backend/src/shared/domain/usageLimitPolicy.ts`).
 */
export interface DocumentCapacityUsage {
  storedDocuments: { used: number; limit: number | null };
  storedIndexedBytes: { used: number; limit: number | null };
  monthlyIndexedBytes: { used: number; limit: number | null };
}

/**
 * Mirrors OSS's `DocumentCapacityReadPort` (in `backend/src/shared/domain/usageLimitPolicy.ts`).
 * A narrow read consumed only by the documents reviewed-operation service, kept off
 * `UsageLimitPolicy` so its reservation fakes never need to stub it.
 */
export interface DocumentCapacityReadPort {
  getDocumentCapacityUsage(input: { accountId?: string | null; workspaceId: string }): Promise<DocumentCapacityUsage>;
}

type PlanLimitLookup = { accountId?: string | null; workspaceId: string };

export interface UsageLimitPolicy {
  getNotificationEmailDailyLimit?(input: PlanLimitLookup): Promise<number | null>;
  getPublicChatMessagesPerMinute?(input: PlanLimitLookup): Promise<number | null>;
  getFastestRecrawlCadence?(input: PlanLimitLookup): Promise<"daily" | "weekly" | "monthly" | null>;
  getOnboardingTurnLimit?(input: PlanLimitLookup): Promise<number | null>;
  reserveAnswer(input: {
    accountId?: string | null;
    workspaceId: string;
    /** Attribution only (logs/audit). Pricing comes from `usage`. */
    surface: string;
    usage: AnswerUsageKind;
    /** Customer conversations are metered in blocks of replies; pass the id so
     *  the second reply of a conversation is not charged like the first. */
    conversationId?: string | null;
  }): Promise<UsageLimitReservation>;
  reserveDocument(input: {
    accountId?: string | null;
    workspaceId: string;
    sourceKind: string;
    externalDocumentId?: string | null;
  }): Promise<UsageLimitReservation>;
  reserveIndexedStorage(input: IndexedStorageReservationInput): Promise<UsageLimitReservation>;
  reserveMonthlyIndexedContent(input: MonthlyIndexedContentReservationInput): Promise<UsageLimitReservation>;
  /** One write: the seconds, and their price on a platform call; a refusal records nothing. */
  recordVoiceTime(input: VoiceTimeRecordInput): Promise<void>;
}
