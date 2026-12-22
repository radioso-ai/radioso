import plansJson from "./plans.json" with { type: "json" };

export type PlanId = "comet" | "satellite" | "planet";

export type PlanModels = "managed" | "byok";

export type PlanSupport = "community" | "email" | "priority";

/** How often a website source may recrawl itself on its own, at fastest. */
export type PlanRecrawlCadence = "daily" | "weekly" | "monthly";

/**
 * How the app finds a plan in Stripe. Prices are looked up by `lookup_key` at checkout time, so a
 * price change is a new Stripe price with the key transferred (`transfer_lookup_key`) — no app
 * config changes. Webhooks go the other way, price → plan, by reading the plan id from the Stripe
 * product's metadata under {@link STRIPE_PLAN_METADATA_KEY}; every price on that product, current
 * or grandfathered, resolves to the same plan.
 */
export interface PlanStripePricing {
  readonly monthLookupKey: string;
  readonly yearLookupKey: string;
}

/** Stripe product metadata key whose value is the plan id (`satellite`, `planet`). */
export const STRIPE_PLAN_METADATA_KEY = "plan";

export interface Plan {
  readonly id: PlanId;
  readonly name: string;
  readonly priceCents: number;
  readonly annualPriceCents: number | null;
  readonly interval: "month";
  readonly monthlyConversations: number;
  /** Contact and operator-notification recipient emails allowed per workspace per UTC day. */
  readonly dailyNotificationEmails: number;
  /**
   * The fastest scheduled recrawl a website source may run at. A workspace that moves to a plan with
   * a slower one keeps its sources' chosen cadence and recrawls at this one.
   */
  readonly fastestRecrawlCadence: PlanRecrawlCadence;
  readonly storedBytes: number;
  readonly monthlyIndexedBytes: number;
  readonly documents: number;
  readonly models: PlanModels;
  readonly support: PlanSupport;
  /**
   * Whether the prepaid conversation top-up pack is sold on this plan. `false` on the free plan
   * (CFO-approved 2026-09-15): a free account plus a few top-up packs would undercut the cheapest
   * paid plan. An account on a plan id the catalog does not list (a legacy or hand-assigned
   * profile) is likewise ineligible — see `isTopUpEligible` in the backend module's billing code.
   */
  readonly topUps: boolean;
  /**
   * Whether the plan sells the prepaid voice-minute pack ({@link PlanVoiceMinutes}), which pays for
   * calls on Radioso's own voice vendor account. Paid plans only (owner-approved 2026-12-09); a
   * workspace on any plan may still bring its own vendor key.
   */
  readonly voiceMinutes: boolean;
  /** Null on the free plan: nothing to buy. */
  readonly stripe: PlanStripePricing | null;
}

export interface PlanTopUp {
  readonly conversations: number;
  readonly priceCents: number;
  readonly stripeLookupKey: string;
}

/**
 * Opt-in auto top-up's per-account pack cap. `defaultMaxPacksPerMonth` is the cap a newly
 * enabled account starts with; `maxPacksPerMonthLimit` is the upper bound an account may raise
 * it to. The same cap holds for each pack on its own: the conversation pack ({@link PlanTopUp},
 * on a plan with `topUps: true`) and the voice-minute pack ({@link PlanVoiceMinutes}, on a plan
 * with `voiceMinutes: true`).
 */
export interface PlanAutoTopUp {
  readonly defaultMaxPacksPerMonth: number;
  readonly maxPacksPerMonthLimit: number;
}

/**
 * The prepaid voice-minute pack: call time on Radioso's own voice vendor account, sold apart from
 * the plan's conversations and kept as a balance of seconds. A minute costs
 * `packPriceCents / packMinutes`; only the pack is stored.
 */
export interface PlanVoiceMinutes {
  readonly packMinutes: number;
  readonly packPriceCents: number;
  readonly stripeLookupKey: string;
}

/** The provider names the backend's capability resolver accepts. */
export type ManagedModelProvider = "openai" | "openai-compatible" | "gemini" | "claude";

/** A provider/model pair as the backend's capability resolver names them. */
export interface ManagedModelSelection {
  readonly provider: ManagedModelProvider;
  readonly model: string;
}

/**
 * The model set a workspace on a `models: "managed"` plan runs when it has no provider key of its
 * own. `chat` covers answers and Ray; `default` covers every other text capability (rewrite,
 * rerank). Embeddings are never managed. This is the only place these model names live.
 */
export interface PlanManagedModels {
  readonly chat: ManagedModelSelection;
  readonly default: ManagedModelSelection;
}

export type UsageCountKind = "conversation" | "copilot" | "test_run" | "pulse_report" | "page_read" | "onboarding" | "other";

/** Conversations each kind counts as, a fixed weight per use. */
export type PlanUsageWeights = Readonly<Record<UsageCountKind, number>>;

/**
 * Whether catalog prices include VAT. Every Stripe price the catalog defines carries this as its
 * `tax_behavior`; `exclusive` means Stripe Tax adds VAT on top of the catalog number at checkout.
 */
export type PlanTaxBehavior = "exclusive" | "inclusive";

export interface PlanCatalog {
  readonly currency: string;
  readonly taxBehavior: PlanTaxBehavior;
  readonly plans: readonly Plan[];
  readonly defaultPlanId: PlanId;
  readonly selfServeCeilingPlanId: PlanId;
  readonly repliesPerConversation: number;
  /**
   * The share of a profile's monthly conversation limit a customer conversation may still
   * borrow once the plan allowance and prepaid credits both run out, as a negative credit
   * balance (debt the next top-up repays; a period reset alone does not). Internal usage kinds (Ray, test runs,
   * Pulse) never borrow. `0.1` on a 50-conversation plan borrows 5.
   */
  readonly conversationGraceShare: number;
  readonly countsAs: PlanUsageWeights;
  /**
   * The onboarding turns a workspace may take together: Ray's turns in its onboarding threads and the
   * test turns onboarding runs on the new agent (the first answer). Onboarding counts as 0
   * conversations on every plan, so this cap is what bounds it, beside the per-operator turn rate.
   */
  readonly onboardingTurnsPerWorkspace: number;
  readonly topUp: PlanTopUp;
  readonly autoTopUp: PlanAutoTopUp;
  readonly voiceMinutes: PlanVoiceMinutes;
  readonly managedModels: PlanManagedModels;
}

// Everything in PLAN_CATALOG is public: `GET /api/v1/plans` serves it unauthenticated. Numbers
// staff alone may see (model list prices, the margin flag) live in `MODEL_SPEND_ESTIMATE`.
//
// `resolveJsonModule` infers widened primitive types (string, number) for JSON literals, not the
// literal-union types plan ids and enum-like fields carry here, so the JSON import cannot satisfy
// `PlanCatalog` by direct assignment. The catalog invariants suite is the compile-time check's
// runtime counterpart: it asserts the literal values this annotation cannot.
export const PLAN_CATALOG: PlanCatalog = plansJson as PlanCatalog;

export const findPlan = (id: string): Plan | undefined =>
  PLAN_CATALOG.plans.find((plan) => plan.id === id);

export const formatPrice = (cents: number, currency: string = PLAN_CATALOG.currency): string => {
  const isWhole = cents % 100 === 0;
  return new Intl.NumberFormat("en", {
    style: "currency",
    currency,
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: isWhole ? 0 : 2,
  }).format(cents / 100);
};

export { findModelListPrice, MODEL_SPEND_ESTIMATE, type ModelListPrice, type ModelSpendEstimate } from "./modelSpend.js";
