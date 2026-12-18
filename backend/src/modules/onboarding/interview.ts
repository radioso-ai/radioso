import { createHash } from "node:crypto";

import { AppError, badRequest, conflict, notFound } from "../../shared/domain/errors.js";
import type { TelemetryService } from "../../shared/observability/telemetry/telemetryService.js";
import { readBriefFacts, slotOf, type BriefFacts } from "./briefFacts.js";
import type { AddSourceInput, BriefAnswerInput as BriefAnswer, OnboardingService } from "./briefService.js";
import { waitingItems, type OnboardingWaitingItem } from "./briefView.js";
import { FILES_PER_SOURCE, PASTED_TEXT_MAX_CHARS, type BriefRecord, type BriefSourceKind, type BriefStore } from "./contracts/briefs.js";
import type { DraftAnswerReader, SourceProgress, WebsiteSources } from "./contracts/reading.js";
import type { SetupOutcomeId, SetupOutcomeState, SetupOutcomesReader } from "./contracts/setupOutcomes.js";
import { answerableSlotKeys, answerTextMaxLength, type SlotOrigin, type SlotStatus } from "./contracts/slots.js";
import type { FirstAnswerGate, SourceReadingState } from "./domain/firstAnswerGate.js";
import {
  cardAnswerKind,
  cardAnswerSchemas,
  cardRefSchemas,
  planInterview,
  type InterviewCard,
  type InterviewCardAnswer,
  type InterviewCardRef,
  type InterviewCardType,
  type InterviewPlan,
  type QuestionSlot,
  type ShowableCard,
} from "./domain/interviewCards.js";
import { questionDigest } from "./jobs.js";

/** A Ray turn's thread: the conversation, and the operator taking the turn. */
export interface OnboardingThreadScope {
  readonly workspaceId: string;
  readonly operatorUserId: string;
  readonly conversationId: string;
}

/** The slots Ray records an answer to; `correction` is the operator's words on the first answer. */
export const rayAnswerSlots = [...answerableSlotKeys, "voice_adjustment", "correction"] as const;
export type RayAnswerSlot = (typeof rayAnswerSlots)[number];
export type RayAnswer = { readonly slot: RayAnswerSlot; readonly text: string } | { readonly slot: RayAnswerSlot; readonly skip: true };

/** The brief as Ray reads it on every onboarding turn: ids, states, counts and short summaries. */
export interface OnboardingRayContext {
  readonly briefId: string;
  readonly operatorLanguage: string | null;
  readonly agentLanguage: string | null;
  readonly signed: boolean;
  readonly outcomes: ReadonlyArray<{ readonly id: SetupOutcomeId; readonly state: SetupOutcomeState }>;
  readonly sources: {
    readonly given: number;
    readonly read: number;
    readonly items: ReadonlyArray<{ readonly kind: BriefSourceKind; readonly state: SourceReadingState; readonly title: string | null; readonly pagesReady: number | null; readonly pagesKnown: number | null }>;
  };
  readonly slots: ReadonlyArray<{ readonly key: string; readonly status: SlotStatus; readonly origin: SlotOrigin; readonly value: string }>;
  readonly firstAnswer: FirstAnswerGate;
  readonly openCard: InterviewCard | null;
  readonly allowedCards: readonly ShowableCard[];
  readonly waiting: readonly OnboardingWaitingItem[];
}

/** The longest summary of one slot's value Ray reads. */
const SLOT_SUMMARY_CHARS = 300;
/** Slots Ray reads elsewhere in the block: the ranking is the crawl's, the first answer is `firstAnswer`. */
const SLOTS_OUTSIDE_SUMMARY = new Set(["ranked_pages", "first_answer"]);

const notOnboardingThread = (): AppError => new AppError(409, "not_onboarding_thread", "This conversation is not an open onboarding thread of yours.");
const cardNotAllowed = (): AppError => new AppError(409, "card_not_allowed", "The interview does not ask that card now.");
const slotNotOpen = (message: string): AppError => new AppError(409, "slot_not_open", message);

const digestOf = (answer: unknown): string => createHash("sha256").update(JSON.stringify(answer)).digest("hex").slice(0, 32);

const summarize = (value: unknown): string => {
  const text = JSON.stringify(value) ?? "";
  return text.length > SLOT_SUMMARY_CHARS ? `${text.slice(0, SLOT_SUMMARY_CHARS - 1)}…` : text;
};

