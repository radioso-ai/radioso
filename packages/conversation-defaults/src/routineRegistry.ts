import type {
  ClarificationCandidate,
  ClarificationPolicy,
  ConversationMessage,
  ConversationModelGateway,
  ConversationRoutineActivator,
  PreparedRoutineCandidates,
  RankableRoutineCandidates,
  RankedRoutineMatch,
  Routine,
  RoutineActivationPrefilter,
  RoutineActivationResult,
  RoutineRankingAsk,
  RoutineRegistration,
  TurnContext,
} from "@radioso/conversation-contract";
import { decideClarification } from "@radioso/conversation-engine";

import {
  DEFAULT_ROUTINE_RANKED_ACTIVATION_PROMPT,
  DEFAULT_ROUTINE_RANKING_ASKS_PROMPT,
} from "./generated/defaultPrompts.js";
import { slotLine } from "./routineNextStepSelector.js";
import { renderPromptTemplate } from "./promptTemplate.js";

/**
 * Reentry policy now lives on the compiled routine (`Routine.activation`), which is
 * the single source of truth both this registry and the reentry gate read. Re-exported
 * here so existing importers of this module keep resolving it.
 */

// Ranked-activation contracts now live in @radioso/conversation-contract so a host planner
// can conform to them without depending on this default registry; re-exported here because
// this module is their primary implementation.
export type {
  PreparedRoutineCandidates,
  RankableRoutineCandidates,
  RankedRoutineMatch,
  RoutineActivationPrefilter,
  RoutineActivationPrefilterScore,
  RoutineActivationResult,
  RoutineActivationTrigger,
  RoutineCandidateSummary,
  RoutineRegistration,
} from "@radioso/conversation-contract";

/**
 * What one ranked decision's rankings asked, by count and routine id only: how many rankings
 * there were, how many only asked about their routine's subject (`information`), how many came
 * back without a verdict (a ranker given no response schema can leave it out), and which routines
 * cleared the floor yet were held back by an `information` verdict.
 */
export interface RoutineRankingReport {
  rankingCount: number;
  informationRankingCount: number;
  unjudgedRankingCount: number;
  heldBackRoutineIds: string[];
}

/**
 * Told about every ranked decision, from the registry's own ranking call or a planner's
 * precomputed rankings alike. Purely observational: the registry swallows anything it throws.
 */
export type RoutineRankingObserver = (report: RoutineRankingReport) => void;

interface RoutineRegistryOptions {
  policy: ClarificationPolicy;
  /**
   * The ranking call's system prompt. It may place the shared verdict rule with
   * `{{routine_ranking_asks}}`; the registry fills it, as it fills `{{routines}}`.
   */
  promptTemplate?: string;
  activationPrefilter?: RoutineActivationPrefilter;
  onRankings?: RoutineRankingObserver;
}

/** The activate arm of {@link RoutineActivationResult}. */
type RoutineActivateOutcome = Extract<RoutineActivationResult, { kind: "activate" }>;

const turnMessages = (turn: TurnContext): ConversationMessage[] => [
  ...turn.history,
  { role: "user", content: turn.inputEvent.content },
];

/**
 * The slots activation may fill from the opening message: the declared ones, minus any a
 * consent covers, which take no value before the visitor grants it (#1544).
 */
const activationSlots = (routine: Routine): NonNullable<Routine["slots"]> => {
  const consented = new Set((routine.consents ?? []).flatMap((consent) => consent.slotKeys));
  return (routine.slots ?? []).filter((slot) => !consented.has(slot.key));
};

/** The slots as the selector words them, one line each, under the routine's block. */
const activationSlotLines = (routine: Routine): string[] => activationSlots(routine).map(slotLine);

const slotLinesBlock = (lines: readonly string[]): string =>
  lines.length > 0 ? `\nVariable keys:\n${lines.join("\n")}` : "";

