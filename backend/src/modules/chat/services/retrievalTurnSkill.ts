import type { ChatGateway } from "../contracts/chatGateway.js";
import { ChatAnswerPresenter, type ChatPresentedAnswer } from "./chatAnswerPresenter.js";
import { BlankChatAnswerError } from "./chatAnswerErrors.js";
import { ChatAnswerSupport } from "./chatAnswerSupport.js";
import type { PreparedSession } from "./chatSessionPreparer.js";
import { admitsPageEvidence } from "./pageRead/pageReadSessionOutcome.js";
import { CHAT_TURN_ROUTE } from "../../../shared/domain/chatTurnRoute.js";
import { buildConversationIntentSnapshot } from "./conversationIntentSnapshot.js";
import {
  buildGroundedAnswerResponseFormat,
  finalizedEnvelope,
  GroundedAnswerEnvelopeReader,
  parseGroundedAnswerEnvelope,
  type GroundedAnswerEnvelope,
  type PlannedEnvelopeSuggestion,
} from "./groundedAnswerEnvelope.js";
import {
  mergeAnswerSchemaExtensions,
  type AnswerSideChannel,
  type AnswerSideChannelFactory,
} from "../../../shared/domain/answerSideChannel.js";
import type { PresentedReplyBlocks, ReplyBlockTurn, ReplyBlockTurnFactory } from "./replyBlocks/replyBlockTurn.js";
import { AnswerLinkGuard } from "./answerLinkGuard.js";
import { AnswerReviewGate, chatGatewayReviewInference } from "./answerReviewGate.js";
import { StreamedAnswerText } from "./streamedAnswerText.js";
import { GENERATION_SURFACE } from "../../../shared/domain/generationSurface.js";
import {
  attestableSteering,
  composeGroundedAnswerSystemPrompt,
} from "./groundedAnswerPromptComposer.js";
import type { ComposedDecline, FallbackReplyComposer } from "./fallbackReplyComposer.js";
import type { TurnDeclineReason } from "./assistantTurnOutcomeTypes.js";
import { buildPreparedTurnOutcome } from "./preparedTurnOutcome.js";
import { DEFAULT_SUGGESTED_QUESTIONS_COUNT } from "../../settings/contracts/retrieval.js";
import { builtInAnswerSkills } from "./builtInAnswerSkills.js";
import type { TurnOutcome, TurnRenderContext, TurnSkill, TurnStreamResult } from "./turnOutcome.js";
import {
  computeGroundingSummary,
  type GroundingSummary,
  type GroundingVerdict,
} from "./groundingAssertions.js";
import { answerEvidence, documentAnchorsOnly, type AnswerEvidence } from "./actionResults/answerEvidence.js";
import type { EarlierActionResults } from "./actionResults/earlierActionResults.js";
import type { MetricsRegistry } from "../../../shared/observability/metrics/metricsRegistry.js";
import { RETRIEVAL_BEHAVIOR } from "../../../shared/domain/behaviorConfig.js";
import { BoundedGroundingStreamGate } from "./boundedGroundingStreamGate.js";
import { RetrievalAnswerMetrics } from "./retrievalAnswerMetrics.js";
import { recordDirectiveSurfaceRendered } from "./directives/directiveSurfaceRendering.js";
import { GroundedAnswerHeadReader, headOfCompletedEnvelope } from "./groundedAnswerHeadReader.js";
import { steeringForKnownVerdict } from "../../../shared/domain/steeringRule.js";
import {
  buildAnswerCoverageAssessmentFromHead,
  buildDeterministicZeroEvidenceAssessment,
  buildInvalidHeadAssessment,
} from "./answerCoverageFromHead.js";
import { REQUEST_FOCUS_MAX_LENGTH } from "../../answerCoverage/public.js";
import type { AnswerCoverageAssessment, RetrievalCoverageVerdictSink } from "../contracts/answerCoverage.js";
import {
  blankDeclineCommitment,
  blankDeclineReason,
  declinePendingRoutineStep,
  shouldSuppressUnsupportedDraft,
  type EnvelopeAnswer,
  type PageContextAnswer,
} from "./groundedAnswerDeclines.js";
import { turnCarriesPhotos } from "./attachedPhotoRules.js";
import {
  combineAbortSignals,
  CoverageVerdictYieldedError,
  GroundingStreamGateBoundError,
  measuredTraceMetrics,
  unwrappedLinkCount,
  type GroundedEnvelopeRequest,
} from "./retrievalTurnStreamSupport.js";

/** The outcome kind a grounded/retrieval turn produces (chat-side renderer tag). */
export const RETRIEVAL_OUTCOME_KIND = "retrieval";

/** The skill this turn dispatches — identity sourced from the canonical skill catalog. */
export const RETRIEVAL_TURN_SKILL = builtInAnswerSkills.retrieval;

export const buildRetrievalTurnOutcome = (session: PreparedSession): TurnOutcome =>
  buildPreparedTurnOutcome(session, { kind: RETRIEVAL_OUTCOME_KIND, skillName: RETRIEVAL_TURN_SKILL });

/**
 * Composes a grounded answer for a retrieval turn: the grounded system prompt, the
 * envelope call, the page-context fallback, and computed grounding presentation.
 * Grounding is retrieval's *private* business — this only
 * ever runs for `RETRIEVAL` turns; social/identity turns are answered by their own
 * skills and never reach here.
 */
export class RetrievalAnswerComposer {
  private readonly answerMetrics: RetrievalAnswerMetrics;

  constructor(
    private readonly support: ChatAnswerSupport,
    private readonly chatGateway: ChatGateway,
    private readonly chatAnswerPresenter: ChatAnswerPresenter,
    private readonly fallbackReplyComposer: FallbackReplyComposer,
    metrics?: Pick<MetricsRegistry, "incrementCounter"> | null,
    private readonly answerSideChannel?: AnswerSideChannelFactory,
    private readonly replyBlocks?: Pick<ReplyBlockTurnFactory, "forTurn">,
    private readonly earlierActionResults?: Pick<EarlierActionResults, "forTurn">,
  ) {
    this.answerMetrics = new RetrievalAnswerMetrics(metrics);
  }

