import { type Clock, formatIsoDate, systemClock } from "../../../shared/domain/clock.js";
import { CandidatePreparationService } from "./candidatePreparationService.js";
import { buildAppliedConstraintForRule, MetadataRuleScoringService } from "./metadataRuleScoringService.js";
import { RETRIEVAL_BEHAVIOR } from "../../../shared/domain/behaviorConfig.js";
import {
  mergeTemporalCandidates,
  temporalCandidatePlacement,
  toTemporalCandidate,
} from "./temporal/temporalCandidateMergeService.js";
import { applyUpcomingEventBoost } from "./temporal/upcomingBoostService.js";
import {
  runTimeZone,
  type CandidatePreparationStage as CandidatePreparationStageContract,
  type CandidatePreparationStageResult,
  type CandidateRetrievalStageResult,
} from "./retrievalPipelineStages.js";
import type { RetrievedCandidate, TriggerBackoffDecision } from "../domain/retrievalPipelineTypes.js";
import { isSomeTermsLexicalMatch, type RetrievedChunk } from "../domain/vectorSearch.js";
import type { RetrievalMetadataRule } from "../../settings/contracts/retrieval.js";
import { prefersLexicalMatches } from "./retrievalShapeResolver.js";
import {
  getCandidateFusedScore,
  hasUsefulCandidateEvidence,
  holdsPrimaryEvidence,
} from "./candidateScoring.js";
import { keepWithinReach, semanticBestOf } from "../domain/answerCandidatePool.js";
import { isVisitorQuestionBest, joinVisitorQuestionBest } from "./visitorQuestionHits.js";

export class CandidatePreparationStageService implements CandidatePreparationStageContract {
  constructor(
    private readonly candidatePreparationService: CandidatePreparationService,
    private readonly metadataRuleScoringService: MetadataRuleScoringService,
    private readonly clock: Clock = systemClock,
  ) {}

