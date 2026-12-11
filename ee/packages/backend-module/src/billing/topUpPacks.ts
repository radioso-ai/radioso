import { PLAN_CATALOG, findPlan, type PlanCatalog } from "@radioso/plan-catalog";

import type { VoicePlatformOffer } from "../radiosoModuleTypes.js";
import type { VoiceGrantSource } from "../usageLimits/voiceBalance.js";

/**
 * What a prepaid pack buys: conversations on the plan's meter, or voice minutes on Radioso's
 * vendor account. Each pack has its own Stripe price, its own plan flag, and its own auto top-up.
 */
export type TopUpPackKind = "conversations" | "voice_minutes";

const TOP_UP_PACK_KINDS: readonly TopUpPackKind[] = ["conversations", "voice_minutes"];

/** How a pack reaches an account: a checkout the account paid, or an auto top-up charge. */
type TopUpPackGrantSource = Extract<VoiceGrantSource, "purchase" | "auto_top_up">;

/** The usage writes a granted pack lands in (`EnterpriseUsageLimitService` in production). */
export interface TopUpPackGrants {
  addCredits(input: { accountId: string; conversations: number; reference: string }): Promise<{ applied: boolean }>;
  addVoiceSeconds(input: {
    accountId: string;
    seconds: number;
    reference: string;
    source: TopUpPackGrantSource;
  }): Promise<{ applied: boolean }>;
}

export const topUpPackLookupKey = (pack: TopUpPackKind): string =>
  pack === "voice_minutes" ? PLAN_CATALOG.voiceMinutes.stripeLookupKey : PLAN_CATALOG.topUp.stripeLookupKey;

/** The pack a Stripe price sells, by its lookup key; null for any other price. */
export const topUpPackForLookupKey = (lookupKey: string | null): TopUpPackKind | null =>
  TOP_UP_PACK_KINDS.find((pack) => topUpPackLookupKey(pack) === lookupKey) ?? null;

/**
 * Whether the catalog sells this pack on the plan: `topUps` for conversations, `voiceMinutes` for
 * voice minutes. A plan id the catalog does not list (a legacy plan or a hand-assigned profile)
 * buys neither.
 */
export const planSellsTopUpPack = (planId: string, pack: TopUpPackKind): boolean => {
  const plan = findPlan(planId);
  return (pack === "voice_minutes" ? plan?.voiceMinutes : plan?.topUps) ?? false;
};

/**
 * What this stack sells and advertises: the catalog's packs per plan, less the voice-minute pack on
 * a stack that runs no voice call on Radioso's own vendor account, the only calls those minutes pay
 * for. Built once from the host's {@link VoicePlatformOffer}; checkout, auto top-up and its sweep,
 * the billing summary, Ray's usage read, the voice platform policy and the public plan catalog all
 * ask it.
 */
export interface TopUpPackSales {
  /** Whether an account on this plan may buy this pack here. */
  sells(planId: string, pack: TopUpPackKind): boolean;
  /** The packs this stack sells on some plan; auto top-up runs for these alone. */
  readonly packs: readonly TopUpPackKind[];
  /** The plan catalog as this stack publishes it. */
  readonly catalog: PublishedPlanCatalog;
}

/** The public plan catalog: the voice-minute pack is absent where the stack sells none. */
type PublishedPlanCatalog = Omit<PlanCatalog, "voiceMinutes"> & Partial<Pick<PlanCatalog, "voiceMinutes">>;

/** The catalog without the voice-minute pack, and with no plan selling it. */
const catalogWithoutVoiceMinutes = (): PublishedPlanCatalog => {
  const { voiceMinutes: _voiceMinutes, ...rest } = PLAN_CATALOG;
  return { ...rest, plans: PLAN_CATALOG.plans.map((plan) => ({ ...plan, voiceMinutes: false })) };
};

export const topUpPackSales = (voicePlatform: VoicePlatformOffer): TopUpPackSales => ({
  sells: (planId, pack) => (pack !== "voice_minutes" || voicePlatform.offered) && planSellsTopUpPack(planId, pack),
  packs: TOP_UP_PACK_KINDS.filter((pack) => pack !== "voice_minutes" || voicePlatform.offered),
  catalog: voicePlatform.offered ? PLAN_CATALOG : catalogWithoutVoiceMinutes(),
});

/** An auto top-up invoice's pack, from its `radioso_pack` metadata; invoices that name none buy conversations. */
export const topUpPackOf = (metadataValue: string | undefined): TopUpPackKind =>
  metadataValue === "voice_minutes" ? "voice_minutes" : "conversations";

/** Grants one pack under `reference`, once: a replayed reference applies nothing. */
export const grantTopUpPack = async (
  usage: TopUpPackGrants,
  pack: TopUpPackKind,
  input: { accountId: string; reference: string; source: TopUpPackGrantSource },
): Promise<{ applied: boolean }> => {
  const result =
    pack === "voice_minutes"
      ? await usage.addVoiceSeconds({
          accountId: input.accountId,
          seconds: PLAN_CATALOG.voiceMinutes.packMinutes * 60,
          reference: input.reference,
          source: input.source,
        })
      : await usage.addCredits({ accountId: input.accountId, conversations: PLAN_CATALOG.topUp.conversations, reference: input.reference });
  return { applied: result.applied };
};

/** What one pack holds, for the audit event that records its grant. */
export const topUpPackGrantFacts = (pack: TopUpPackKind): Record<string, number> =>
  pack === "voice_minutes"
    ? { voiceMinutes: PLAN_CATALOG.voiceMinutes.packMinutes }
    : { conversations: PLAN_CATALOG.topUp.conversations };