  /**
   * Maps a completed envelope's head to the coverage verdict sink's assessment
   * shape (#1260). `invalid` covers every way a completed envelope can fail to
   * carry a usable head — a legacy/non-v2 parse, or any of the three head
   * fields missing — never a failed turn (FR-004). A tail that failed after a
   * valid head does not void it, the same as on the streamed path.
   */
  private assessmentFromEnvelope(envelope: GroundedAnswerEnvelope): AnswerCoverageAssessment {
    const head = headOfCompletedEnvelope(envelope);
    return head ? buildAnswerCoverageAssessmentFromHead(head) : buildInvalidHeadAssessment();
  }

  /**
   * The zero-evidence branch's `unresolvedRequest` (#1260 review F7): a short
   * noun phrase naming the request, matching what the model-produced head
   * would emit for `requestFocus` (FR-002). `buildContextualizedRequest`
   * prefixes up to six turns of role-labeled history — the right framing for
   * the persisted `contextualizedRequest` field, but a whole transcript is
   * not a short focus phrase.
   */
  private zeroEvidenceRequestFocus(session: PreparedSession, query: string): string {
    return (session.effectiveQuery || query).slice(0, REQUEST_FOCUS_MAX_LENGTH);
  }

  /** The presentation for a turn a coverage verdict sink yielded before any text was composed. */
  private yieldedPresentedAnswer(): ChatPresentedAnswer {
    return {
      answer: "",
      skillName: RETRIEVAL_TURN_SKILL,
      skillOutcome: "coverage_yielded",
      skillStatus: "completed",
      yielded: true,
    };
  }

  /** The streamed turn result for a turn a coverage verdict sink yielded before any text streamed. */
  private yieldedStreamResult(coverageHeadMs?: number): TurnStreamResult {
    return {
      finalPresentation: this.yieldedPresentedAnswer(),
      suggestions: { mode: "assistant", planned: [] },
      hasStreamedAnswer: false,
      streamedAnswer: "",
      deliveryMode: "yielded",
      yielded: true,
      ...measuredTraceMetrics({ coverageHeadMs }),
    };
  }

  /**
   * The answer side channel for this turn, if composition supplied one. The composer
   * merges its schema extension into the envelope and hands the parsed extras back
   * to it for an opaque metadata patch — it never learns what the side channel means
   * (directive adherence today). Built from the steering rules the answer prompt
   * renders with ids, so the model is never asked to attest to a rule it cannot see.
   *
   * `knownAssessment`, when supplied, must be the same verdict `composeGroundedAnswerPrompt`
   * rendered the prompt against (round 3 review, Q4): a coverage-gated rule that
   * verdict drops from the prompt must also drop from the attestable enum, or the
   * model is asked to attest to a rule id it never saw rendered.
   */
  private sideChannel(session: PreparedSession, knownAssessment?: AnswerCoverageAssessment): AnswerSideChannel | undefined {
    const rules = session.directiveSteering?.rules ?? [];
    const knownVerdictRules = knownAssessment ? steeringForKnownVerdict(rules, knownAssessment) : rules;
    return this.answerSideChannel?.forSteeringRules(attestableSteering(knownVerdictRules));
  }

  /** Holds and settles this answer for the review its side channel asks for, on the turn's own model (#1959). */
  private answerReview(session: PreparedSession, accountId: string | undefined, knownAssessment?: AnswerCoverageAssessment) {
    return new AnswerReviewGate(this.sideChannel(session, knownAssessment), chatGatewayReviewInference(
      this.chatGateway,
      this.support.buildChatWorkspaceContext(session),
      this.support.buildChatUsageContext(session, accountId, "answer_review"),
    ));
  }

  /**
   * Why a zero-evidence turn declined. With no page to answer from, the composed decline
   * says; when the page envelope committed a decline without text, that commitment does,
   * exactly as on the grounded path.
   */
  private zeroEvidenceDeclineReason(pageAnswer: PageContextAnswer, decline: ComposedDecline, stream: boolean, photosAttached: boolean): TurnDeclineReason {
    if (pageAnswer.kind !== "blank_decline") {
      return decline.declineReason;
    }
    const declineReason = blankDeclineReason(pageAnswer.committed, decline);
    this.answerMetrics.blankDecline(pageAnswer.committed, declineReason, stream, photosAttached);
    return declineReason;
  }

  /**
   * `knownAssessment`, when supplied, means the turn's coverage verdict is already
   * committed (today only the zero-evidence branch's deterministic assessment,
   * already reported to the coverage sink before this prompt is built) rather than
   * something this call's own model is being asked to judge fresh. A coverage-gated
   * rule then renders like `steeringForKnownVerdict`'s other callers: plain and
   * unconditional when it matches, dropped when it does not — never as a condition
   * on a verdict this call's envelope schema happens to also ask for but that
   * nothing reads.
   */
  private composeGroundedAnswerPrompt(session: PreparedSession, knownAssessment?: AnswerCoverageAssessment, presentHeadOffered?: boolean) {
    const conversationIntentSnapshot = buildConversationIntentSnapshot({
      history: session.history,
      latestQuery: session.effectiveQuery ?? session.userMessage.content,
      priorRewriteContinuityState: session.priorRewriteContinuityState,
      rewriteProposal: session.retrieval.diagnostics.rewriteProposal,
    });
    const steering = session.directiveSteering?.rules ?? [];
    const composed = composeGroundedAnswerSystemPrompt({
      baseSystemPrompt: session.retrieval.systemPrompt,
      suggestedQuestionsEnabled: session.retrieval.responseSettings?.suggestedQuestionsEnabled ?? true,
      suggestedQuestionsCount:
        session.retrieval.responseSettings?.suggestedQuestionsCount ?? DEFAULT_SUGGESTED_QUESTIONS_COUNT,
      hasRetrievedContexts: session.retrieval.contexts.length > 0,
      conversationIntentSnapshot,
      conversationSummary: session.conversationSummary,
      steering: knownAssessment ? steeringForKnownVerdict(steering, knownAssessment) : steering,
      pendingRoutineStep: session.routineYield?.pendingStep,
      noSupportHandsOff: session.agent.handoffOnRetrievalMiss === true,
      retrievalSenseOfferAlternatives: session.retrievalSenseOfferAlternatives,
      presentHeadOffered,
      photosAttached: turnCarriesPhotos(session.userMessage),
      asksToWriteUserMessage: session.turnFraming?.asksToWriteUserMessage === true,
    });
    if (session.directiveSteering) {
      // Whether the follow-up question generator's block went into the prompt at all.
      // "Ran and produced nothing" and "never ran" are different turns, and only the
      // second leaves a suggestion-scoped rule unfired.
      session.directiveSteering.suggestionBlockRendered = composed.suggestionsExpected;
    }
    return composed;
  }

