import type { ConversationGrace, ConversationUsageLevel } from "./conversationUsageLevel.js";
import type { UsageLimitProfile } from "./usageLimitProfile.js";
import type { UsageKind } from "./usageWeight.js";

/** An account's plan and current-period usage, as `/me`, the staff console and Ray's tool read it. */
export interface AccountUsageSummary {
  accountId: string;
  profile: UsageLimitProfile | null;
  monthlyAnswers: {
    periodStart: string;
    resetAt: string;
    used: number;
    limit: number | null;
  };
  storedDocuments: {
    used: number;
    limit: number | null;
  };
  storedIndexedBytes: {
    used: number;
    limit: number | null;
  };
  monthlyIndexedBytes: {
    periodStart: string;
    resetAt: string;
    used: number;
    limit: number | null;
  };
  /** Present when the profile meters conversations. Values are conversations,
   *  to one decimal, because ten test runs are one. */
  monthlyConversations: {
    periodStart: string;
    resetAt: string;
    used: number;
    limit: number;
    /** Remaining prepaid top-up conversations from grants made in the last 12 months.
     *  `max(balance, 0)`: a negative balance (borrowed grace) reports 0 here rather
     *  than a negative credit figure. */
    credits: number;
    /** Conversations spendable before borrowing: max(used, limit) + max(balance, 0). Replaces
     *  `limit + credits` as the bar denominator, which drifts wrong once credits are partly spent. */
    capacity: number;
    /** How far a customer conversation may still push the account-wide balance negative. */
    grace: ConversationGrace;
    level: ConversationUsageLevel;
    byKind: Record<UsageKind, number>;
  } | null;
  /**
   * Voice calls, in seconds. `seconds` and `platformSeconds` are the period's call time as Radioso
   * measures it at each caller turn: every call's, and the part on Radioso's vendor account.
   * `balanceSeconds` is the prepaid voice-minute balance calls on Radioso's account spend from; it
   * carries over month to month. Voice never spends conversation units.
   */
  monthlyVoice: {
    periodStart: string;
    resetAt: string;
    seconds: number;
    platformSeconds: number;
    balanceSeconds: number;
  };
}