  async execute(input: CandidateRetrievalStageResult): Promise<CandidatePreparationStageResult> {
    const preparedCandidates = this.candidatePreparationService.prepare({
      original: input.originalContexts,
      rewritten: input.rewrittenContexts,
      lexical: input.lexicalContexts,
    });
    const documentScope = input.request.documentScope;
    const normalizedCandidates = documentScope && documentScope.length > 0
      ? preparedCandidates.filter((candidate) => new Set(documentScope).has(candidate.documentId))
      : preparedCandidates;
    const minimumUsefulCandidateCount = RETRIEVAL_BEHAVIOR.hybrid.minimumUsefulCandidateCount;
    // One "today" for the turn, in its zone: the `today()` rule token and the upcoming boost.
    const today = formatIsoDate(this.clock(), runTimeZone(input.request));
    const alwaysOnRules = (input.settings.metadataRules ?? []).filter(
      (rule) => rule.enabled && rule.triggerMode !== "match_turn",
    );
    const matchedTriggeredRules = (input.settings.metadataRules ?? []).filter(
      (rule) => rule.enabled && rule.triggerMode === "match_turn" && input.triggerAnalysis.matchedRuleIds.includes(rule.id),
    );
    const matchedTriggerBoostRules = matchedTriggeredRules.filter((rule) => rule.effect !== "filter");
    const matchedHardFilterRules = matchedTriggeredRules.filter((rule) => rule.effect === "filter");
    const triggerStrengthByRuleId = new Map(
      input.triggerAnalysis.consideredRules.map((rule) => [rule.ruleId, rule.matchStrength]),
    );
    const evaluateRules = (activeHardFilterRules: typeof matchedHardFilterRules) =>
      this.metadataRuleScoringService.apply({
        candidates: normalizedCandidates,
        metadataRules: [...alwaysOnRules, ...matchedTriggerBoostRules, ...activeHardFilterRules],
        today,
      });
    const normalizedUsefulCandidateCount = normalizedCandidates.filter(hasUsefulCandidateEvidence).length;
    const usefulCandidateCount = (candidates: RetrievedCandidate[]): number =>
      candidates.filter(hasUsefulCandidateEvidence).length;
    const classifyBackoffReason = (candidates: RetrievedCandidate[]): TriggerBackoffDecision["reason"] | undefined => {
      if (matchedHardFilterRules.length === 0) {
        return undefined;
      }
      // A filter that leaves only some-terms lexical hits has emptied the turn's evidence.
      if (!candidates.some(holdsPrimaryEvidence)) {
        return "empty_filtered_candidates";
      }
      if (
        usefulCandidateCount(candidates) < minimumUsefulCandidateCount &&
        normalizedUsefulCandidateCount >= minimumUsefulCandidateCount
      ) {
        return "weak_filtered_support";
      }
      return undefined;
    };

    const prioritizedHardFilterRules = [...matchedHardFilterRules].sort((left, right) => {
      const leftStrength = triggerStrengthByRuleId.get(left.id) ?? 1;
      const rightStrength = triggerStrengthByRuleId.get(right.id) ?? 1;
      return leftStrength - rightStrength;
    });

    let retainedHardFilterRules = [...matchedHardFilterRules];
    let selectedCandidates = evaluateRules(retainedHardFilterRules);
    const triggerBackoffReason = classifyBackoffReason(selectedCandidates.candidates);
    const relaxedRuleIds: string[] = [];

    if (triggerBackoffReason) {
      while (classifyBackoffReason(selectedCandidates.candidates)) {
        const relaxationOptions = prioritizedHardFilterRules
          .filter((rule) => retainedHardFilterRules.some((candidateRule) => candidateRule.id === rule.id))
          .map((rule) => {
            const remainingHardFilterRules = retainedHardFilterRules.filter((candidateRule) => candidateRule.id !== rule.id);
            const evaluation = evaluateRules(remainingHardFilterRules);

            return {
              rule,
              remainingHardFilterRules,
              evaluation,
              candidateCount: usefulCandidateCount(evaluation.candidates),
              resolved: !classifyBackoffReason(evaluation.candidates),
              matchStrength: triggerStrengthByRuleId.get(rule.id) ?? 1,
            };
          })
          .filter((option) => option.candidateCount > usefulCandidateCount(selectedCandidates.candidates))
          .sort((left, right) => {
            if (left.resolved !== right.resolved) {
              return left.resolved ? -1 : 1;
            }
            if (left.candidateCount !== right.candidateCount) {
              return right.candidateCount - left.candidateCount;
            }
            if (left.matchStrength !== right.matchStrength) {
              return left.matchStrength - right.matchStrength;
            }
            return left.rule.id.localeCompare(right.rule.id);
          });
        const selectedRelaxation = relaxationOptions[0];
        if (!selectedRelaxation) {
          break;
        }

        retainedHardFilterRules = selectedRelaxation.remainingHardFilterRules;
        relaxedRuleIds.push(selectedRelaxation.rule.id);
        selectedCandidates = selectedRelaxation.evaluation;
      }
    }

    const relaxedRuleIdSet = new Set(relaxedRuleIds);
    const relaxedConstraints = matchedTriggeredRules
      .filter((rule) => relaxedRuleIdSet.has(rule.id))
      .map((rule) => buildAppliedConstraintForRule(rule, "relaxed"));
    const boostedCandidates = applyUpcomingEventBoost({
      candidates: selectedCandidates.candidates,
      enabled: (input.settings.temporalBoostUpcomingEnabled ?? true)
        && ((input.temporalQueryMode ?? "none") !== "none" || input.temporalDateRange !== undefined),
      today,
      dateRange: input.temporalDateRange,
    });
    const orderedCandidates = this.applyResolvedCandidateOrdering(input, boostedCandidates);
    // Temporal candidates meet the same document scope and metadata rules as every ranked
    // candidate before they are merged or composed. The rules are applied here, not in the
    // lookup query: which match_turn rules hold is decided by trigger analysis and backoff,
    // after the lookup has already run.
    const lookupScope = {
      documentScope,
      metadataRules: [...alwaysOnRules, ...matchedTriggerBoostRules, ...retainedHardFilterRules],
      today,
    };
    const temporalCandidates = this.scopeLookupHits(input.temporalContexts ?? [], lookupScope);
    const requestedRangeLookup = input.temporalLookupRanking !== undefined;
    const temporallyMergedCandidates = mergeTemporalCandidates({
      placement: (input.settings.temporalStructuredLookupEnabled ?? true)
        ? temporalCandidatePlacement({ mode: input.temporalQueryMode ?? "none", requestedRangeLookup })
        : "none",
      temporalCandidates,
      rankedCandidates: orderedCandidates,
    });
    // The visitor's own words were searched beside a rewrite about an earlier subject. Their
    // closest hits meet the same scope and rules, and join the final order without having
    // taken part in ranking, boosting, or rule backoff.
    const candidatesWithVisitorQuestion = joinVisitorQuestionBest(
      temporallyMergedCandidates,
      this.scopeLookupHits(input.visitorQuestionContexts ?? [], lookupScope),
      RETRIEVAL_BEHAVIOR.hybrid.visitorQuestionBestKeptInAnswer,
    );
    // Those hits, and, in a lexical-preferred shape that ranks its term hits first, the
    // question's closest semantic matches, are kept within the answer pool on the final order.
    // Context selection then reserves their room in the prompt.
    const semanticBest = keepWithinReach(candidatesWithVisitorQuestion, {
      kept: [
        ...(prefersLexicalMatches(input.shapeSelection?.resolvedRun)
          ? semanticBestOf(candidatesWithVisitorQuestion, RETRIEVAL_BEHAVIOR.hybrid.semanticBestKeptInAnswer)
          : []),
        ...candidatesWithVisitorQuestion.filter(isVisitorQuestionBest),
      ],
      within: RETRIEVAL_BEHAVIOR.finalContextTopK,
    });
    // Some-terms lexical hits corroborate other evidence. A turn that found nothing else
    // keeps none of them, so it reaches the answer as a turn with no evidence.
    const supportedCandidates = semanticBest.candidates.some(holdsPrimaryEvidence)
      || (requestedRangeLookup && temporalCandidates.length > 0)
      ? semanticBest.candidates
      : [];
    const mergedCandidates = supportedCandidates.slice(0, RETRIEVAL_BEHAVIOR.hybrid.mergedCandidateCap);
    const triggerBackoffApplied = relaxedRuleIds.length > 0;

    return {
      ...input,
      normalizedCandidates,
      mergedCandidates,
      scoredCandidates: mergedCandidates,
      semanticBestLiftedCount: semanticBest.liftedCount,
      ...(requestedRangeLookup ? { rangeCandidates: temporalCandidates.map(toTemporalCandidate) } : {}),
      appliedConstraints: triggerBackoffApplied
        ? [...selectedCandidates.appliedRules, ...relaxedConstraints]
        : selectedCandidates.appliedRules,
      candidateFallbackApplied: input.vectorFallbackApplied || triggerBackoffApplied,
      triggerBackoff: {
        applied: triggerBackoffApplied,
        reason: triggerBackoffApplied ? triggerBackoffReason : undefined,
        relaxedRuleIds,
        restoredCandidateCount: triggerBackoffApplied ? usefulCandidateCount(selectedCandidates.candidates) : undefined,
      },
    };
  }