/**
 * A ranking's activation variables a routine can hold: when it declares slots, only the ones
 * activation may fill. The model returns free-form field names; the rest are dropped here so they
 * never enter the run's state, and counted so a model that invents keys stays visible
 * (`undeclaredKeyCount`, as on the selector). A routine with no slot schema takes every key.
 */
const declaredActivationVariables = (
  routine: Routine,
  variables: Record<string, unknown> | undefined,
): { variables: Record<string, unknown> | undefined; undeclaredKeyCount: number } => {
  if (!variables || (routine.slots ?? []).length === 0) {
    return { variables, undeclaredKeyCount: 0 };
  }
  const offered = new Set(activationSlots(routine).map((slot) => slot.key));
  const declared = Object.fromEntries(Object.entries(variables).filter(([key]) => offered.has(key)));
  const kept = Object.keys(declared).length;
  return {
    variables: kept > 0 ? declared : undefined,
    undeclaredKeyCount: Object.keys(variables).length - kept,
  };
};

const undeclaredKeyCountField = (count: number | undefined): { undeclaredKeyCount?: number } =>
  count ? { undeclaredKeyCount: count } : {};

const routinesBlock = (registrations: readonly RoutineRegistration[]): string =>
  registrations
    .map((registration, index) =>
      `${index + 1}. id: ${registration.routine.id}\n` +
      `Priority: ${registration.trigger.priority}\n` +
      `Trigger: ${registration.trigger.description}` +
      slotLinesBlock(activationSlotLines(registration.routine))
    )
    .join("\n\n");

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const routineLabel = (routine: Routine): string => {
  const name = isRecord(routine.metadata) && typeof routine.metadata.name === "string"
    ? routine.metadata.name.trim()
    : "";
  return name || routine.id;
};

const DEFAULT_PREFILTER_TOP_K = 8;
const DEFAULT_PREFILTER_MIN_SCORE = 0.2;

const filterRegistrationsByPrefilter = async (
  registrations: readonly RoutineRegistration[],
  turn: TurnContext,
  prefilter: RoutineActivationPrefilter | undefined,
): Promise<readonly RoutineRegistration[]> => {
  if (!prefilter) {
    return registrations;
  }
  const byId = new Map(registrations.map((registration) => [registration.routine.id, registration]));
  try {
    const ranked = await prefilter.rank({
      query: turn.inputEvent.content,
      triggers: registrations.map((registration) => ({
        routineId: registration.routine.id,
        description: registration.trigger.description,
      })),
      turn,
    });
    const minScore = prefilter.minScore ?? DEFAULT_PREFILTER_MIN_SCORE;
    const topK = Math.max(1, prefilter.topK ?? DEFAULT_PREFILTER_TOP_K);
    const seen = new Set<string>();
    return ranked
      .filter((item) => Number.isFinite(item.score) && item.score >= minScore && byId.has(item.routineId))
      .sort((left, right) => right.score - left.score || left.routineId.localeCompare(right.routineId))
      .filter((item) => {
        if (seen.has(item.routineId)) {
          return false;
        }
        seen.add(item.routineId);
        return true;
      })
      .slice(0, topK)
      .map((item) => byId.get(item.routineId)!);
  } catch {
    return registrations;
  }
};

export const conversationRoutineActivatorFromCandidate = (
  candidate: ClarificationCandidate,
): ConversationRoutineActivator | null => {
  const payload = isRecord(candidate.payload) ? candidate.payload : null;
  if (!payload || typeof payload.routineId !== "string") {
    return null;
  }
  const routineId = payload.routineId;
  const variables = isRecord(payload.variables) ? payload.variables : undefined;
  return {
    async activate() {
      return { kind: "activate", routineId, variables };
    },
  };
};

// A verdict the ranker words some other way reads as absent: the ranking then stands on its
// confidence, as one without a verdict does.
const isRoutineRankingAsk = (value: unknown): value is RoutineRankingAsk =>
  value === "routine" || value === "information";

