import { z } from "zod";
import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import {
  AUDIENCE_PULSE_ANSWER_STATUSES,
  AUDIENCE_PULSE_EVIDENCE_EXCERPT_MAX_CHARACTERS,
  AUDIENCE_PULSE_ROUTINE_LIMIT,
  AUDIENCE_PULSE_ROUTINE_STEP_LIMIT,
  audiencePulseEvidenceAnchorRequestSchema,
  audiencePulseRoutineParamsSchema,
  audiencePulseRoutineStoppedRunsQuerySchema,
  audiencePulseRoutineCountsSchema,
  audiencePulseRoutineSchema,
  audiencePulseRoutineStepSchema,
  audiencePulseRoutinesSectionSchema,
  audiencePulseTopicDraftRequestSchema,
  audiencePulseTopicParamsSchema,
  audiencePulseTopicQuestionsParamsSchema,
  audiencePulseTopicQuestionsQuerySchema,
} from "../../../../modules/audiencePulse/contracts.js";
import type { OpenApiSchemaCatalog } from "../openApiRegistry.js";

export const registerAudiencePulseSchemas = (registry: OpenAPIRegistry, schemas: OpenApiSchemaCatalog) => {
  const AudiencePulseGroundingSchema = registry.register("AudiencePulseGrounding", z.object({
    grounded: z.number().int().min(0),
    degraded: z.number().int().min(0),
    noSupport: z.number().int().min(0),
    unknown: z.number().int().min(0),
    contentGapEligible: z.number().int().min(0),
  }));
  const AudiencePulseTopicTransitionSchema = registry.register("AudiencePulseTopicTransition", z.object({
    kind: z.enum(["survived", "split", "merged", "emerged", "dissolved"]),
    parentTopicIds: z.array(z.string()),
    viaCentroidFallback: z.boolean(),
    membershipOverlap: z.union([z.number().min(0).max(1), z.null()]),
  }));
  const AudiencePulseCoverageSchema = registry.register("AudiencePulseCoverage", z.object({
    populationSize: z.number().int().min(0),
    sampleSize: z.number().int().min(0),
    sampled: z.boolean(),
    // How many of populationSize had a current, embedded facet the census could cluster.
    // Zero means topic analysis has not run over this window yet, which is a different
    // statement from a computed window that found no recurring pattern.
    facetReadyQuestionCount: z.number().int().min(0),
  }));
  const AudiencePulseWeeklyVolumeSchema = registry.register("AudiencePulseWeeklyVolume", z.object({
    weekStart: z.string().datetime(),
    visitorQuestionCount: z.number().int().min(0),
    conversationCount: z.number().int().min(0),
  }));
  const AnswerCoverageSchema = registry.register("AnswerCoverage", z.object({
    availability: z.enum(["assessed", "not_recorded", "failed", "invalid"]),
    coverage: z.enum(["answered", "partial", "unanswered", "unclear"]).optional(),
    reason: z.enum(["sufficient_evidence", "insufficient_evidence", "conflicting_evidence", "ambiguous_request", "intentional_scope_boundary"]).optional(),
  }).openapi({ description: "Recorded semantic coverage. Unresolved request text is intentionally excluded from Pulse." }));
  const AudiencePulseSemanticCoverageSchema = registry.register("AudiencePulseSemanticCoverage", z.object({
    answered: z.number().int().min(0), partial: z.number().int().min(0), unanswered: z.number().int().min(0), unclear: z.number().int().min(0),
    unassessed: z.number().int().min(0), legacy: z.number().int().min(0), reasons: z.record(z.string(), z.number().int().min(0)),
  }));
  const AudiencePulseAnswerStatusSchema = registry.register("AudiencePulseAnswerStatus", z.enum(AUDIENCE_PULSE_ANSWER_STATUSES).openapi({
    description: "What happened to a visitor question. `out_of_scope` is a partly answered or unanswered verdict with the intentional scope boundary reason; a question with no assessment record reads from its retrieval content-gap grounding.",
  }));
  const AudiencePulseAnswerSummarySchema = registry.register("AudiencePulseAnswerSummary", z.object({
    answered: z.number().int().min(0),
    partial: z.number().int().min(0),
    unanswered: z.number().int().min(0),
    unclear: z.number().int().min(0),
    outOfScope: z.number().int().min(0),
    notAssessed: z.number().int().min(0),
  }).openapi({ description: "Every topic member counted by its answer status." }));
  const AudiencePulseEvidenceSchema = registry.register("AudiencePulseEvidence", z.object({
    reference: z.string(),
    conversationId: z.string().uuid(),
    messageId: z.string().uuid(),
    question: z.string().max(AUDIENCE_PULSE_EVIDENCE_EXCERPT_MAX_CHARACTERS).openapi({
      description: "The words the visitor typed. For a message with photos, never the readings of them; empty when they sent photos alone.",
    }),
    questionPhotoCount: z.number().int().min(0).openapi({ description: "The photos the question's message carried; 0 when it carried none." }),
    occurrenceCount: z.number().int().min(1),
    answerCoverage: AnswerCoverageSchema.optional(),
    // Absent only for an example from a report saved before answer coverage was recorded.
    answerStatus: AudiencePulseAnswerStatusSchema.optional(),
    contentGapEligible: z.boolean().optional().openapi({
      description: "Whether the example counts under \"No answer in your content\" rather than \"Partly answered or unclear\". Present with `answerStatus`.",
    }),
  }));
  const AudiencePulseTopicQuestionSchema = registry.register("AudiencePulseTopicQuestion", z.object({
    conversationId: z.string().uuid(),
    messageId: z.string().uuid(),
    question: z.string().max(AUDIENCE_PULSE_EVIDENCE_EXCERPT_MAX_CHARACTERS).openapi({
      description: "The words the visitor typed. For a message with photos, never the readings of them; empty when they sent photos alone.",
    }),
    questionPhotoCount: z.number().int().min(0).openapi({ description: "The photos the question's message carried; 0 when it carried none." }),
    askedAt: z.string().datetime(),
    answerStatus: AudiencePulseAnswerStatusSchema,
    contentGapEligible: z.boolean().openapi({
      description: "Whether the question counts under \"No answer in your content\" rather than \"Partly answered or unclear\".",
    }),
  }));
  const AudiencePulseTopicQuestionPageSchema = registry.register("AudiencePulseTopicQuestionPage", z.object({
    questions: z.array(AudiencePulseTopicQuestionSchema).openapi({
      description: "The topic's questions on this page, the newest first. A question its conversation no longer shows to a report is left out, so a page can hold fewer than `limit`, or none.",
    }),
    total: z.number().int().min(0).openapi({
      description: "The topic's members in the census run the saved report renders. A deleted question leaves the topic; one left out of a page still counts.",
    }),
    nextOffset: z.union([z.number().int().min(0), z.null()]).openapi({
      description: "The `offset` of the next page, past every member this page covered; null after the last member.",
    }),
  }));
  const AudiencePulseEvidenceAnchorRequestSchema = registry.register(
    "AudiencePulseEvidenceAnchorRequest",
    audiencePulseEvidenceAnchorRequestSchema,
  );
  const AudiencePulseEvidenceAnchorSourceSchema = registry.register("AudiencePulseEvidenceAnchorSource", z.object({
    messageId: z.string().uuid(),
    role: z.literal("user"),
    source: z.literal("customer"),
    content: z.string().max(AUDIENCE_PULSE_EVIDENCE_EXCERPT_MAX_CHARACTERS).openapi({
      description: "The words the visitor typed. For a message with photos, never the readings of them; empty when they sent photos alone.",
    }),
    photoCount: z.number().int().min(0).openapi({ description: "The photos the message carried; 0 when it carried none." }),
    createdAt: z.string().datetime(),
  }));
  const AudiencePulseEvidenceAnchorNextAssistantSchema = registry.register("AudiencePulseEvidenceAnchorNextAssistant", z.object({
    messageId: z.string().uuid(),
    role: z.literal("assistant"),
    source: z.enum(["customer", "ai_agent", "human_agent", "human_agent_on_behalf_of_ai_agent", "system"]),
    content: z.string().max(AUDIENCE_PULSE_EVIDENCE_EXCERPT_MAX_CHARACTERS),
    createdAt: z.string().datetime(),
  }));
  const AudiencePulseEvidenceAnchorResponseSchema = registry.register("AudiencePulseEvidenceAnchorResponse", z.object({
    conversationId: z.string().uuid(),
    source: AudiencePulseEvidenceAnchorSourceSchema,
    // A nullable registered component otherwise emits a contradictory allOf in OpenAPI 3.1.
    nextAssistant: z.union([AudiencePulseEvidenceAnchorNextAssistantSchema, z.null()]),
  }));
  const AudiencePulseThemeSchema = registry.register("AudiencePulseTheme", z.object({
    id: z.string(),
    title: z.string(),
    description: z.string(),
    memberCount: z.number().int().min(0),
    previousMemberCount: z.number().int().min(0).nullable(),
    previousShare: z.number().min(0).max(1).nullable(),
    // Registered components need an explicit union here; `.nullable()` emits an
    // allOf whose null branch is not represented correctly by SDK generators.
    transition: z.union([AudiencePulseTopicTransitionSchema, z.null()]),
    share: z.number().min(0).max(1),
    distinctQuestionCount: z.number().int().min(0),
    weeklyPulse: z.array(z.object({ weekStart: z.string().datetime(), count: z.number().int().min(0) })),
    grounding: AudiencePulseGroundingSchema,
    coverage: AudiencePulseSemanticCoverageSchema.optional(),
    answers: AudiencePulseAnswerSummarySchema,
    evidence: z.array(AudiencePulseEvidenceSchema),
  }));
  const AudiencePulseTopicDraftSchema = registry.register("AudiencePulseTopicDraft", z.object({
    documentId: z.string().uuid(),
    createdAt: z.string().datetime(),
  }).openapi({ description: "A document drafted from the topic. It disappears with the document." }));
  const AudiencePulseContentGapSchema = registry.register("AudiencePulseContentGap", z.object({
    themeId: z.string(),
    eligibleEvidenceCount: z.number().int().min(0),
    distinctConversationCount: z.number().int().min(0),
    dismissedAt: z.union([z.string().datetime(), z.null()]).openapi({
      description: "When an operator marked the topic \"not for us\", read at request time. A dismissal changes no count; null while the topic is in the queue.",
    }),
    latestDraft: z.union([AudiencePulseTopicDraftSchema, z.null()]).openapi({
      description: "The newest document drafted from the topic that still exists, read at request time.",
    }),
  }));
  const AudiencePulseAnswerTallySchema = registry.register("AudiencePulseAnswerTally", z.object({
    questionCount: z.number().int().min(0),
    answers: AudiencePulseAnswerSummarySchema,
    contentGapEligibleCount: z.number().int().min(0),
  }));
  const AudiencePulseReportTotalsSchema = registry.register("AudiencePulseReportTotals", z.object({
    questionCount: z.number().int().min(0).openapi({ description: "Every eligible question in the period; equals coverage.populationSize." }),
    conversationCount: z.number().int().min(0).openapi({ description: "Distinct conversations with at least one eligible question." }),
    answers: AudiencePulseAnswerSummarySchema,
    contentGapEligibleCount: z.number().int().min(0).openapi({ description: "Questions with no answer in the workspace's content." }),
    unclassified: AudiencePulseAnswerTallySchema.openapi({
      description: "The questions no topic claimed. With every topic's own counts, they make up the totals.",
    }),
  }));
  const notAssessedCount = z.number().int().min(0).optional().openapi({
    description: "Questions whose answer was not assessed; the answered and no-answer rates are taken over the rest. Absent from a report saved before it existed.",
  });
  const periodTotals = {
    questionCount: z.number().int().min(0),
    conversationCount: z.number().int().min(0),
    answeredCount: z.number().int().min(0),
    contentGapEligibleCount: z.number().int().min(0),
    notAssessedCount,
  };
  const AudiencePulseDailyVolumeSchema = registry.register("AudiencePulseDailyVolume", z.object({
    day: z.string().date().openapi({ description: "A UTC calendar day." }),
    ...periodTotals,
  }));
  const AudiencePulsePreviousPeriodSchema = registry.register("AudiencePulsePreviousPeriod", z.object({
    period: z.object({ start: z.string().datetime(), end: z.string().datetime() }),
    ...periodTotals,
  }).openapi({ description: "The 30 days immediately before the report's period, counted by the same rule." }));
  const AudiencePulseChannelVolumeSchema = registry.register("AudiencePulseChannelVolume", z.object({
    channel: z.union([z.string(), z.null()]).openapi({ description: "The conversation's source channel; null when it records none." }),
    questionCount: z.number().int().min(0),
    answeredCount: z.number().int().min(0),
    contentGapEligibleCount: z.number().int().min(0),
    notAssessedCount,
  }));
  const AudiencePulseTopicDraftLinkRequestSchema = registry.register(
    "AudiencePulseTopicDraftLinkRequest",
    audiencePulseTopicDraftRequestSchema,
  );
  const AudiencePulseDissolvedTopicSchema = registry.register("AudiencePulseDissolvedTopic", z.object({
    id: z.string(),
    title: z.string(),
  }));
  const AudiencePulseRecommendationSchema = registry.register("AudiencePulseRecommendation", z.object({
    id: z.string(),
    themeId: z.string(),
    title: z.string(),
    rationale: z.string(),
    questions: z.array(z.string()),
    evidenceReferences: z.array(z.string()),
    startDraft: z.object({ title: z.string(), questions: z.array(z.string()) }),
  }));
  // The domain schemas, each part registered once so the section refers to them rather than inlining four copies.
  const AudiencePulseRoutineCountsSchema = registry.register("AudiencePulseRoutineCounts", audiencePulseRoutineCountsSchema);
  const AudiencePulseRoutineStepSchema = registry.register("AudiencePulseRoutineStep", audiencePulseRoutineStepSchema.openapi({
    description: "A step of the routine's current version, or a former step runs still reached. Every run reached the step its version starts on, and a dropped or stuck run that never moved stopped there. Consent checks count under the step they guard; endings are not steps.",
  }));
  const AudiencePulseRoutineSchema = registry.register("AudiencePulseRoutine", audiencePulseRoutineSchema.extend({
    counts: AudiencePulseRoutineCountsSchema,
    previous: z.union([AudiencePulseRoutineCountsSchema, z.null()]),
    steps: z.array(AudiencePulseRoutineStepSchema).max(AUDIENCE_PULSE_ROUTINE_STEP_LIMIT),
  }));
  const AudiencePulseRoutinesSectionSchema = registry.register("AudiencePulseRoutinesSection", audiencePulseRoutinesSectionSchema.extend({
    totals: AudiencePulseRoutineCountsSchema,
    previousPeriod: z.union([
      z.object({
        period: z.object({ start: z.string().datetime(), end: z.string().datetime() }).strict(),
        totals: AudiencePulseRoutineCountsSchema,
      }).strict(),
      z.null(),
    ]),
    routines: z.array(AudiencePulseRoutineSchema).max(AUDIENCE_PULSE_ROUTINE_LIMIT),
  }).openapi({
    description: "How routines did in the period: runs started on end-user channels and how they ended, the 20 busiest by runs started listed with their steps. Totals cover every routine that ran. A run counts as completed when it reached an ending its author wrote, hand-offs included; dropped when the visitor left before an ending; stuck when it could not go on. `startedAfterNoAnswer` counts runs started right after the agent found no answer in the workspace's content.",
  }));
  const AudiencePulseRoutineStoppedRunPageSchema = registry.register("AudiencePulseRoutineStoppedRunPage", z.object({
    runs: z.array(z.object({
      conversationId: z.string().uuid(),
      stepId: z.union([z.string(), z.null()]).openapi({
        description: "The step the run stopped at: the last it moved to, or the step its version starts on when it never moved. Null for a run that never moved when no version of the routine could be read.",
      }),
      outcome: z.enum(["dropped", "stuck"]).openapi({
        description: "`dropped`: the visitor left before an ending. `stuck`: the run could not go on.",
      }),
      endedAt: z.string().datetime(),
    })).openapi({ description: "The routine's dropped and stuck runs started in the report's period, the latest to end first." }),
    total: z.number().int().min(0),
    nextOffset: z.union([z.number().int().min(0), z.null()]).openapi({ description: "The `offset` of the next page; null after the last run." }),
  }));
  const AudiencePulseReportSchema = registry.register("AudiencePulseReport", z.object({
    period: z.object({ start: z.string().datetime(), end: z.string().datetime() }),
    generatedAt: z.string().datetime(),
    isFirstCensus: z.boolean(),
    narrativeGeneratedAt: z.string().datetime(),
    narrativeReuseCount: z.number().int().min(0),
    narrativeReuseMaxDrift: z.number().min(0).max(1),
    coverage: AudiencePulseCoverageSchema,
    weeklyVolume: z.array(AudiencePulseWeeklyVolumeSchema),
    summary: z.string().optional(),
    unclassifiedQuestionCount: z.number().int().min(0),
    dissolvedTopics: z.array(AudiencePulseDissolvedTopicSchema),
    themes: z.array(AudiencePulseThemeSchema),
    contentGaps: z.array(AudiencePulseContentGapSchema),
    recommendations: z.array(AudiencePulseRecommendationSchema),
    caveats: z.array(z.string()),
    // Absent from a report saved before they existed.
    totals: AudiencePulseReportTotalsSchema.optional(),
    dailyVolume: z.array(AudiencePulseDailyVolumeSchema).optional().openapi({
      description: "One entry per UTC day the period touches, zero-filled and ascending.",
    }),
    previousPeriod: z.union([AudiencePulsePreviousPeriodSchema, z.null()]).optional().openapi({
      description: "Null when the 30 days before the period had no eligible question.",
    }),
    channels: z.array(AudiencePulseChannelVolumeSchema).optional().openapi({
      description: "By the conversation's source channel, the largest first.",
    }),
    previousGeneratedAt: z.union([z.string().datetime(), z.null()]).optional().openapi({
      description: "generatedAt of the earlier report each topic's previousMemberCount and previousShare come from.",
    }),
    routines: AudiencePulseRoutinesSectionSchema.optional().openapi({
      description: "Absent from a report saved before routines were reported, or when the routine runs could not be read.",
    }),
  }));
  const AudiencePulseReadResponseSchema = registry.register("AudiencePulseReadResponse", z.union([
    z.object({ kind: z.literal("not_generated") }),
    z.object({ kind: z.literal("completed"), report: AudiencePulseReportSchema }),
  ]));
  const AudiencePulseRefreshResponseSchema = registry.register("AudiencePulseRefreshResponse", z.union([
    z.object({
      kind: z.literal("no_traffic"),
      period: z.object({ start: z.string().datetime(), end: z.string().datetime() }),
      weeklyVolume: z.array(AudiencePulseWeeklyVolumeSchema),
    }),
    z.object({ kind: z.literal("preparing") }),
    z.object({ kind: z.literal("unavailable"), reason: z.enum(["provider", "validation", "census", "cancelled"]) }),
    z.object({ kind: z.literal("completed"), report: AudiencePulseReportSchema }),
  ]));
  const AudiencePulseRefreshStatusResponseSchema = registry.register(
    "AudiencePulseRefreshStatusResponse",
    z.object({ pending: z.boolean() }),
  );

  schemas.AudiencePulseReadResponseSchema = AudiencePulseReadResponseSchema;
  schemas.AudiencePulseRefreshResponseSchema = AudiencePulseRefreshResponseSchema;
  schemas.AudiencePulseRefreshStatusResponseSchema = AudiencePulseRefreshStatusResponseSchema;
  schemas.AudiencePulseEvidenceAnchorRequestSchema = AudiencePulseEvidenceAnchorRequestSchema;
  schemas.AudiencePulseEvidenceAnchorResponseSchema = AudiencePulseEvidenceAnchorResponseSchema;
  schemas.AudiencePulseTopicDraftLinkRequestSchema = AudiencePulseTopicDraftLinkRequestSchema;
  schemas.audiencePulseTopicParamsSchema = audiencePulseTopicParamsSchema;
  schemas.AudiencePulseTopicQuestionPageSchema = AudiencePulseTopicQuestionPageSchema;
  schemas.audiencePulseTopicQuestionsParamsSchema = audiencePulseTopicQuestionsParamsSchema;
  schemas.audiencePulseTopicQuestionsQuerySchema = audiencePulseTopicQuestionsQuerySchema;
  schemas.AudiencePulseRoutineStoppedRunPageSchema = AudiencePulseRoutineStoppedRunPageSchema;
  schemas.AudiencePulseRoutinesSectionSchema = AudiencePulseRoutinesSectionSchema;
  schemas.audiencePulseRoutineParamsSchema = audiencePulseRoutineParamsSchema;
  schemas.audiencePulseRoutineStoppedRunsQuerySchema = audiencePulseRoutineStoppedRunsQuerySchema;
};