  composeGroundedSystemPrompt(session: PreparedSession): string {
    return this.composeGroundedAnswerPrompt(session).systemPrompt;
  }

  /** The answer's prompt parts; a turn offering reply blocks adds its Result images after the Results. */
  private promptWithConversationContext(
    prompt: string,
    session: PreparedSession,
    knownAssessment?: AnswerCoverageAssessment,
    replyTurn?: ReplyBlockTurn | null,
  ) {
    const groundedPrompt = this.composeGroundedAnswerPrompt(session, knownAssessment, Boolean(replyTurn));
    const evidence = replyTurn ? `${prompt}\n\n${replyTurn.promptSection}` : prompt;
    return {
      systemPrompt: groundedPrompt.systemPrompt,
      reusableInputBoundary: groundedPrompt.reusableInputBoundary,
      prompt: groundedPrompt.conversationContextPrompt
        ? `${evidence}\n\n${groundedPrompt.conversationContextPrompt}`
        : evidence,
      responseFormat: buildGroundedAnswerResponseFormat(mergeAnswerSchemaExtensions(
        this.sideChannel(session, knownAssessment)?.schemaExtension(),
        replyTurn?.schemaExtension,
      )),
    };
  }

  /** The answer as the visitor gets it: a link to an address its model was not given is its text. */
  private guardLinks(linkGuard: AnswerLinkGuard, presented: ChatPresentedAnswer, stream: boolean) {
    const guarded = linkGuard.present(presented);
    this.answerMetrics.unwrappedLinks(guarded.unwrapped, stream);
    return guarded;
  }

  /**
   * Records that the follow-up question generator ran, and spends the once/cooldown
   * budget of any directive addressed only to it.
   *
   * The test is whether that generator's block reached the model and its output was
   * kept — not whether a suggestion survived. A rule whose whole purpose is to
   * suppress suggestions can legitimately leave zero of them: it ran, it applied, and
   * it has fired. Counting only visible output would leave such a rule unfired
   * forever, re-firing on every turn despite a `once_per_conversation` policy.
   *
   * The generator has not run when its block never entered the prompt (suggestions
   * off, count zero, nothing retrieved), or when the draft it belonged to was thrown
   * away and replaced by a focused decline.
   */
  private recordSuggestionGeneratorRun(
    session: PreparedSession,
    declined: boolean,
  ): void {
    if (!session.directiveSteering?.suggestionBlockRendered || declined) {
      return;
    }
    recordDirectiveSurfaceRendered(session, GENERATION_SURFACE.SUGGESTED_QUESTIONS);
  }

  /** What this answer may rest on: the documents, the turn's own context, and earlier actions' results (#2045). */
  private async evidenceFor(session: PreparedSession): Promise<AnswerEvidence> {
    const { contexts, prompt: resultsPrompt } = session.retrieval;
    const actionResults = await this.earlierActionResults?.forTurn(session) ?? [];
    return answerEvidence({
      documentCount: contexts.length, resultsPrompt, prompt: this.support.buildPromptWithContext(resultsPrompt, session), actionResults,
    });
  }

  private async generateGroundedAnswerEnvelope(request: GroundedEnvelopeRequest): Promise<GroundedAnswerEnvelope> {
    const { session, query, accountId, attemptKey, linkGuard, signal, revision } = request;
    const groundedPrompt = this.promptWithConversationContext(request.prompt, session, request.knownAssessment, request.replyTurn);
    const raw = await this.chatGateway.answer(linkGuard.sendsAnswer({
      query,
      history: session.history,
      systemPrompt: groundedPrompt.systemPrompt,
      reusableInputBoundary: groundedPrompt.reusableInputBoundary,
      // A regeneration names what the first draft broke after everything the first draft read.
      prompt: revision ? `${groundedPrompt.prompt}\n\n${revision}` : groundedPrompt.prompt,
      workspaceContext: this.support.buildChatWorkspaceContext(session),
      usageContext: this.support.buildChatUsageContext(session, accountId, attemptKey),
      generation: { responseFormat: groundedPrompt.responseFormat },
      ...(signal ? { signal } : {}),
    }));
    const envelope = parseGroundedAnswerEnvelope(raw);
    if (!envelope.answer.trim() && !blankDeclineCommitment(envelope, envelope.answer) && !request.declinesBlank) {
      throw new BlankChatAnswerError();
    }
    return envelope;
  }

  async generateAnswerWithPageContext(
    session: PreparedSession,
    query: string,
    accountId: string | undefined,
    linkGuard: AnswerLinkGuard,
    review: AnswerReviewGate,
    signal?: AbortSignal,
    knownAssessment?: AnswerCoverageAssessment,
  ): Promise<PageContextAnswer> {
    const prompt = this.support.buildPromptWithContext(session.retrieval.prompt, session);
    if (prompt === session.retrieval.prompt) {
      return { kind: "no_page" };
    }

    const generate = (attemptKey: string, revision?: string) =>
      this.generateGroundedAnswerEnvelope({ session, query, prompt, accountId, attemptKey, linkGuard, signal, knownAssessment, revision });
    const envelope = await review.settle(
      await generate("page_context"), (draft) => draft.answer, (revision) => generate("page_context_revision", revision), signal,
    );
    const committed = blankDeclineCommitment(envelope, envelope.answer);
    return committed
      ? { kind: "blank_decline", committed }
      : { kind: "answer", envelope: { ...envelope, answer: envelope.answer.trim() } };
  }

