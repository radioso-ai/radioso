import { createHash } from "node:crypto";

import { AppError, badRequest, conflict, notFound } from "../../shared/domain/errors.js";
import type { TelemetryService } from "../../shared/observability/telemetry/telemetryService.js";
import { readBriefFacts, slotOf, type BriefFacts } from "./briefFacts.js";
import type { AddSourceInput, BriefAnswerInput as BriefAnswer, OnboardingService } from "./briefService.js";
import { waitingItems, type OnboardingWaitingItem } from "./briefView.js";
import { FILES_PER_SOURCE, PASTED_TEXT_MAX_CHARS, type BriefRecord, type BriefSourceKind, type BriefStore } from "./contracts/briefs.js";
import type { JobDescriptionDraft, JobDescriptionNext, JobDescriptionPayload, JobDescriptionProposals, JobDescriptionWait, OnboardingBundle } from "./contracts/jobDescription.js";
import type { DraftAnswerProbe, SourceProgress, WebsiteSources } from "./contracts/reading.js";
import type { AgentLiveSurface, SetupOutcomeId, SetupOutcomeState, SetupOutcomesReader } from "./contracts/setupOutcomes.js";
import { answerableSlotKeys, answerTextMaxLength, VOICE_ADJUSTMENT_MAX_LENGTH, type AnswerableSlotKey, type SlotOrigin, type SlotStatus, type SlotValue } from "./contracts/slots.js";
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
import type { LaunchCardType } from "./domain/launchCards.js";
import { markJobDescriptionAwaited } from "./jobDescriptionOffer.js";
import { whyOfTurn } from "./domain/turnWhy.js";
import { questionDigest } from "./jobs.js";

/** A Ray turn's thread: the conversation, and the operator taking the turn. */
interface OnboardingThreadScope {
  readonly workspaceId: string;
  readonly operatorUserId: string;
  readonly conversationId: string;
}

/**
 * The slots Ray records an answer to; `voice_adjustment` is the operator's own words on the voice
 * they chose, and `first_answer` takes their verdict on the first answer.
 */
export const rayAnswerSlots = [...answerableSlotKeys, "voice_adjustment", "first_answer"] as const;
type RayAnswerSlot = (typeof rayAnswerSlots)[number];
type FirstAnswerVerdict = SlotValue<"first_answer_verdict">["verdict"];
type TypedAnswerSlot = AnswerableSlotKey | "voice_adjustment";
type RayAnswer =
  | { readonly slot: TypedAnswerSlot; readonly text: string }
  | { readonly slot: TypedAnswerSlot; readonly skip: true }
  | { readonly slot: "first_answer"; readonly verdict: FirstAnswerVerdict; readonly correction?: string };

/** The brief as Ray reads it on every onboarding turn: ids, states, counts and short summaries. */
interface OnboardingRayContext {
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
  /** `answered` is true for a settled or a skipped slot: a skip is the operator's answer, so its `value` is null and nothing is asked again. */
  readonly slots: ReadonlyArray<{ readonly key: string; readonly status: SlotStatus; readonly origin: SlotOrigin; readonly answered: boolean; readonly value: string | null }>;
  readonly firstAnswer: FirstAnswerGate;
  readonly openCard: InterviewCard | null;
  /** The cards Ray may show that ask something now; the sources card is listed only while the brief holds no material. */
  readonly allowedCards: readonly ShowableCard[];
  /** Material can still be added until signing: Ray offers the sources card when asked, and it is never an open question. */
  readonly moreMaterial: boolean;
  readonly waiting: readonly OnboardingWaitingItem[];
  /** The name the operator gave the assistant; null until they choose one. */
  readonly assistantName: string | null;
  /** Whether the job description can be proposed now, what it still waits for, and what Ray does about it. */
  readonly jobDescription: { readonly state: JobDescriptionDraft["state"]; readonly waitingFor: readonly JobDescriptionWait[]; readonly next: JobDescriptionNext };
}

/** A recorded answer, with the cards the brief shows from now on, the one it asks next, and what Ray does about the job description. */
interface RecordedAnswer {
  readonly slot: RayAnswerSlot;
  readonly status: SlotStatus;
  readonly origin: SlotOrigin;
  readonly nextCards: readonly ShowableCard[];
  readonly openCard: InterviewCard | null;
  readonly jobDescription: { readonly next: JobDescriptionNext };
}

