import { PLAN_CATALOG, type UsageCountKind } from "@radioso/plan-catalog";

import type { AnswerUsageKind } from "../radiosoModuleTypes.js";
import { TENTHS_PER_CONVERSATION } from "./conversationUsageLevel.js";

/**
 * The countable units this service meters, derived from
 * `@radioso/plan-catalog`'s `UsageCountKind` rather than redeclared by hand, so
 * a kind the catalog adds shows up here automatically. `"other"` is excluded:
 * it is a reserved weight in the catalog for surfaces nothing maps to yet, and
 * `surfaceWeight()` below never returns it. Admitting it here would push an
 * `other: 0` entry into every `byKind` usage summary — including the
 * `/accounts/:id/usage` and `/me` HTTP responses — for a kind no charge ever
 * produces. `"onboarding"` is excluded for the same reason: it is free on every
 * plan, so `usageWeight()` opens no reservation for it; the catalog's onboarding
 * turn cap bounds Ray's onboarding turns instead.
 */
export type UsageKind = Exclude<UsageCountKind, "other" | "onboarding">;

const UNMETERED_KINDS: ReadonlySet<UsageCountKind> = new Set(["other", "onboarding"]);

export const USAGE_KINDS: readonly UsageKind[] = (
  Object.keys(PLAN_CATALOG.countsAs) as UsageCountKind[]
).filter((kind): kind is UsageKind => !UNMETERED_KINDS.has(kind));

type SurfaceWeight = {
  kind: UsageKind;
  tenths: number;
  /** Customer conversations pay once per block of replies; everything else pays per call. */
  perConversationBlock: boolean;
};

/** `PLAN_CATALOG.countsAs[kind]` conversation-equivalents, as integer tenths. */
export const tenthsFor = (kind: UsageKind): number => PLAN_CATALOG.countsAs[kind] * TENTHS_PER_CONVERSATION;

/**
 * The public counting table on radioso.ai/pricing, keyed on the `usage` kind every
 * caller declares. Keep it in step with `COUNTS_AS` on the website. `surface` is
 * attribution only (logs/audit) and never drives pricing here — an unfamiliar or
 * mislabeled surface string cannot silently bill as a full customer conversation.
 * The *weight* each kind costs comes from `PLAN_CATALOG.countsAs`, the single
 * source of truth for the counting table, so the two can never drift apart.
 */
export const usageWeight = (usage: AnswerUsageKind): SurfaceWeight | null => {
  switch (usage) {
    // The widget greeting on open. A visitor who opens the widget and leaves
    // has not had a conversation.
    case "greeting":
      return null;
    // A turn of a call on Radioso's vendor account: the account's prepaid voice minutes pay for
    // the call (`recordVoiceTime`), so its answer spends no conversation units.
    case "voice_call_turn":
      return null;
    // A Ray turn in an onboarding thread, or the brief's first-answer test turn: free on every
    // plan (`countsAs.onboarding` is 0). `onboardingTurnsPerWorkspace` bounds Ray's turns and the
    // probe turns together.
    case "onboarding":
      return null;
    case "copilot_turn":
      return { kind: "copilot", tenths: tenthsFor("copilot"), perConversationBlock: false };
    // The dashboard test chat, Workbench replays, eval runs, and test executions:
    // two for one. A test reply is a full turn, so this is cheaper than a
    // customer conversation without being sold at cost.
    case "test_run":
      return { kind: "test_run", tenths: tenthsFor("test_run"), perConversationBlock: false };
    // Every Pulse report is on demand. There is no scheduled run.
    case "pulse_report":
      return { kind: "pulse_report", tenths: tenthsFor("pulse_report"), perConversationBlock: false };
    // A PDF page a vision model read while processing a document.
    case "page_read":
      return { kind: "page_read", tenths: tenthsFor("page_read"), perConversationBlock: false };
    // Standalone answers over the API: each call is its own conversation.
    case "standalone_answer":
      return { kind: "conversation", tenths: tenthsFor("conversation"), perConversationBlock: false };
    // Every customer channel: website_embed, anonymous, slack, whatsapp, agent_api, mcp, assistant.
    case "conversation_reply":
      return { kind: "conversation", tenths: tenthsFor("conversation"), perConversationBlock: true };
    default: {
      const exhaustive: never = usage;
      throw new Error(`Unhandled answer usage kind: ${String(exhaustive)}`);
    }
  }
};