  private scopeLookupHits(
    hits: RetrievedChunk[],
    scope: { documentScope?: string[]; metadataRules: RetrievalMetadataRule[]; today: string },
  ): RetrievedChunk[] {
    const scopedDocuments = scope.documentScope && scope.documentScope.length > 0
      ? new Set(scope.documentScope)
      : undefined;
    const inScope = scopedDocuments
      ? hits.filter((chunk) => scopedDocuments.has(chunk.documentId))
      : hits;
    if (scope.metadataRules.length === 0) {
      return inScope;
    }
    const passing = new Set(
      this.metadataRuleScoringService
        .apply({ candidates: inScope.map(toTemporalCandidate), metadataRules: scope.metadataRules, today: scope.today })
        .candidates.map((candidate) => candidate.chunkId),
    );
    return inScope.filter((chunk) => passing.has(chunk.chunkId));
  }

  private applyResolvedCandidateOrdering(
    input: CandidateRetrievalStageResult,
    candidates: RetrievedCandidate[],
  ): RetrievedCandidate[] {
    if (!prefersLexicalMatches(input.shapeSelection?.resolvedRun)) {
      return candidates;
    }

    // The preference is for chunks that hold the looked-up term; a partial match does not.
    const preferredLexicalScore = (candidate: RetrievedCandidate): number =>
      isSomeTermsLexicalMatch(candidate) ? 0 : candidate.lexicalScore;
    return [...candidates].sort((left, right) => {
      const leftHasLexical = preferredLexicalScore(left) > 0 ? 1 : 0;
      const rightHasLexical = preferredLexicalScore(right) > 0 ? 1 : 0;
      if (leftHasLexical !== rightHasLexical) {
        return rightHasLexical - leftHasLexical;
      }
      if (preferredLexicalScore(left) !== preferredLexicalScore(right)) {
        return preferredLexicalScore(right) - preferredLexicalScore(left);
      }
      return getCandidateFusedScore(right) - getCandidateFusedScore(left);
    });
  }
}