/** The cards that ask something now: the sources card is not one once the brief holds material. */
const cardsThatAsk = (cards: readonly ShowableCard[], sourceCount: number): readonly ShowableCard[] =>
  cards.filter((choice) => !(choice.card === "sources" && sourceCount > 0));

/** The longest summary of one slot's value Ray reads. */
const SLOT_SUMMARY_CHARS = 300;
/**
 * Slots Ray reads elsewhere in the block: the ranking is the crawl's, the first answer is
 * `firstAnswer`, and the voices and names are the cards', so Ray never retells them.
 */
const SLOTS_OUTSIDE_SUMMARY = new Set(["ranked_pages", "first_answer", "voice_options"]);

const notOnboardingThread = (): AppError => new AppError(409, "not_onboarding_thread", "This conversation is not an open onboarding thread of yours.");
/** Names the cards the plan shows now, so Ray picks again from the brief as it stands rather than from the list its turn began with. */
const cardNotAllowed = (allowed: readonly ShowableCard[]): AppError => new AppError(
  409,
  "card_not_allowed",
  `The interview does not ask that card now. ${allowed.length === 0 ? "It shows no card now." : `It shows: ${allowed.map((card) => (card.card === "question" ? `question ${card.slot}` : card.card)).join(", ")}.`}`,
);
const slotNotOpen = (message: string): AppError => new AppError(409, "slot_not_open", message);
const cardStale = (message: string): AppError => new AppError(409, "card_stale", message);
/** An answer no version of the card could carry: a place or a name it never offered. */
const invalidCardAnswer = (message: string): AppError => new AppError(400, "invalid_card_answer", message);
const jobDescriptionSigned = (): AppError => new AppError(409, "job_description_signed", "The operator signed this brief's job description already; there is none to propose.");

const digestOf = (answer: unknown): string => createHash("sha256").update(JSON.stringify(answer)).digest("hex").slice(0, 32);
/** The voices and names a card offers, so options drafted again since make it stale. */
const optionsDigestOf = (options: SlotValue<"voice_options">): string => createHash("sha256").update(JSON.stringify(options)).digest("hex").slice(0, 16);

/** The row a card is shown from: its type and the small reference its owner presents it by. */
interface CardRow {
  readonly cardType: InterviewCardType | LaunchCardType;
  readonly cardRef: Record<string, string>;
}

/** The type and reference of the row that shows an allowed card; null for a voice or name card whose options are gone. */
const cardRowOf = (brief: BriefRecord, facts: BriefFacts, card: ShowableCard): CardRow | null => {
  if (card.card === "question") return { cardType: card.card, cardRef: { briefId: brief.id, slot: card.slot } };
  if (card.card === "voice" || card.card === "name") {
    const options = slotOf(facts.slots, "voice_options")?.value;
    return options ? { cardType: card.card, cardRef: { briefId: brief.id, optionsDigest: optionsDigestOf(options) } } : null;
  }
  return { cardType: card.card, cardRef: { briefId: brief.id } };
};

const summarize = (value: unknown): string => {
  const text = JSON.stringify(value) ?? "";
  return text.length > SLOT_SUMMARY_CHARS ? `${text.slice(0, SLOT_SUMMARY_CHARS - 1)}…` : text;
};

