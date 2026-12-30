import type { VoiceVendorAccount } from "./voiceVendor.js";

export interface UsageLimitReservation {
  commit(): Promise<void>;
  release(): Promise<void>;
}

/** A bounded read used by owners to explain document capacity before a batch writes. */
interface StoredDocumentUsage {
  readonly used: number;
  readonly limit: number | null;
}

export interface DocumentCapacityUsage {
  readonly storedDocuments: StoredDocumentUsage;
  readonly storedIndexedBytes: StoredDocumentUsage;
  readonly monthlyIndexedBytes: StoredDocumentUsage;
}

/**
 * A narrow read used only by the documents reviewed-operation service, to explain capacity
 * before it plans a batch write. Kept separate from {@link UsageLimitPolicy} because it is a
 * read with a single consumer, not a reservation: bundling it into the reservation port would
 * force every reservation fake across the test suite to also stub a read none of them exercise.
 */
export interface DocumentCapacityReadPort {
  getDocumentCapacityUsage(input: { accountId?: string | null; workspaceId: string }): Promise<DocumentCapacityUsage>;
}

/** What an answer reservation is, for metering. Callers declare it; the EE policy prices it. */
export type AnswerUsageKind =
  | "conversation_reply" // a reply in a customer conversation; metered per block of replies
  | "standalone_answer" // one-shot retrieval/MCP answer; each call is its own conversation
  | "greeting" // widget greeting on open; free on the conversation meter
  | "copilot_turn" // Ray turn or Ray probe
  | "test_run" // dashboard test chat, workbench replay, eval replay, test execution
  | "pulse_report" // Audience Pulse report
  | "page_read" // a PDF page a model read during document processing
  | "voice_call_turn" // a reply in a call on Radioso's voice account; the call's minutes price it
  | "onboarding"; // a Ray turn in an onboarding thread or the brief's first-answer test turn (each counted toward the onboarding turn cap); free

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
 * Seconds of a voice call Radioso measured, for the account the workspace belongs to. A call on the
 * workspace's own vendor key is recorded and never refused; one on Radioso's vendor account spends
 * the plan's allowance at the voice minute's price, and is refused when that is out.
 */
export interface VoiceTimeRecordInput {
  accountId?: string | null;
  workspaceId: string;
  /** Call time since the call was last charged, in whole seconds. */
  seconds: number;
  vendorCredential: VoiceVendorAccount;
}

export interface UsageLimitPolicy {
  /**
   * Resolves the workspace's plan-owned daily allowance for contact and operator-notification
   * recipient emails. Optional so host modules compiled against the older reservation-only port
   * keep working; {@link resolveNotificationEmailDailyLimit} supplies the finite OSS default.
   */
  getNotificationEmailDailyLimit?(input: {
    accountId?: string | null;
    workspaceId: string;
  }): Promise<number | null>;
  /**
   * Public chat messages per minute the workspace's plan lets all of its visitors send together.
   * Null, or a policy without this method, keeps the deployment's own workspace budget
   * (`PUBLIC_CHAT_GLOBAL_RATE_LIMIT_MAX_ATTEMPTS`).
   */
  getPublicChatMessagesPerMinute?(input: {
    accountId?: string | null;
    workspaceId: string;
  }): Promise<number | null>;
  /**
   * The fastest cadence the workspace's plan lets a website source recrawl itself at. Null, or a
   * policy without this method, sets no ceiling: `daily` is allowed.
   */
  getFastestRecrawlCadence?(input: {
    accountId?: string | null;
    workspaceId: string;
  }): Promise<"daily" | "weekly" | "monthly" | null>;
  /**
   * How many onboarding turns the workspace may take, together: the operator messages its
   * onboarding threads hold, and each test turn onboarding runs on the draft (the first answer).
   * Onboarding turns reserve the free `onboarding` kind, so this cap is what bounds them. Null, or a policy without this method, sets
   * no cap: a self-hosted deployment pays its own model bill.
   */
  getOnboardingTurnLimit?(input: {
    accountId?: string | null;
    workspaceId: string;
  }): Promise<number | null>;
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
  /**
   * Records the call's seconds, and their price on a call Radioso pays the vendor for, as one write:
   * nothing to commit or release. Rejects with a usage refusal ({@link isUsageLimitExceededError})
   * when the account cannot pay, having recorded nothing.
   */
  recordVoiceTime(input: VoiceTimeRecordInput): Promise<void>;
}