  /**
   * Streaming sibling of {@link generateGroundedAnswerEnvelope}: the same prompt and
   * response format, but driven through `chatGateway.streamAnswer` so the decoded
   * `answer` field reaches the caller as it arrives instead of only once the whole
   * generation finishes. No separate head read is needed here — the coverage verdict
   * for this call is always already known (its caller reports it before generating),
   * so this only has to avoid leaking raw envelope JSON, which the field reader
   * already guarantees by construction.
   */
  private async *streamGroundedAnswerEnvelope(
    session: PreparedSession,
    query: string,
    prompt: string,
    accountId: string | undefined,
    attemptKey: string,
    linkGuard: AnswerLinkGuard,
    review: AnswerReviewGate,
    signal?: AbortSignal,
    knownAssessment?: AnswerCoverageAssessment,
  ): AsyncGenerator<string, EnvelopeAnswer> {
    const groundedPrompt = this.promptWithConversationContext(prompt, session, knownAssessment);
    const reader = new GroundedAnswerEnvelopeReader();
    const answerText = new StreamedAnswerText(linkGuard.stream());
    const candidateStream = this.chatGateway.streamAnswer(linkGuard.sendsAnswer({
      query,
      history: session.history,
      systemPrompt: groundedPrompt.systemPrompt,
      reusableInputBoundary: groundedPrompt.reusableInputBoundary,
      prompt: groundedPrompt.prompt,
      workspaceContext: this.support.buildChatWorkspaceContext(session),
      usageContext: this.support.buildChatUsageContext(session, accountId, attemptKey),
      generation: { responseFormat: groundedPrompt.responseFormat },
      ...(signal ? { signal } : {}),
    }));
    for await (const text of candidateStream) {
      if (signal?.aborted) {
        throw signal.reason ?? new Error("chat_turn_aborted");
      }
      if (!text) {
        continue;
      }
      const cleanChunk = review.release(answerText.push(reader.push(text)), () => reader.fieldsBeforeAnswer());
      if (cleanChunk) {
        yield cleanChunk;
      }
    }
    if (signal?.aborted) {
      throw signal.reason ?? new Error("chat_turn_aborted");
    }
    const heldTail = review.release(answerText.flush(), () => reader.fieldsBeforeAnswer());
    if (heldTail) {
      yield heldTail;
    }
    const finalized = await review.settle(reader.finalize(), (draft) => draft.fullAnswer, async (revision) => finalizedEnvelope(
      await this.generateGroundedAnswerEnvelope({ session, query, prompt, accountId, attemptKey: `${attemptKey}_revision`, linkGuard, signal, knownAssessment, revision }),
    ), signal);
    const fullAnswer = finalized.fullAnswer.trim();
    if (!fullAnswer) {
      const committed = blankDeclineCommitment(finalized, fullAnswer);
      if (committed) {
        return { kind: "blank_decline", committed };
      }
      throw new BlankChatAnswerError();
    }
    return { kind: "answer", envelope: { ...finalized, answer: fullAnswer } };
  }

  /**
   * Streaming sibling of {@link generateAnswerWithPageContext}, used only by the
   * stream path's zero-context branch. Shares the same early-out (no page context
   * fragment, nothing to generate) and the same prompt/response-format construction;
   * only the transport (streamed vs single-shot) differs.
   */
  private async *streamAnswerWithPageContext(
    session: PreparedSession,
    query: string,
    accountId: string | undefined,
    linkGuard: AnswerLinkGuard,
    review: AnswerReviewGate,
    signal?: AbortSignal,
    knownAssessment?: AnswerCoverageAssessment,
  ): AsyncGenerator<string, PageContextAnswer> {
    const prompt = this.support.buildPromptWithContext(session.retrieval.prompt, session);
    if (prompt === session.retrieval.prompt) {
      return { kind: "no_page" };
    }

    return yield* this.streamGroundedAnswerEnvelope(session, query, prompt, accountId, "stream_page_context", linkGuard, review, signal, knownAssessment);
  }