/**
 * Splits the rankings into the ones that may start their routine and the ones held back. A message
 * that asks for a fact about a routine's subject the routine would not give (what a course costs,
 * asked of a routine that books places) gets it from the answer, so its `information` ranking never
 * starts the routine however closely the subject matches the trigger. Dropping that ranking must not
 * promote a weaker one into a clear pick either: a routine the message asks for starts only when it
 * clears the policy margin over the strongest held-back ranking above the floor.
 */
const partitionRankings = (
  rankings: readonly RankedRoutineMatch[],
  policy: ClarificationPolicy,
): { startable: RankedRoutineMatch[]; heldBack: RankedRoutineMatch[] } => {
  const heldBack = rankings.filter((ranking) => ranking.asks === "information" && ranking.confidence >= policy.floor);
  const strongestHeldBack = Math.max(...heldBack.map((ranking) => ranking.confidence));
  const startable = rankings.filter((ranking) =>
    ranking.asks !== "information" &&
    (heldBack.length === 0 || ranking.confidence - strongestHeldBack >= policy.margin)
  );
  return { startable, heldBack };
};

const rankingReport = (
  rankings: readonly RankedRoutineMatch[],
  heldBack: readonly RankedRoutineMatch[],
): RoutineRankingReport => ({
  rankingCount: rankings.length,
  informationRankingCount: rankings.filter((ranking) => ranking.asks === "information").length,
  unjudgedRankingCount: rankings.filter((ranking) => ranking.asks === undefined).length,
  heldBackRoutineIds: heldBack.map((ranking) => ranking.routineId),
});

const parseRankedMatches = (raw: string, knownIds: Set<string>): RankedRoutineMatch[] | null => {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || !Array.isArray(parsed.matches)) {
      return null;
    }
    const matches: RankedRoutineMatch[] = [];
    for (const item of parsed.matches) {
      if (!isRecord(item) || typeof item.routineId !== "string" || !knownIds.has(item.routineId)) {
        return null;
      }
      if (typeof item.confidence !== "number" || !Number.isFinite(item.confidence) || item.confidence < 0 || item.confidence > 1) {
        return null;
      }
      matches.push({
        routineId: item.routineId,
        ...(isRoutineRankingAsk(item.asks) ? { asks: item.asks } : {}),
        confidence: item.confidence,
        ...(isRecord(item.variables)
          ? { variables: item.variables }
          : isRecord(item.activationVariables)
            ? { variables: item.activationVariables }
            : {}),
      });
    }
    return matches;
  } catch {
    return null;
  }
};

/**
 * Holds the application's registered routines. It hands the runner the full routine
 * set and exposes a {@link ConversationRoutineActivator} that starts the first routine
 * whose registration claims the turn. The engine never names a routine — routines are
 * data registered at composition, like skills.
 */
/**
 * The registrations a turn may start, before claims and ranking: each registration's own
 * eligibility gate must admit the turn, and a routine that already completed this
 * conversation (`suppressedRoutineIds`) stays out unless its authored reentry is `always`.
 * `semantic` re-opens the completed *instance* through the reentry gate, which runs before
 * activation, so it never re-enters here; a routine with no authored activation defaults to
 * `once_per_conversation`. {@link RoutineRegistry.prepareCandidates} ranks only these, and a
 * host describing what a conversation could start reads the same list.
 */
export const startableRoutineRegistrations = (
  registrations: readonly RoutineRegistration[],
  turn: TurnContext,
  suppressedRoutineIds: readonly string[] = [],
): RoutineRegistration[] => {
  const suppressed = new Set(suppressedRoutineIds);
  return registrations.filter((registration) =>
    (!suppressed.has(registration.routine.id) || registration.routine.activation?.reentryMode === "always") &&
    (registration.trigger.eligible?.({ turn }) ?? true)
  );
};