interface OnboardingInterviewDependencies {
  readonly briefs: BriefStore;
  readonly progress: SourceProgress;
  readonly outcomes: SetupOutcomesReader;
  /** The brief's own service: a card answer records the same way the onboarding routes do. */
  readonly service: Pick<OnboardingService, "addSource" | "recordAnswer" | "askForJobDescriptionOffer">;
  readonly answers: Pick<DraftAnswerProbe, "readAnswer">;
  readonly websites: Pick<WebsiteSources, "crawlingEnabled">;
  readonly jobDescription: Pick<OnboardingBundle, "draft">;
  /** Whether the brief's agent is published, which decides whether a signed brief asks to go live. */
  readonly live: AgentLiveSurface;
  readonly proposals: JobDescriptionProposals;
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
    const draft = await this.deps.jobDescription.draft({ workspaceId: brief.workspaceId, briefId: brief.id });
    const name = slotOf(facts.slots, "name");
    const plan = await this.plan(facts);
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
      slots: facts.slots.filter((slot) => !SLOTS_OUTSIDE_SUMMARY.has(slot.key)).map((slot) => ({
        key: slot.key,
        status: slot.status,
        origin: slot.origin,
        answered: slot.status === "settled" || slot.status === "skipped",
        value: slot.status === "skipped" ? null : summarize(slot.value),
      })),
      firstAnswer: facts.gate,
      openCard: plan.openCard,
      allowedCards: cardsThatAsk(plan.allowedCards, facts.sources.length),
      moreMaterial: !brief.signedAt && facts.sources.length > 0 && plan.allowedCards.some((choice) => choice.card === "sources"),
      waiting: waitingItems(facts),
      assistantName: name?.record.status === "settled" ? name.value?.text ?? null : null,
      jobDescription: { state: draft.state, waitingFor: draft.state === "not_ready" ? draft.waitingFor : [], next: await this.jobDescriptionNext(brief, plan.openCard, draft) },
    };
  }

  /** The card the interview asks now; null between cards, once the brief is signed, and for a brief that is gone. */
  async openCard(input: { workspaceId: string; briefId: string }): Promise<InterviewCard | null> {
    const brief = await this.deps.briefs.find(input);
    return brief ? (await this.plan(await readBriefFacts(this.deps, brief))).openCard : null;
  }

  /**
   * A site, pasted text or "I'll tell you myself", given in the thread. One the brief already holds
   * (the same site, the same words) comes back as it is, `alreadyOnBrief`, and adds nothing.
   */
  async addSource(scope: OnboardingThreadScope, source: Exclude<AddSourceInput, { kind: "file" }>): Promise<{ sourceId: string; kind: BriefSourceKind; state: SourceReadingState; alreadyOnBrief: boolean }> {
    const brief = await this.requireThreadBrief(scope);
    const held = new Set((await this.deps.briefs.listSources(brief.id)).map((row) => row.id));
    const { sourceIds, brief: view } = await this.deps.service.addSource({ workspaceId: brief.workspaceId, briefId: brief.id, source });
    const added = view.sources.find((item) => item.id === sourceIds[0]);
    if (!added) throw new Error("The brief does not list the source it just added");
    return { sourceId: added.id, kind: added.kind, state: added.state, alreadyOnBrief: held.has(added.id) };
  }

  /** An answer the operator typed, or their verdict on the first answer, recorded before Ray replies, with the cards that may follow it. */
  async recordAnswer(scope: OnboardingThreadScope, answer: RayAnswer): Promise<RecordedAnswer> {
    const brief = await this.requireThreadBrief(scope);
    const { slot } = answer;
    if ("verdict" in answer) {
      await this.recordVerdict(brief, { verdict: answer.verdict, correction: answer.correction ?? null });
    } else if (answer.slot === "voice_adjustment") {
      await this.recordVoiceAdjustment(brief, "skip" in answer ? null : answer.text);
    } else {
      const recorded: BriefAnswer = "skip" in answer ? { slot: answer.slot, skip: true } : { slot: answer.slot, text: answer.text };
      await this.deps.service.recordAnswer({ workspaceId: brief.workspaceId, briefId: brief.id, answer: recorded });
    }
    await this.deps.service.askForJobDescriptionOffer({ workspaceId: brief.workspaceId, briefId: brief.id });
    const facts = await readBriefFacts(this.deps, brief);
    const recorded = facts.slots.find((row) => row.key === (slot === "first_answer" ? "first_answer_verdict" : slot === "voice_adjustment" ? "voice" : slot));
    if (!recorded) throw new Error("The brief does not hold the answer it just recorded");
    const plan = await this.plan(facts);
    const draft = await this.deps.jobDescription.draft({ workspaceId: brief.workspaceId, briefId: brief.id });
    return {
      slot: answer.slot,
      status: recorded.status,
      origin: recorded.origin,
      nextCards: cardsThatAsk(plan.allowedCards, facts.sources.length),
      openCard: plan.openCard,
      jobDescription: { next: await this.jobDescriptionNext(brief, plan.openCard, draft) },
    };
  }

  /**
   * The card row `show_onboarding_card` creates, once the plan allows the card; any other card is
   * refused. The plan allows one question card at a time, so the question card is the question the
   * plan asks now: Ray names the card, and the brief picks what it asks.
   */
  async cardFor(scope: OnboardingThreadScope, card: string): Promise<CardRow> {
    const brief = await this.requireThreadBrief(scope);
    const facts = await readBriefFacts(this.deps, brief);
    const { allowedCards } = await this.plan(facts);
    const allowed = allowedCards.find((choice) => choice.card === card);
    const row = allowed ? cardRowOf(brief, facts, allowed) : null;
    if (!row) throw cardNotAllowed(allowed ? [] : allowedCards);
    return row;
  }

  /**
   * The card row to show with Ray's reply once a card in this thread is answered: the card the plan
   * asks now, when it is one Ray shows. Null between cards, for a first answer still being written
   * (its card arrives with the event that reports it), and in a thread without an open brief.
   */
  async cardAfterAnswer(scope: OnboardingThreadScope): Promise<CardRow | null> {
    const brief = await this.threadBrief(scope);
    if (!brief) return null;
    const facts = await readBriefFacts(this.deps, brief);
    const { openCard, allowedCards } = await this.plan(facts);
    // The plan allows one question card at a time, the question it asks now, so the card's type names it.
    const allowed = openCard ? allowedCards.find((choice) => choice.card === openCard.card) : undefined;
    return allowed ? cardRowOf(brief, facts, allowed) : null;
  }

  /** The thread brief's job description to propose, or what it still waits for; a wait is offered in the thread once it ends. */
  async jobDescription(scope: OnboardingThreadScope): Promise<
    | { state: "ready"; briefId: string; payload: JobDescriptionPayload; versionToken: string }
    | { state: "not_ready"; waitingFor: readonly JobDescriptionWait[] }
  > {
    const brief = await this.requireThreadBrief(scope);
    const draft = await this.deps.jobDescription.draft({ workspaceId: brief.workspaceId, briefId: brief.id });
    if (draft.state === "signed") throw jobDescriptionSigned();
    // A description Ray waits for is offered in the thread by the job that ends the wait.
    await markJobDescriptionAwaited(this.deps.briefs, brief, draft.state === "not_ready");
    return draft.state === "ready" ? { ...draft, briefId: brief.id } : draft;
  }

  /** What a card shows, from the brief as it stands; null when its brief or its question is gone. */
  async presentCard(input: { workspaceId: string; cardType: InterviewCardType; cardRef: unknown }): Promise<Readonly<Record<string, unknown>> | null> {
    const card = readCardRef(input.cardType, input.cardRef);
    const brief = card ? await this.deps.briefs.find({ workspaceId: input.workspaceId, briefId: card.ref.briefId }) : null;
    if (!card || !brief) return null;
    const facts = await readBriefFacts(this.deps, brief);
    if (card.cardType === "question") return this.presentQuestion(facts, card.ref.slot);
    if (card.cardType === "first_answer") return this.presentFirstAnswer(brief, facts, card.ref.questionDigest);
    if (card.cardType === "voice" || card.cardType === "name") return presentIdentity(facts, card.cardType, card.ref.optionsDigest);
    return {
      given: facts.sources.map((source) => ({ kind: source.record.kind, state: source.state })),
      accepts: { website: this.deps.websites.crawlingEnabled, pastedTextMaxChars: PASTED_TEXT_MAX_CHARS, filesPerSource: FILES_PER_SOURCE },
    };
  }

  /**
   * Records a card's answer once per card. A card the brief no longer asks is refused before
   * anything is kept; otherwise the answer is claimed on the brief, then applied. A repeat of the
   * claimed answer applies it again, since the first try may have stopped between the two; another
   * answer is `already_answered`. An answer that cannot be applied gives the card back.
   */
  async answerCard(input: { workspaceId: string; cardId: string; cardType: InterviewCardType; cardRef: unknown; answer: unknown }): Promise<"recorded" | "already_answered"> {
    const card = readCardRef(input.cardType, input.cardRef);
    const brief = card ? await this.deps.briefs.find({ workspaceId: input.workspaceId, briefId: card.ref.briefId }) : null;
    if (!card || !brief) throw notFound("Onboarding brief not found");
    const answerDigest = digestOf(input.answer);
    const kept = brief.observed.cardAnswers?.[input.cardId];
    if (kept !== undefined && kept !== answerDigest) return "already_answered";
    // The claimed answer's own recording may be what answered the card's question, so a repeat of it is not stale.
    if (kept === undefined) this.assertStillAsked(await readBriefFacts(this.deps, brief), card, input.answer);
    const claim = await this.deps.briefs.claimCardAnswer({ briefId: brief.id, cardId: input.cardId, answerDigest });
    if (claim === "different") return "already_answered";
    try {
      await this.applyCardAnswer(brief, card, input.answer);
    } catch (error) {
      await this.deps.briefs.releaseCardAnswer({ briefId: brief.id, cardId: input.cardId, answerDigest });
      throw error;
    }
    // A voice, a name or a verdict is written here rather than through the service, and may be the description's last wait.
    await this.deps.service.askForJobDescriptionOffer({ workspaceId: brief.workspaceId, briefId: brief.id });
    if (claim === "same") return "recorded";
    void this.deps.telemetry?.emit({
      eventType: "onboarding.card_answered",
      correlation: { workspaceId: brief.workspaceId },
      metadata: { briefId: brief.id, agentId: brief.agentId, cardType: input.cardType, answerKind: cardAnswerKind(input.answer) },
    }).catch(() => undefined);
    return "recorded";
  }

  /**
   * A card is answered only while the brief still asks it: an open, unsigned brief; a question not
   * answered since, whose guess at the clicked place is still the one the card showed; a first
   * answer to the question the brief holds now.
   */
  private assertStillAsked(facts: BriefFacts, card: CardRef, answer: unknown): void {
    if (facts.brief.signedAt !== null || facts.brief.setupCompletedAt !== null) throw cardStale("The job description is signed, so this card no longer changes it.");
    if (card.cardType === "question") {
      const status = slotOf(facts.slots, card.ref.slot)?.record.status;
      if (status === "settled" || status === "skipped") throw cardStale("This question is answered already.");
      const chosen = cardAnswerSchemas.question.safeParse(answer);
      if (chosen.success && "chip" in chosen.data && this.chipsFor(facts.slots, card.ref.slot)[chosen.data.chip] !== chosen.data.text) {
        throw cardStale("The card's guesses changed since it was shown.");
      }
    }
    if (card.cardType === "first_answer" && (!facts.firstAnswer || questionDigest(facts.firstAnswer.question) !== card.ref.questionDigest)) {
      throw cardStale("This first answer is to a question the brief no longer asks.");
    }
    if (card.cardType === "voice" || card.cardType === "name") {
      const options = slotOf(facts.slots, "voice_options")?.value;
      if (!options || optionsDigestOf(options) !== card.ref.optionsDigest) throw cardStale("The voices and names were drafted again since this card was shown.");
      const status = slotOf(facts.slots, card.cardType)?.record.status;
      if (status === "settled" || status === "skipped") throw cardStale(`The ${card.cardType} is chosen already.`);
      const picked = card.cardType === "name" ? pickedName(answer) : null;
      if (picked !== null && !options.names.some((name) => name.text === picked)) throw invalidCardAnswer("That name is not one the card offers.");
      const place = card.cardType === "voice" ? pickedVoice(answer) : null;
      if (place !== null && !options.voices[place]) throw invalidCardAnswer("The card offers no voice at that place.");
    }
  }

  private async applyCardAnswer(brief: BriefRecord, card: CardRef, answer: unknown): Promise<void> {
    const target = { workspaceId: brief.workspaceId, briefId: brief.id };
    if (card.cardType === "sources") {
      await this.deps.service.addSource({ ...target, source: sourceFromAnswer(cardAnswerSchemas.sources.parse(answer)) });
    } else if (card.cardType === "question") {
      const { slot } = card.ref;
      const chosen = cardAnswerSchemas.question.parse(answer);
      await this.deps.service.recordAnswer({ ...target, answer: "skip" in chosen ? { slot, skip: true } : { slot, text: chosen.text } });
    } else if (card.cardType === "voice" || card.cardType === "name") {
      await this.recordIdentity(brief, card.cardType, answer);
    } else {
      const verdict = cardAnswerSchemas.first_answer.parse(answer);
      await this.recordVerdict(brief, { verdict: verdict.verdict, correction: verdict.correction ?? null });
    }
  }

  /**
   * The verdict on the first answer, kept with the question it answered. A correction is also kept
   * as a note, the material the operator gives in words, once: the same words again add none.
   */
  private async recordVerdict(brief: BriefRecord, verdict: { verdict: FirstAnswerVerdict; correction: string | null }): Promise<void> {
    if (brief.signedAt !== null) throw conflict("The job description is signed, so its answers no longer change here");
    const noteMax = answerTextMaxLength("notes");
    if (verdict.correction !== null && verdict.correction.length > noteMax) throw badRequest(`A correction is kept as a note, which takes up to ${noteMax} characters.`);
    const facts = await readBriefFacts(this.deps, brief);
    if (!facts.firstAnswer) throw slotNotOpen("The brief holds no first answer to give a verdict on yet.");
    const value = { ...verdict, questionDigest: questionDigest(facts.firstAnswer.question) };
    await this.deps.briefs.writeSlot({ briefId: brief.id, key: "first_answer_verdict", value, origin: "operator", status: "settled", sourceRef: null });
    const noted = (slotOf(facts.slots, "notes")?.value?.items ?? []).some((note) => note.text === verdict.correction);
    if (verdict.correction && !noted) await this.deps.service.recordAnswer({ workspaceId: brief.workspaceId, briefId: brief.id, answer: { slot: "notes", text: verdict.correction } });
  }

  /**
   * The voice or the name the operator chose, from the options on the brief. A skipped voice is the
   * first one, marked assumed, so words the operator gives on it later are kept; a skipped name is
   * left to the job description, which takes the brief's best name.
   */
  private async recordIdentity(brief: BriefRecord, cardType: "voice" | "name", answer: unknown): Promise<void> {
    if (brief.signedAt !== null) throw conflict("The job description is signed, so its answers no longer change here");
    const options = slotOf(await this.deps.briefs.listSlots(brief.id), "voice_options")?.value;
    if (!options) throw slotNotOpen("The brief has no voices or names to choose from yet.");
    const target = { briefId: brief.id, key: cardType, sourceRef: null };
    if (cardType === "voice") {
      const chosen = cardAnswerSchemas.voice.parse(answer);
      const skipped = "skip" in chosen;
      const index = skipped ? 0 : chosen.index;
      const voice = options.voices[index];
      if (!voice) {
        // Options drafted with no voice leave nothing to assume.
        if (skipped) return void await this.deps.briefs.writeSlot({ ...target, value: {}, origin: "operator", status: "skipped" });
        throw invalidCardAnswer("The card offers no voice at that place.");
      }
      const value = { index, ...voice, adjustment: skipped ? null : chosen.adjustment ?? null, greetingKept: true };
      await this.deps.briefs.writeSlot({ ...target, value, origin: skipped ? "assumed" : "operator_choice", status: "settled", sourceRef: voice.sourceRef });
      return;
    }
    const chosen = cardAnswerSchemas.name.parse(answer);
    if ("skip" in chosen) return void await this.deps.briefs.writeSlot({ ...target, value: {}, origin: "operator", status: "skipped" });
    await this.deps.briefs.writeSlot({ ...target, value: { text: chosen.name }, origin: chosen.how === "chose" ? "operator_choice" : "operator", status: "settled" });
  }

  /** The operator's own words on the voice they chose or skipped, kept as they wrote them; a skip clears them. */
  private async recordVoiceAdjustment(brief: BriefRecord, text: string | null): Promise<void> {
    if (brief.signedAt !== null) throw conflict("The job description is signed, so its answers no longer change here");
    const voice = slotOf(await this.deps.briefs.listSlots(brief.id), "voice");
    if (voice?.record.status !== "settled" || !voice.value) throw slotNotOpen("The operator has not chosen a voice yet; show the voice card first.");
    if (text !== null && text.length > VOICE_ADJUSTMENT_MAX_LENGTH) throw badRequest(`An adjustment to the voice takes up to ${VOICE_ADJUSTMENT_MAX_LENGTH} characters.`);
    const value = { ...voice.value, adjustment: text };
    await this.deps.briefs.writeSlot({ briefId: brief.id, key: "voice", value, origin: voice.record.origin, status: "settled", sourceRef: voice.record.sourceRef });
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
    const text = await this.deps.answers.readAnswer({ workspaceId: brief.workspaceId, agentId: brief.agentId, testSessionId: answer.testSessionId, turnId: answer.turnId });
    const verdict = facts.verdict ? { verdict: facts.verdict.verdict, correction: facts.verdict.correction } : null;
    return {
      question: answer.question,
      answer: text,
      testSessionId: answer.testSessionId,
      cited: answer.cited,
      // An answer stored before turns reported facts reads by what it cited.
      why: answer.why ?? whyOfTurn(null, answer.cited.length),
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

  /**
   * Ray proposes a ready job description once no card is open and none is pending at its version.
   * One the operator dismissed at this version is proposed again only when they ask for it.
   */
  private async jobDescriptionNext(brief: BriefRecord, openCard: InterviewCard | null, draft: JobDescriptionDraft): Promise<JobDescriptionNext> {
    if (draft.state === "not_ready") return "wait";
    if (draft.state === "signed") return "none";
    const conversationId = brief.copilotConversationId;
    const proposal = conversationId === null ? null : await this.deps.proposals.stateAt({
      workspaceId: brief.workspaceId, conversationId, operatorUserId: brief.operatorUserId, briefId: brief.id, versionToken: draft.versionToken,
    });
    if (proposal === "pending") return "proposed";
    if (proposal === "dismissed") return "dismissed";
    return openCard === null ? "propose" : "none";
  }

  private async plan(facts: BriefFacts): Promise<InterviewPlan> {
    const signed = facts.brief.signedAt !== null;
    return planInterview({
      signed,
      sourceCount: facts.sources.length,
      slotStatus: (key) => facts.slots.find((slot) => slot.key === key)?.status ?? null,
      firstAnswerReady: facts.firstAnswer !== null,
      firstAnswerJudged: facts.verdict !== null,
      identityOptionsReady: slotOf(facts.slots, "voice_options")?.value != null,
      // Whether a signed brief is published is read live; an unsigned one never asks.
      published: signed && (await this.deps.live.read({ workspaceId: facts.brief.workspaceId, agentId: facts.brief.agentId })).published,
      firstConversationPending: facts.brief.firstConversationId !== null && facts.brief.firstConversationBy === null,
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
  | { readonly cardType: "first_answer"; readonly ref: InterviewCardRef<"first_answer"> }
  | { readonly cardType: "voice" | "name"; readonly ref: InterviewCardRef<"voice"> };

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
  if (cardType === "voice" || cardType === "name") {
    const parsed = cardRefSchemas[cardType].safeParse(cardRef);
    return parsed.success ? { cardType, ref: parsed.data } : null;
  }
  const parsed = cardRefSchemas.first_answer.safeParse(cardRef);
  return parsed.success ? { cardType, ref: parsed.data } : null;
};

/** The name a name card's answer picked from the card's own names; null for a typed name or a skip. */
const pickedName = (answer: unknown): string | null => {
  const parsed = cardAnswerSchemas.name.safeParse(answer);
  return parsed.success && "how" in parsed.data && parsed.data.how === "chose" ? parsed.data.name : null;
};

/** The place a voice card's answer picked; null for a skip. */
const pickedVoice = (answer: unknown): number | null => {
  const parsed = cardAnswerSchemas.voice.safeParse(answer);
  return parsed.success && "index" in parsed.data ? parsed.data.index : null;
};

/** What a voice or name card shows: the options it was shown with and the operator's choice; null once the options were drafted again. */
const presentIdentity = (facts: BriefFacts, cardType: "voice" | "name", digest: string): Readonly<Record<string, unknown>> | null => {
  const options = slotOf(facts.slots, "voice_options")?.value;
  if (!options || optionsDigestOf(options) !== digest) return null;
  if (cardType === "voice") {
    const chosen = slotOf(facts.slots, "voice");
    return {
      status: chosen?.record.status ?? "pending",
      noVoiceInSource: options.noVoiceInSource,
      voices: options.voices.map(({ label, line, greeting, sample, sourceRef }, index) => ({ index, label, line, greeting, sample, sourceRef })),
      chosen: chosen?.record.status === "settled" && chosen.value ? { index: chosen.value.index, adjustment: chosen.value.adjustment } : null,
    };
  }
  const chosen = slotOf(facts.slots, "name");
  return {
    status: chosen?.record.status ?? "pending",
    names: options.names.map(({ text, reason }, index) => ({ index, text, reason })),
    businessName: slotOf(facts.slots, "business_name")?.value?.text ?? null,
    chosen: chosen?.record.status === "settled" && chosen.value ? chosen.value.text : null,
  };
};

const sourceFromAnswer = (answer: InterviewCardAnswer<"sources">): AddSourceInput => {
  if ("url" in answer) return { kind: "website", url: answer.url };
  if ("documentIds" in answer) return { kind: "file", documentIds: answer.documentIds };
  if ("text" in answer) return { kind: "text", text: answer.text, ...(answer.title ? { title: answer.title } : {}) };
  return { kind: "tell_myself" };
};