  async composeAnswer(
    session: PreparedSession,
    query: string,
    userExpectedLocale: string | null | undefined,
    accountId: string | undefined,
    coverageVerdict?: RetrievalCoverageVerdictSink,
    signal?: AbortSignal,
  ): Promise<ChatPresentedAnswer> {
    const linkGuard = new AnswerLinkGuard();
    const photosAttached = turnCarriesPhotos(session.userMessage);
    let answer: string;
    let plannedSuggestions: PlannedEnvelopeSuggestion[] = [];
    let metadataPatch: Record<string, unknown> | undefined;
    let replyBlocks: PresentedReplyBlocks | undefined;
    let grounding: GroundingSummary | GroundingVerdict = "no_support";
    let declineReason: TurnDeclineReason | undefined;

    const evidence = await this.evidenceFor(session);
    if (evidence.resultCount === 0) {
      const zeroEvidenceAssessment = buildDeterministicZeroEvidenceAssessment(this.zeroEvidenceRequestFocus(session, query));
      const zeroEvidenceVerdict = await coverageVerdict?.report({ assessment: zeroEvidenceAssessment });
      // `report()`'s wrapper (`AnswerCoverageHeadRecorder.wrapVerdictSink`) upserts by
      // request-message id: a retried report for this same message can hand the engine
      // an *earlier* attempt's stored verdict (`assessmentFromRecord(saved)`), so
      // `zeroEvidenceVerdict.decision` may have been decided against a different
      // assessment than this one. That only changes what the engine acts on for
      // proceed/yield; this turn's own rendering (`steeringForKnownVerdict` below)
      // and head metrics always use this fresh `zeroEvidenceAssessment` — main's
      // regenerate behavior, where a re-run shows and measures its own attempt.
      this.answerMetrics.coverageHeadOutcome(zeroEvidenceAssessment, zeroEvidenceVerdict?.decision);
      if (zeroEvidenceVerdict?.decision === "yield_turn") {
        return this.yieldedPresentedAnswer();
      }
      const review = this.answerReview(session, accountId, zeroEvidenceAssessment);
      const pageAnswer = await this.generateAnswerWithPageContext(session, query, accountId, linkGuard, review, signal, zeroEvidenceAssessment);
      if (pageAnswer.kind === "answer") {
        const fallback = pageAnswer.envelope;
        answer = fallback.answer;
        plannedSuggestions = fallback.suggestions;
        metadataPatch = review.resolve(fallback.extras);
        grounding = computeGroundingSummary({
          body: fallback.answer,
          envelope: fallback,
          contextCount: 0,
        });
        this.answerMetrics.groundingOutcome(grounding, fallback, false, photosAttached);
      } else {
        const decline = await this.fallbackReplyComposer.composeNoContext(linkGuard.sendsDecline({
          query,
          userExpectedLocale,
          answerInstructionBlock: this.support.buildAnswerInstructionBlock(session),
          steering: steeringForKnownVerdict(session.directiveSteering?.rules ?? [], zeroEvidenceAssessment),
          pendingRoutineStep: declinePendingRoutineStep(session),
          photosAttached,
          workspaceContext: this.support.buildChatWorkspaceContext(session),
          usageContext: this.support.buildChatUsageContext(session, accountId, "grounded_miss"),
          ...(signal ? { signal } : {}),
        }));
        answer = decline.text;
        declineReason = this.zeroEvidenceDeclineReason(pageAnswer, decline, false, photosAttached);
      }
    } else {
      const replyTurn = await this.replyBlocks?.forTurn(session);
      const declinesBlank = evidence.basis === "recorded_results";
      const generate = (attemptKey: string, revision?: string) =>
        this.generateGroundedAnswerEnvelope({ session, query, prompt: evidence.prompt, accountId, attemptKey, linkGuard, signal, replyTurn, revision, declinesBlank });
      const generated = await generate("grounded");
      const envelopeAssessment = this.assessmentFromEnvelope(generated);
      const headVerdict = await coverageVerdict?.report({ assessment: envelopeAssessment });
      // `headVerdict.decision` can be decided against a stored verdict from an earlier
      // attempt at this request message, not this call's own `envelopeAssessment` — see
      // the zero-evidence branch above. The composed decline and the head metrics below
      // still use this fresh `envelopeAssessment`.
      this.answerMetrics.coverageHeadOutcome(envelopeAssessment, headVerdict?.decision);
      if (headVerdict?.decision === "yield_turn") {
        return this.yieldedPresentedAnswer();
      }
      // The head the turn reported stands; a regeneration only rewrites what the answer says.
      const review = this.answerReview(session, accountId);
      const envelope = await review.settle(generated, (draft) => draft.answer, (revision) => generate("grounded_revision", revision), signal);
      const summary = computeGroundingSummary({
        body: envelope.answer,
        envelope,
        contextCount: evidence.resultCount,
      });
      const blankDecline = blankDeclineCommitment(envelope, envelope.answer);
      if (blankDecline) {
        const decline = await this.composeFocusedDecline(
          session,
          query,
          userExpectedLocale,
          accountId,
          "blank_decline",
          envelopeAssessment,
          linkGuard,
          signal,
        );
        declineReason = blankDeclineReason(blankDecline, decline);
        this.answerMetrics.blankDecline(blankDecline, declineReason, false, photosAttached);
        answer = decline.text;
        grounding = "no_support";
      } else if (shouldSuppressUnsupportedDraft(session, envelope, summary, evidence)) {
        const decline = await this.composeFocusedDecline(
          session,
          query,
          userExpectedLocale,
          accountId,
          "unsupported_answer",
          envelopeAssessment,
          linkGuard,
          signal,
        );
        this.answerMetrics.unsupportedAnswerDecline(decline.declineReason, false, photosAttached);
        answer = decline.text;
        declineReason = decline.declineReason;
        grounding = "no_support";
      } else {
        answer = envelope.answer;
        plannedSuggestions = envelope.suggestions;
        metadataPatch = review.resolve(envelope.extras);
        replyBlocks = replyTurn?.build(envelope);
        grounding = summary;
        this.answerMetrics.groundingOutcome(summary, envelope, false, photosAttached);
      }
    }

    const { presented: presentation } = this.guardLinks(linkGuard, await this.chatAnswerPresenter.presentWithSuggestions(
      session,
      documentAnchorsOnly(answer, evidence),
      query,
      plannedSuggestions,
      userExpectedLocale,
      { grounding, ...(declineReason ? { declineReason } : {}) },
    ), false);
    this.recordSuggestionGeneratorRun(session, declineReason !== undefined);
    return {
      ...presentation,
      ...(metadataPatch
        ? { metadata: { ...presentation.metadata, ...metadataPatch } }
        : {}),
      ...(replyBlocks ? { replyBlocks } : {}),
    };
  }

  /** Compose a focused decline through the grounded-miss path. Its narrow prompt
   * declines and redirects without the grounded answer model's pull to continue an
   * unsupported draft. `knownAssessment` is the verdict already reported to the
   * coverage sink for this turn: this model is never asked to emit one of its own,
   * so a coverage-gated steering rule renders unconditionally when it matches and
   * is dropped otherwise, rather than as a condition this call cannot evaluate. */
  private async composeFocusedDecline(
    session: PreparedSession,
    query: string,
    userExpectedLocale: string | null | undefined,
    accountId: string | undefined,
    attemptKey: string,
    knownAssessment: AnswerCoverageAssessment,
    linkGuard: AnswerLinkGuard,
    signal?: AbortSignal,
  ): Promise<ComposedDecline> {
    return this.fallbackReplyComposer.composeNoContext(linkGuard.sendsDecline({
      query,
      userExpectedLocale,
      answerInstructionBlock: this.support.buildAnswerInstructionBlock(session),
      steering: steeringForKnownVerdict(session.directiveSteering?.rules ?? [], knownAssessment),
      pendingRoutineStep: declinePendingRoutineStep(session),
      photosAttached: turnCarriesPhotos(session.userMessage),
      // This is a model-authored scope-policy response, not an ordinary answer.
      // It is the refusal path, so it stays on the workspace chat tier rather
      // than the agent override that governs the turn's own calls — see the rule
      // in agentChatWorkspaceContext.ts. Keep the workspace id so stored
      // credentials and workspace provider preferences still resolve instead of
      // falling back to process-wide env.
      workspaceContext: { workspaceId: session.agent.workspaceId },
      usageContext: this.support.buildChatUsageContext(session, accountId, attemptKey),
      ...(signal ? { signal } : {}),
    }));
  }