export class RoutineRegistry {
  private readonly policy: ClarificationPolicy;
  private readonly promptTemplate: string;
  private readonly activationPrefilter?: RoutineActivationPrefilter;
  private readonly onRankings?: RoutineRankingObserver;

  constructor(
    private readonly registrations: readonly RoutineRegistration[],
    options: RoutineRegistryOptions = { policy: { floor: 0.4, margin: 0.15, maxOptions: 4 } },
  ) {
    this.policy = options.policy;
    this.promptTemplate = options.promptTemplate ?? DEFAULT_ROUTINE_RANKED_ACTIVATION_PROMPT;
    this.activationPrefilter = options.activationPrefilter;
    this.onRankings = options.onRankings;
  }

  private reportRankings(report: RoutineRankingReport): void {
    try {
      this.onRankings?.(report);
    } catch {
      // Observation only: a failing observer never changes the turn's decision.
    }
  }

  get routines(): Routine[] {
    return this.registrations.map((registration) => registration.routine);
  }

  get isEmpty(): boolean {
    return this.registrations.length === 0;
  }

  /**
   * The eligibility pipeline that runs before the ranked-activation call:
   * completed-state suppression (honoring `always` reentry), per-registration
   * eligibility gates, explicit claims (which short-circuit without ranking), and
   * the embedding prefilter with its min-score/top-K bounds. Returns the bounded
   * registrations plus planner-consumable summaries; exposes no activation policy.
   */
  async prepareCandidates(
    turn: TurnContext,
    options: { suppressedRoutineIds?: readonly string[] } = {},
  ): Promise<PreparedRoutineCandidates> {
    const eligibleRegistrations = startableRoutineRegistrations(this.registrations, turn, options.suppressedRoutineIds);
    if (eligibleRegistrations.length === 0) {
      return { kind: "none" };
    }
    for (const registration of eligibleRegistrations) {
      const claim = registration.trigger.explicitClaim?.({ turn });
      if (claim) {
        return {
          kind: "claim",
          activation: {
            kind: "activate",
            routineId: registration.routine.id,
            variables: claim.variables,
          },
        };
      }
    }
    const rankedRegistrations = await filterRegistrationsByPrefilter(
      eligibleRegistrations,
      turn,
      this.activationPrefilter,
    );
    if (rankedRegistrations.length === 0) {
      return { kind: "none" };
    }
    return {
      kind: "rank",
      registrations: rankedRegistrations,
      candidates: rankedRegistrations.map((registration) => ({
        routineId: registration.routine.id,
        title: routineLabel(registration.routine),
        triggerSummary: registration.trigger.description,
        priority: registration.trigger.priority,
        slotLines: activationSlotLines(registration.routine),
      })),
    };
  }