export interface OnboardingInterviewDependencies {
  readonly briefs: BriefStore;
  readonly progress: SourceProgress;
  readonly outcomes: SetupOutcomesReader;
  /** The brief's own service: a card answer records the same way the onboarding routes do. */
  readonly service: Pick<OnboardingService, "addSource" | "recordAnswer">;
  readonly answers: DraftAnswerReader;
  readonly websites: Pick<WebsiteSources, "crawlingEnabled">;
  readonly telemetry?: Pick<TelemetryService, "emit"> | null;
}

/**
 * The brief as Ray's onboarding thread works it: whether a turn runs in onboarding mode, what Ray
 * reads, what its tools record, and the cards the thread carries. Ray reaches it through ports
 * composition implements; the brief's rules stay here.
 */
export class OnboardingInterview {
  constructor(private readonly deps: OnboardingInterviewDependencies) {}

  /** Onboarding while an open brief is bound to this thread and this operator, with every onboarding thread the workspace has. */
  async modeFor(scope: OnboardingThreadScope): Promise<{ briefId: string; threadIds: string[] } | null> {
    const brief = await this.threadBrief(scope);
    if (!brief) return null;
    return { briefId: brief.id, threadIds: await this.deps.briefs.listConversationIds(scope.workspaceId) };
  }

  async context(input: { workspaceId: string; briefId: string }): Promise<OnboardingRayContext | null> {
    const brief = await this.deps.briefs.find(input);
    if (!brief) return null;
    const facts = await readBriefFacts(this.deps, brief);
    const snapshot = await this.deps.outcomes.read({ workspaceId: brief.workspaceId, dismissed: false });
    const plan = this.plan(facts);
    return {
      briefId: brief.id,
      operatorLanguage: brief.operatorLanguage,
      agentLanguage: brief.agentLanguage,
      signed: brief.signedAt !== null,
      outcomes: snapshot.briefId === brief.id ? snapshot.outcomes.map(({ id, state }) => ({ id, state })) : [],
      sources: {
        given: facts.sources.length,
        read: facts.sources.filter((source) => source.state === "read" || source.state === "noted").length,
        items: facts.sources.map((source) => ({
          kind: source.record.kind,
          state: source.state,
          title: source.document?.title ?? source.website?.url ?? null,
          pagesReady: source.website?.crawl?.pagesReady ?? null,
          pagesKnown: source.website?.crawl?.pagesKnown ?? null,
        })),
      },
      slots: facts.slots.filter((slot) => !SLOTS_OUTSIDE_SUMMARY.has(slot.key)).map((slot) => ({ key: slot.key, status: slot.status, origin: slot.origin, value: summarize(slot.value) })),
      firstAnswer: facts.gate,
      openCard: plan.openCard,
      allowedCards: plan.allowedCards,
      waiting: waitingItems(facts),
    };
  }

  /** A site, pasted text or "I'll tell you myself", given in the thread. */
  async addSource(scope: OnboardingThreadScope, source: Exclude<AddSourceInput, { kind: "file" }>): Promise<{ sourceId: string; kind: BriefSourceKind; state: SourceReadingState }> {
    const brief = await this.requireThreadBrief(scope);
    const { sourceIds, brief: view } = await this.deps.service.addSource({ workspaceId: brief.workspaceId, briefId: brief.id, source });
    const added = view.sources.find((item) => item.id === sourceIds[0]);
    if (!added) throw new Error("The brief does not list the source it just added");
    return { sourceId: added.id, kind: added.kind, state: added.state };
  }

  /** An answer the operator typed, recorded before Ray replies, with the cards that may follow it. */
  async recordAnswer(scope: OnboardingThreadScope, answer: RayAnswer): Promise<{ slot: RayAnswerSlot; status: SlotStatus; origin: SlotOrigin; nextCards: readonly ShowableCard[] }> {
    const brief = await this.requireThreadBrief(scope);
    const { slot } = answer;
    // The brief's slot set holds no voice until the voice card's options exist, so no adjustment is open.
    if (slot === "voice_adjustment") throw slotNotOpen("The brief holds no chosen voice to adjust.");
    if (slot === "correction") {
      if ("skip" in answer) throw badRequest("A correction is words about the first answer; there is nothing to skip.");
      await this.recordVerdict(brief, { verdict: "not_quite", correction: answer.text });
    } else {
      const recorded: BriefAnswer = "skip" in answer ? { slot, skip: true } : { slot, text: answer.text };
      await this.deps.service.recordAnswer({ workspaceId: brief.workspaceId, briefId: brief.id, answer: recorded });
    }
    const facts = await readBriefFacts(this.deps, brief);
    const recorded = facts.slots.find((row) => row.key === (slot === "correction" ? "first_answer_verdict" : slot));
    if (!recorded) throw new Error("The brief does not hold the answer it just recorded");
    return { slot: answer.slot, status: recorded.status, origin: recorded.origin, nextCards: this.plan(facts).allowedCards };
  }