  /**
   * Streams the grounded answer: a no-context fallback yielded as one chunk, or the
   * token loop that holds unasserted prose until the first valid sourced assertion,
   * then streams every later token. Yields sanitized body text and returns the
   * presentation computed from the same generation; the host only persists, re-emits
   * any non-streamed remainder, and sources suggestions.
   */
  async *streamAnswer(
    session: PreparedSession,
    query: string,
    userExpectedLocale: string | null | undefined,
    accountId: string | undefined,
    signal?: AbortSignal,
    coverageVerdict?: RetrievalCoverageVerdictSink,
  ): AsyncGenerator<string, TurnStreamResult> {
    const linkGuard = new AnswerLinkGuard();
    const photosAttached = turnCarriesPhotos(session.userMessage);
    let rawAnswer = "";
    let plannedSuggestions: PlannedEnvelopeSuggestion[] = [];
    let metadataPatch: Record<string, unknown> | undefined;
    let replyBlocks: PresentedReplyBlocks | undefined;
    let grounding: GroundingSummary | GroundingVerdict = "no_support";
    let declineReason: TurnDeclineReason | undefined;
    let hasStreamedAnswer = false;
    let streamedAnswer = "";
    let groundingGateWaitMs: number | undefined;
    let coverageHeadMs: number | undefined;

    const evidence = await this.evidenceFor(session);
    if (evidence.resultCount === 0) {
      const zeroEvidenceAssessment = buildDeterministicZeroEvidenceAssessment(this.zeroEvidenceRequestFocus(session, query));
      const zeroEvidenceVerdict = await coverageVerdict?.report({ assessment: zeroEvidenceAssessment });
      // `zeroEvidenceVerdict.decision` may reflect a stored verdict from an earlier
      // attempt at this request message rather than this call's own assessment — see
      // the non-streaming `composeAnswer`'s zero-evidence branch. Rendering and head
      // metrics below still use this fresh `zeroEvidenceAssessment`.
      this.answerMetrics.coverageHeadOutcome(zeroEvidenceAssessment, zeroEvidenceVerdict?.decision);
      if (zeroEvidenceVerdict?.decision === "yield_turn") {
        return this.yieldedStreamResult();
      }
      const review = this.answerReview(session, accountId, zeroEvidenceAssessment);
      const pageContextStream = this.streamAnswerWithPageContext(session, query, accountId, linkGuard, review, signal, zeroEvidenceAssessment);
      let pageContextStep = await pageContextStream.next();
      while (!pageContextStep.done) {
        const cleanChunk = pageContextStep.value;
        if (cleanChunk) {
          streamedAnswer += cleanChunk;
          yield cleanChunk;
          hasStreamedAnswer = true;
        }
        pageContextStep = await pageContextStream.next();
      }
      const pageAnswer = pageContextStep.value;
      const fallbackEnvelope = pageAnswer.kind === "answer" ? pageAnswer.envelope : null;
      if (fallbackEnvelope) {
        rawAnswer = fallbackEnvelope.answer;
      } else {
        const decline = await this.fallbackReplyComposer.composeNoContext(linkGuard.sendsDecline({
          query,
          userExpectedLocale,
          answerInstructionBlock: this.support.buildAnswerInstructionBlock(session),
          steering: steeringForKnownVerdict(session.directiveSteering?.rules ?? [], zeroEvidenceAssessment),
          pendingRoutineStep: declinePendingRoutineStep(session),
          photosAttached,
          workspaceContext: this.support.buildChatWorkspaceContext(session),
          usageContext: this.support.buildChatUsageContext(session, accountId, "stream_grounded_miss"),
          ...(signal ? { signal } : {}),
        }));
        rawAnswer = decline.text;
        declineReason = this.zeroEvidenceDeclineReason(pageAnswer, decline, true, photosAttached);
      }
      plannedSuggestions = fallbackEnvelope?.suggestions ?? [];
      // A decline composed without the envelope carried no plan or grades to resolve.
      if (fallbackEnvelope) {
        metadataPatch = review.resolve(fallbackEnvelope.extras);
        grounding = computeGroundingSummary({ body: fallbackEnvelope.answer, envelope: fallbackEnvelope, contextCount: 0 });
        this.answerMetrics.groundingOutcome(grounding, fallbackEnvelope, true, photosAttached);
      }
    } else {
      const reader = new GroundedAnswerEnvelopeReader();
      const answerText = new StreamedAnswerText(linkGuard.stream());
      const gate = new BoundedGroundingStreamGate({
        contextCount: evidence.resultCount,
        maxRetainedCodePoints: RETRIEVAL_BEHAVIOR.groundingStreamGateMaxRetainedCodePoints,
      });
      // Admitted page evidence (`admitsPageEvidence`) is never gated by citations, being a
      // separate source the page-read gate admitted: once the head resolves, it releases
      // live from that point on, the same as any other immediate-release case below
      // (`releasesImmediately`), regardless of this setting. Workspace default true,
      // agent-overridable (FR-025): with it off, an `answer` commitment against
      // indexed sources streams from its first token instead of holding for one
      // (FR-026). `no_support` / `out_of_scope` bypass the gate on their own via
      // `bypassCitationGate` below, regardless of this setting (FR-027).
      // A turn answering from its page or visitor context is not gated either, as one with
      // nothing recorded is not. One with recorded results alone holds its whole draft, whatever
      // the setting: only the finished envelope shows whether it may ship (#2045).
      const holdsWholeDraft = evidence.basis === "recorded_results";
      const answersUncited = admitsPageEvidence(session.pageReadOutcome) || evidence.basis === "turn_context";
      const citationHoldEnabled = holdsWholeDraft || (session.retrieval.responseSettings?.citationHoldEnabled ?? true);
      const requiresIndexedSourceGate = !answersUncited && citationHoldEnabled;
      let citationGateEngaged = false;
      const gateController = new AbortController();
      const replyTurn = await this.replyBlocks?.forTurn(session);
      const groundedPrompt = evidence.prompt;
      const prompt = this.promptWithConversationContext(groundedPrompt, session, undefined, replyTurn);
      const review = this.answerReview(session, accountId);
      const headReader = new GroundedAnswerHeadReader();
      const composeStartedAt = performance.now();
      let bypassCitationGate = false;
      let yieldedTurn = false;
      // Retained so a later decline (gate-bound, unsupported draft) can render its
      // coverage-gated steering against the verdict already reported to the sink,
      // rather than re-deriving it or rendering the conditional phrasing a decline
      // model — never asked to emit a verdict — cannot evaluate. This is always the
      // fresh head, not necessarily what the engine acted on: `report()`'s wrapper
      // (`AnswerCoverageHeadRecorder`) can hand the engine a stored verdict from an
      // earlier attempt at this same request message instead of this one, but the
      // skill's own rendering and head metrics stay on the attempt actually running.
      let headAssessment: AnswerCoverageAssessment | undefined;
      const candidateStream = this.chatGateway.streamAnswer(linkGuard.sendsAnswer({
        query,
        history: session.history,
        systemPrompt: prompt.systemPrompt,
        reusableInputBoundary: prompt.reusableInputBoundary,
        prompt: prompt.prompt,
        workspaceContext: this.support.buildChatWorkspaceContext(session),
        usageContext: this.support.buildChatUsageContext(session, accountId, "stream_grounded"),
        generation: { responseFormat: prompt.responseFormat },
        signal: combineAbortSignals(signal, gateController.signal),
      }));
      let gateBound = false;
      for await (const text of candidateStream) {
        if (signal?.aborted) {
          throw signal.reason ?? new Error("chat_turn_aborted");
        }
        if (!text) {
          continue;
        }
        // The head is read from the same raw chunks as the answer field, but
        // nothing derived from them reaches the gate or the client until it
        // resolves (FR-003) — parsed, or invalid the moment `answer` opens early.
        headReader.push(text);
        const parsedText = reader.push(text);
        if (headReader.current.kind === "pending") {
          continue;
        }
        if (coverageHeadMs === undefined) {
          coverageHeadMs = performance.now() - composeStartedAt;
          const headStatus = headReader.current;
          const assessment = headStatus.kind === "parsed"
            ? buildAnswerCoverageAssessmentFromHead(headStatus.head)
            : buildInvalidHeadAssessment();
          headAssessment = assessment;
          const verdict = await coverageVerdict?.report({ assessment });
          // The sink's own work (routine ranked activation) can outlast the client:
          // a turn signal that aborted while `report()` was pending must end the
          // turn here, before any text from this chunk's already-decoded body is
          // released and before the verdict is acted on again (#1260 review F10a).
          if (signal?.aborted) {
            throw signal.reason ?? new Error("chat_turn_aborted");
          }
          this.answerMetrics.coverageHeadOutcome(assessment, verdict?.decision);
          if (verdict?.decision === "yield_turn") {
            yieldedTurn = true;
            gateController.abort(new CoverageVerdictYieldedError());
            break;
          }
          // A decline commitment streams from its own text; the citation gate
          // exists only to hold an `answer` commitment until it earns one (FR-027).
          bypassCitationGate = headStatus.kind === "parsed" && headStatus.head.outcome !== "answer";
        }
        const appliesCitationGate = requiresIndexedSourceGate && !bypassCitationGate;
        if (appliesCitationGate) {
          citationGateEngaged = true;
        }
        const decision = appliesCitationGate
          ? gate.push(parsedText)
          : undefined;
        if (decision?.kind === "bound") {
          gateBound = true;
          gateController.abort(new GroundingStreamGateBoundError());
          break;
        }
        if (holdsWholeDraft) {
          continue;
        }
        // Released immediately when the head's own outcome bypassed the gate
        // (FR-027), when the answer rests on page or visitor context (never
        // gated by citations at all, see above), or when the citation hold is off
        // for a non-captured answer (FR-026).
        const releasesImmediately = bypassCitationGate || answersUncited || !citationHoldEnabled;
        const releaseText = releasesImmediately
          ? parsedText
          : (decision?.kind === "release" ? decision.text : "");
        const cleanChunk = review.release(answerText.push(releaseText), () => reader.fieldsBeforeAnswer());
        if (cleanChunk) {
          streamedAnswer += cleanChunk;
          yield cleanChunk;
          hasStreamedAnswer = true;
        }
      }

      // Reported only when the gate actually ran this turn (FR-026); a bypassed or
      // hold-off turn never engaged it, and 0ms-from-never-engaging would read as a
      // gate that opened instantly rather than one that never applied.
      groundingGateWaitMs = citationGateEngaged ? gate.waitDurationMs : undefined;
      if (signal?.aborted) {
        throw signal.reason ?? new Error("chat_turn_aborted");
      }
      if (yieldedTurn) {
        return this.yieldedStreamResult(coverageHeadMs);
      }
      if (gateBound) {
        const decline = await this.composeFocusedDecline(
          session,
          query,
          userExpectedLocale,
          accountId,
          "stream_grounding_gate_bound",
          headAssessment ?? buildInvalidHeadAssessment(),
          linkGuard,
          signal,
        );
        if (signal?.aborted) {
          throw signal.reason ?? new Error("chat_turn_aborted");
        }
        // Recorded once the decline is composed so the counter carries the same
        // classification the persisted turn outcome does.
        this.answerMetrics.groundingGateBound(decline.declineReason, photosAttached);
        const guardedDecline = this.guardLinks(
          linkGuard,
          this.chatAnswerPresenter.presentRetrievalDeclineAnswer(decline.text, decline.declineReason),
          true,
        );
        return {
          finalPresentation: guardedDecline.presented,
          suggestions: { mode: "assistant", planned: [] },
          hasStreamedAnswer: false,
          streamedAnswer: "",
          deliveryMode: "bounded_decline",
          // A bound decision only ever comes from an engaged gate, so its wait is always a
          // real measurement, never the "never ran" case.
          ...measuredTraceMetrics({
            groundingGateWaitMs: gate.waitDurationMs,
            coverageHeadMs,
            unwrappedLinkCount: unwrappedLinkCount(guardedDecline.unwrapped),
          }),
        };
      }

      // Text still held behind a `[[` that never became anchor syntax, or a `[` that never became a link.
      const heldTail = review.release(answerText.flush(), () => reader.fieldsBeforeAnswer());
      if (heldTail) {
        streamedAnswer += heldTail;
        yield heldTail;
        hasStreamedAnswer = true;
      }
      // The head this turn acted on stands even when the tail after it did not parse, and through a regeneration.
      const finalized = await review.settle(headReader.completedWithHead(reader.finalize()), (draft) => draft.fullAnswer, async (revision) =>
        finalizedEnvelope(await this.generateGroundedAnswerEnvelope({
          session, query, prompt: groundedPrompt, accountId, attemptKey: "stream_grounded_revision", linkGuard, signal, replyTurn, revision,
        })), signal);
      // The cap governs in-flight streaming only. On natural completion without
      // opening or bounding, the computed #860 verdict and draft suppression below
      // remain final authority, preserving pre-#859 delivery behavior.
      gate.finish();
      groundingGateWaitMs = citationGateEngaged ? gate.waitDurationMs : undefined;
      plannedSuggestions = finalized.suggestions;
      rawAnswer = finalized.fullAnswer;
      const blankDecline = blankDeclineCommitment(finalized, rawAnswer);
      if (!rawAnswer.trim() && !blankDecline && !holdsWholeDraft) {
        throw new BlankChatAnswerError();
      }
      const summary = computeGroundingSummary({
        body: rawAnswer,
        envelope: finalized,
        contextCount: evidence.resultCount,
      });
      if (blankDecline) {
        const decline = await this.composeFocusedDecline(
          session,
          query,
          userExpectedLocale,
          accountId,
          "stream_blank_decline",
          headAssessment ?? buildInvalidHeadAssessment(),
          linkGuard,
          signal,
        );
        if (signal?.aborted) {
          throw signal.reason ?? new Error("chat_turn_aborted");
        }
        declineReason = blankDeclineReason(blankDecline, decline);
        this.answerMetrics.blankDecline(blankDecline, declineReason, true, photosAttached);
        rawAnswer = decline.text;
        grounding = "no_support";
        plannedSuggestions = [];
      } else if (!review.offeredText && shouldSuppressUnsupportedDraft(session, finalized, summary, evidence)) {
        const decline = await this.composeFocusedDecline(
          session,
          query,
          userExpectedLocale,
          accountId,
          "stream_unsupported_answer",
          headAssessment ?? buildInvalidHeadAssessment(),
          linkGuard,
          signal,
        );
        if (signal?.aborted) {
          throw signal.reason ?? new Error("chat_turn_aborted");
        }
        this.answerMetrics.unsupportedAnswerDecline(decline.declineReason, true, photosAttached);
        rawAnswer = decline.text;
        declineReason = decline.declineReason;
        grounding = "no_support";
        plannedSuggestions = [];
      } else {
        // Resolved only for the answer that ships: a replaced draft's plan and grades
        // describe text the visitor never sees.
        metadataPatch = review.resolve(finalized.extras);
        replyBlocks = replyTurn?.build(finalized);
        grounding = summary;
        this.answerMetrics.groundingOutcome(summary, finalized, true, photosAttached);
      }
    }

    // Present the same generated body from its computed assertion verdict. Suggestions
    // stay assistant-sourced; there is no semantic reconciliation generation here.
    const guarded = this.guardLinks(linkGuard, await this.chatAnswerPresenter.presentWithoutSuggestions(
      session,
      documentAnchorsOnly(rawAnswer, evidence),
      query,
      userExpectedLocale,
      { grounding, ...(declineReason ? { declineReason } : {}) },
    ), true);
    const presentation = guarded.presented;
    this.recordSuggestionGeneratorRun(session, declineReason !== undefined);
    return {
      finalPresentation: {
        ...presentation,
        ...(metadataPatch
          ? { metadata: { ...presentation.metadata, ...metadataPatch } }
          : {}),
        ...(replyBlocks ? { replyBlocks } : {}),
      },
      suggestions: { mode: "assistant", planned: plannedSuggestions },
      hasStreamedAnswer,
      streamedAnswer,
      deliveryMode: hasStreamedAnswer ? "live" : "committed",
      ...measuredTraceMetrics({ groundingGateWaitMs, coverageHeadMs, unwrappedLinkCount: unwrappedLinkCount(guarded.unwrapped) }),
    };
  }
}

/**
 * Registers retrieval as a terminal `TurnSkill`. It `selects` only `RETRIEVAL`
 * turns and renders through its own `RetrievalAnswerComposer`. The generic turn
 * machinery never references it.
 */
export const createRetrievalTurnSkill = (composer: RetrievalAnswerComposer): TurnSkill => ({
  definition: { name: RETRIEVAL_TURN_SKILL, outcomeKinds: [RETRIEVAL_OUTCOME_KIND] },
  selects: (session) => session.turnRoute === CHAT_TURN_ROUTE.RETRIEVAL,
  dispatch: (session) => buildRetrievalTurnOutcome(session),
  renderer: {
    supports: (outcome) => outcome.kind === RETRIEVAL_OUTCOME_KIND,
    render: (_outcome, ctx: TurnRenderContext) =>
      composer.composeAnswer(
        ctx.session,
        ctx.query,
        ctx.userExpectedLocale,
        ctx.accountId,
        ctx.coverageVerdict,
        ctx.signal,
      ),
    stream: (_outcome, ctx: TurnRenderContext) =>
      composer.streamAnswer(ctx.session, ctx.query, ctx.userExpectedLocale, ctx.accountId, ctx.signal, ctx.coverageVerdict),
  },
});