  /**
   * The post-rank policy: hold back the rankings that only ask about their routine's
   * subject, map the rest to clarification candidates, apply the registry's
   * clarification policy (floor / margin / priority tie-breaks), and produce the
   * activate/clarify/decline outcome with its `consideredCandidates` payload. Runs
   * identically on the legacy ranked-activation call's output or a planner's
   * precomputed scores.
   */
  async applyRankedDecision(
    prepared: RankableRoutineCandidates,
    rankings: readonly RankedRoutineMatch[],
    options: {
      turn: TurnContext;
      loopGuardCandidateIds?: string[];
      suppressClarificationAsk?: boolean;
    },
  ): Promise<RoutineActivationResult | null> {
    const byId = new Map(prepared.registrations.map((registration) => [registration.routine.id, registration]));
    const { startable, heldBack } = partitionRankings(rankings, this.policy);
    this.reportRankings(rankingReport(rankings, heldBack));
    const undeclaredKeyCounts = new Map<string, number>();
    const toCandidate = (match: RankedRoutineMatch): ClarificationCandidate => {
      const registration = byId.get(match.routineId)!;
      const { variables, undeclaredKeyCount } = declaredActivationVariables(registration.routine, match.variables);
      undeclaredKeyCounts.set(registration.routine.id, undeclaredKeyCount);
      return {
        id: registration.routine.id,
        label: routineLabel(registration.routine),
        description: registration.trigger.description,
        confidence: match.confidence,
        payload: {
          routineId: registration.routine.id,
          ...(variables ? { variables } : {}),
        },
      };
    };
    const candidates = startable.map(toCandidate);
    const priorities = Object.fromEntries(
      prepared.registrations.map((registration) => [registration.routine.id, registration.trigger.priority]),
    );
    const decision = decideClarification(candidates, this.policy, {
      priorities,
      loopGuardCandidateIds: options.loopGuardCandidateIds,
      suppressAsk: options.suppressClarificationAsk,
    });
    if (decision.kind === "none") {
      if (heldBack.length === 0) {
        return null;
      }
      return {
        kind: "decline",
        decisionMetadata: {
          consideredCandidates: rankings.filter((ranking) => ranking.confidence >= this.policy.floor).map(toCandidate),
          decision,
          reason: "information_ask",
        },
      };
    }
    if (decision.kind === "ask") {
      return { kind: "clarify", candidates: decision.candidates };
    }
    if (decision.kind === "soft_pick") {
      // Slice 4 implements offer behavior; band is empty in slice 3 so this
      // is unreachable at runtime.
      const activation = await this.pickActivation(decision.candidate, options.turn);
      return {
        ...activation,
        decisionMetadata: {
          consideredCandidates: candidates,
          decision,
          ...undeclaredKeyCountField(undeclaredKeyCounts.get(activation.routineId)),
        },
      };
    }
    const activation = await this.pickActivation(decision.candidate, options.turn);
    return {
      ...activation,
      decisionMetadata: {
        consideredCandidates: candidates,
        decision,
        reason: decision.reason,
        ...undeclaredKeyCountField(undeclaredKeyCounts.get(activation.routineId)),
      },
    };
  }

  /**
   * Resolve a chosen clarification candidate into its activation. The candidate
   * activator only ever yields an activate outcome (never clarify), so the result
   * carries the `routineId`/`variables` the decision metadata is spread onto.
   */
  private async pickActivation(
    candidate: ClarificationCandidate,
    turn: TurnContext,
  ): Promise<RoutineActivateOutcome> {
    const picked = await conversationRoutineActivatorFromCandidate(candidate)?.activate({ turn });
    if (picked && picked.kind === "activate") {
      return picked;
    }
    return { kind: "activate", routineId: candidate.id, variables: undefined };
  }

  activator(modelGateway: ConversationModelGateway): ConversationRoutineActivator {
    return {
      activate: async ({ turn, loopGuardCandidateIds, suppressedRoutineIds, suppressClarificationAsk }: {
        turn: TurnContext;
        loopGuardCandidateIds?: string[];
        suppressedRoutineIds?: string[];
        suppressClarificationAsk?: boolean;
      }) => {
        const prepared = await this.prepareCandidates(turn, { suppressedRoutineIds });
        if (prepared.kind === "claim") {
          return prepared.activation;
        }
        if (prepared.kind === "none") {
          return null;
        }
        const knownIds = new Set(prepared.registrations.map((registration) => registration.routine.id));
        const { text } = await modelGateway.complete({
          messages: turnMessages(turn),
          systemPrompt: renderPromptTemplate("chat/routine-ranked-activation.md", this.promptTemplate, {
            routines: routinesBlock(prepared.registrations),
            latestMessage: turn.inputEvent.content,
            routine_ranking_asks: DEFAULT_ROUTINE_RANKING_ASKS_PROMPT,
          }),
          metadata: {
            routineActivation: true,
            agentId: turn.agent.id,
          },
        });
        const rankings = parseRankedMatches(text, knownIds);
        if (!rankings) {
          return null;
        }
        return this.applyRankedDecision(prepared, rankings, {
          turn,
          loopGuardCandidateIds,
          suppressClarificationAsk,
        });
      },
    };
  }
}