  /** The card row `show_onboarding_card` creates, once the plan allows it; any other card is refused. */
  async cardFor(scope: OnboardingThreadScope, request: { readonly card: string; readonly slot?: string }): Promise<{ cardType: InterviewCardType; cardRef: Record<string, string> }> {
    const brief = await this.requireThreadBrief(scope);
    const allowed = this.plan(await readBriefFacts(this.deps, brief)).allowedCards.find((card) => card.card === request.card && card.slot === request.slot);
    if (!allowed) throw cardNotAllowed();
    return { cardType: allowed.card, cardRef: { briefId: brief.id, slot: allowed.slot } };
  }

  /** What a card shows, from the brief as it stands; null when its brief or its question is gone. */
  async presentCard(input: { workspaceId: string; cardType: InterviewCardType; cardRef: unknown }): Promise<Readonly<Record<string, unknown>> | null> {
    const card = readCardRef(input.cardType, input.cardRef);
    const brief = card ? await this.deps.briefs.find({ workspaceId: input.workspaceId, briefId: card.ref.briefId }) : null;
    if (!card || !brief) return null;
    const facts = await readBriefFacts(this.deps, brief);
    if (card.cardType === "question") return this.presentQuestion(facts, card.ref.slot);
    if (card.cardType === "first_answer") return this.presentFirstAnswer(brief, facts, card.ref.questionDigest);
    return {
      given: facts.sources.map((source) => ({ kind: source.record.kind, state: source.state })),
      accepts: { website: this.deps.websites.crawlingEnabled, pastedTextMaxChars: PASTED_TEXT_MAX_CHARS, filesPerSource: FILES_PER_SOURCE },
    };
  }

  /**
   * Records a card's answer once per card: the first answer is claimed on the brief before it is
   * applied, a repeat of it is `recorded` again, and another answer is `already_answered`. An
   * answer that cannot be applied gives the card back.
   */
  async answerCard(input: { workspaceId: string; cardId: string; cardType: InterviewCardType; cardRef: unknown; answer: unknown }): Promise<"recorded" | "already_answered"> {
    const card = readCardRef(input.cardType, input.cardRef);
    const brief = card ? await this.deps.briefs.find({ workspaceId: input.workspaceId, briefId: card.ref.briefId }) : null;
    if (!card || !brief) throw notFound("Onboarding brief not found");
    const answerDigest = digestOf(input.answer);
    const claim = await this.deps.briefs.claimCardAnswer({ briefId: brief.id, cardId: input.cardId, answerDigest });
    if (claim === "different") return "already_answered";
    if (claim === "same") return "recorded";
    try {
      await this.applyCardAnswer(brief, card, input.answer);
    } catch (error) {
      await this.deps.briefs.releaseCardAnswer({ briefId: brief.id, cardId: input.cardId, answerDigest });
      throw error;
    }
    void this.deps.telemetry?.emit({
      eventType: "onboarding.card_answered",
      correlation: { workspaceId: brief.workspaceId },
      metadata: { briefId: brief.id, agentId: brief.agentId, cardType: input.cardType, answerKind: cardAnswerKind(input.answer) },
    }).catch(() => undefined);
    return "recorded";
  }

  private async applyCardAnswer(brief: BriefRecord, card: CardRef, answer: unknown): Promise<void> {
    const target = { workspaceId: brief.workspaceId, briefId: brief.id };
    if (card.cardType === "sources") {
      await this.deps.service.addSource({ ...target, source: sourceFromAnswer(cardAnswerSchemas.sources.parse(answer)) });
    } else if (card.cardType === "question") {
      const { slot } = card.ref;
      const chosen = cardAnswerSchemas.question.parse(answer);
      if ("skip" in chosen) {
        await this.deps.service.recordAnswer({ ...target, answer: { slot, skip: true } });
      } else {
        const chip = this.chipsFor(await this.deps.briefs.listSlots(brief.id), slot)[chosen.chip];
        if (chip === undefined) throw badRequest("The card offers no guess at that place.");
        await this.deps.service.recordAnswer({ ...target, answer: { slot, text: chip } });
      }
    } else {
      const verdict = cardAnswerSchemas.first_answer.parse(answer);
      await this.recordVerdict(brief, { verdict: verdict.verdict, correction: verdict.correction ?? null });
    }
  }