export const DEFAULT_NOTIFICATION_EMAIL_DAILY_LIMIT = 100;

export const resolveNotificationEmailDailyLimit = async (
  policy: Pick<UsageLimitPolicy, "getNotificationEmailDailyLimit">,
  input: { accountId?: string | null; workspaceId: string },
): Promise<number> => {
  const resolved = await policy.getNotificationEmailDailyLimit?.(input);
  return typeof resolved === "number" && Number.isInteger(resolved) && resolved >= 0
    ? resolved
    : DEFAULT_NOTIFICATION_EMAIL_DAILY_LIMIT;
};

/**
 * Stable error code emitted by usage-limit enforcement (EE) when a tier cap is
 * reached. Recognised structurally so OSS code can react to quota exhaustion
 * without depending on the EE module that throws it.
 */
export const USAGE_LIMIT_EXCEEDED_CODE = "usage_limit_exceeded";

export const isUsageLimitExceededError = (
  error: unknown,
): error is { code: string; statusCode?: number; message?: string } =>
  Boolean(
    error &&
      typeof error === "object" &&
      "code" in error &&
      (error as { code?: unknown }).code === USAGE_LIMIT_EXCEEDED_CODE,
  );

/**
 * The allowances a usage refusal can name (its `details.resource`): the vocabulary a policy (EE)
 * refuses in, read here so OSS code can tell them apart without depending on the policy.
 */
const USAGE_LIMIT_RESOURCES = [
  "monthly_answers",
  "monthly_conversations",
  "stored_documents",
  "stored_indexed_bytes",
  "monthly_indexed_bytes",
  "voice_minutes",
  "onboarding_turns",
] as const;

export type UsageLimitResource = (typeof USAGE_LIMIT_RESOURCES)[number];

/** The allowance a usage refusal names; null for any other error, or an allowance outside the vocabulary. */
export const usageLimitResourceOf = (refusal: unknown): UsageLimitResource | null => {
  if (!isUsageLimitExceededError(refusal)) return null;
  const details = "details" in refusal ? (refusal as { details?: unknown }).details : null;
  const resource = details && typeof details === "object" && "resource" in details ? (details as { resource?: unknown }).resource : null;
  return USAGE_LIMIT_RESOURCES.find((known) => known === resource) ?? null;
};

const noopReservation: UsageLimitReservation = {
  async commit() {},
  async release() {},
};

export class NoopUsageLimitPolicy implements UsageLimitPolicy {
  async getNotificationEmailDailyLimit(): Promise<number> {
    return DEFAULT_NOTIFICATION_EMAIL_DAILY_LIMIT;
  }

  /** No plans, so no ceiling on how often a website source recrawls. */
  async getFastestRecrawlCadence(): Promise<null> {
    return null;
  }

  async reserveAnswer(): Promise<UsageLimitReservation> {
    return noopReservation;
  }

  async reserveDocument(): Promise<UsageLimitReservation> {
    return noopReservation;
  }

  async reserveIndexedStorage(_input: IndexedStorageReservationInput): Promise<UsageLimitReservation> {
    return noopReservation;
  }

  async reserveMonthlyIndexedContent(_input: MonthlyIndexedContentReservationInput): Promise<UsageLimitReservation> {
    return noopReservation;
  }

  async recordVoiceTime(_input: VoiceTimeRecordInput): Promise<void> {}
}

/** OSS default for {@link DocumentCapacityReadPort}: unbounded, until a module (EE) registers a metered reader. */
export class NoopDocumentCapacityReadPort implements DocumentCapacityReadPort {
  async getDocumentCapacityUsage(): Promise<DocumentCapacityUsage> {
    return { storedDocuments: { used: 0, limit: null }, storedIndexedBytes: { used: 0, limit: null }, monthlyIndexedBytes: { used: 0, limit: null } };
  }
}