  /** The verdict on the first answer; a correction is also kept as a note, the material the operator gives in words. */
  private async recordVerdict(brief: BriefRecord, verdict: { verdict: "right" | "not_quite"; correction: string | null }): Promise<void> {
    if (brief.signedAt !== null) throw conflict("The job description is signed, so its answers no longer change here");
    const noteMax = answerTextMaxLength("notes");
    if (verdict.correction !== null && verdict.correction.length > noteMax) throw badRequest(`A correction is kept as a note, which takes up to ${noteMax} characters.`);
    const facts = await readBriefFacts(this.deps, brief);
    if (!facts.firstAnswer) throw slotNotOpen("The brief holds no first answer to correct yet.");
    await this.deps.briefs.writeSlot({ briefId: brief.id, key: "first_answer_verdict", value: verdict, origin: "operator", status: "settled", sourceRef: null });
    if (verdict.correction) await this.deps.service.recordAnswer({ workspaceId: brief.workspaceId, briefId: brief.id, answer: { slot: "notes", text: verdict.correction } });
  }

  private presentQuestion(facts: BriefFacts, slot: QuestionSlot): Readonly<Record<string, unknown>> {
    const record = slotOf(facts.slots, slot)?.record ?? null;
    return {
      slot,
      status: record?.status ?? "pending",
      chips: this.chipsFor(facts.slots, slot).map((text, index) => ({ index, text })),
    };
  }

  private async presentFirstAnswer(brief: BriefRecord, facts: BriefFacts, digest: string): Promise<Readonly<Record<string, unknown>> | null> {
    const answer = facts.firstAnswer;
    if (!answer || questionDigest(answer.question) !== digest) return null;
    const text = await this.deps.answers.read({ workspaceId: brief.workspaceId, agentId: brief.agentId, testSessionId: answer.testSessionId, turnId: answer.turnId });
    const verdict = slotOf(facts.slots, "first_answer_verdict")?.value ?? null;
    return {
      question: answer.question,
      answer: text?.text ?? null,
      testSessionId: answer.testSessionId,
      cited: answer.cited,
      readSoFar: answer.readSoFar,
      stillReading: facts.sources.some((source) => source.state === "reading" || source.state === "waiting_to_start"),
      verdict,
    };
  }

  /** The guesses the first read left for a question: likely questions for the first one, hand-off situations for the procedure. */
  private chipsFor(slots: BriefFacts["slots"], slot: QuestionSlot): string[] {
    if (slot === "first_question") return (slotOf(slots, "likely_questions")?.value?.items ?? []).map((item) => item.text);
    return (slotOf(slots, "needs_person")?.value?.items ?? []).map((item) => item.situation);
  }

  private plan(facts: BriefFacts): InterviewPlan {
    return planInterview({
      signed: facts.brief.signedAt !== null,
      sourceCount: facts.sources.length,
      slotStatus: (key) => facts.slots.find((slot) => slot.key === key)?.status ?? null,
      firstAnswerReady: facts.firstAnswer !== null,
    });
  }

  private async threadBrief(scope: OnboardingThreadScope): Promise<BriefRecord | null> {
    const brief = await this.deps.briefs.findByConversation({ workspaceId: scope.workspaceId, conversationId: scope.conversationId });
    return brief && brief.setupCompletedAt === null && brief.operatorUserId === scope.operatorUserId ? brief : null;
  }

  private async requireThreadBrief(scope: OnboardingThreadScope): Promise<BriefRecord> {
    const brief = await this.threadBrief(scope);
    if (!brief) throw notOnboardingThread();
    return brief;
  }
}

type CardRef =
  | { readonly cardType: "sources"; readonly ref: InterviewCardRef<"sources"> }
  | { readonly cardType: "question"; readonly ref: InterviewCardRef<"question"> }
  | { readonly cardType: "first_answer"; readonly ref: InterviewCardRef<"first_answer"> };

/** A card row's reference, read through its type's schema; null for one that no longer fits it. */
const readCardRef = (cardType: InterviewCardType, cardRef: unknown): CardRef | null => {
  if (cardType === "sources") {
    const parsed = cardRefSchemas.sources.safeParse(cardRef);
    return parsed.success ? { cardType, ref: parsed.data } : null;
  }
  if (cardType === "question") {
    const parsed = cardRefSchemas.question.safeParse(cardRef);
    return parsed.success ? { cardType, ref: parsed.data } : null;
  }
  const parsed = cardRefSchemas.first_answer.safeParse(cardRef);
  return parsed.success ? { cardType, ref: parsed.data } : null;
};

const sourceFromAnswer = (answer: InterviewCardAnswer<"sources">): AddSourceInput => {
  if ("url" in answer) return { kind: "website", url: answer.url };
  if ("documentIds" in answer) return { kind: "file", documentIds: answer.documentIds };
  if ("text" in answer) return { kind: "text", text: answer.text, ...(answer.title ? { title: answer.title } : {}) };
  return { kind: "tell_myself" };
};
