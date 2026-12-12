import { z } from "zod";

import { audiencePulseRoutinesSectionSchema, type AudiencePulseRoutinesSection } from "./routines.js";

/**
 * What a shared Audience Pulse link may show: an allow-list projection of one saved report. It
 * holds counts, topic titles the census already privacy-audited, the operator's own routine and
 * step names, and at most one audited summary.
 * No visitor text, no conversation or message ids, no model-written recommendations or caveats.
 * Every object is strict so a field added to the report can never reach the public page by accident.
 */

export const AUDIENCE_PULSE_SHARE_EXPIRY_DAYS = [7, 30, 90] as const;
export type AudiencePulseShareExpiryDays = (typeof AUDIENCE_PULSE_SHARE_EXPIRY_DAYS)[number];
export const AUDIENCE_PULSE_SHARE_DEFAULT_EXPIRY_DAYS: AudiencePulseShareExpiryDays = 30;
export const AUDIENCE_PULSE_SHARE_ACTIVE_LIMIT = 20;

const dateTime = z.string().datetime();
const count = z.number().int().min(0);

const answerSummary = z.object({
  answered: count,
  partial: count,
  unanswered: count,
  unclear: count,
  outOfScope: count,
  notAssessed: count,
}).strict();

const answerTally = z.object({
  questionCount: count,
  answers: answerSummary,
  contentGapEligibleCount: count,
}).strict();

/** Absent from a link made before it existed: the answered rates there read every question as assessed. */
const notAssessedCount = count.optional();

const periodTotals = {
  questionCount: count,
  conversationCount: count,
  answeredCount: count,
  contentGapEligibleCount: count,
  notAssessedCount,
};

const shareTheme = z.object({
  id: z.string(),
  title: z.string(),
  memberCount: count,
  previousMemberCount: count.nullable(),
  previousShare: z.number().min(0).max(1).nullable(),
  transition: z.object({
    kind: z.enum(["survived", "split", "merged", "emerged", "dissolved"]),
    viaCentroidFallback: z.boolean(),
  }).strict().nullable(),
  share: z.number().min(0).max(1),
  distinctQuestionCount: count,
  weeklyPulse: z.array(z.object({ weekStart: dateTime, count }).strict()),
  grounding: z.object({
    grounded: count,
    degraded: count,
    noSupport: count,
    unknown: count,
    contentGapEligible: count,
  }).strict(),
  answers: answerSummary,
}).strict();

export const audiencePulseShareSnapshotSchema = z.object({
  version: z.literal(1),
  brand: z.object({ name: z.string(), hasLogo: z.boolean() }).strict().nullable(),
  period: z.object({ start: dateTime, end: dateTime }).strict(),
  generatedAt: dateTime,
  isFirstCensus: z.boolean(),
  coverage: z.object({
    populationSize: count,
    sampleSize: count,
    sampled: z.boolean(),
    facetReadyQuestionCount: count,
  }).strict(),
  unclassifiedQuestionCount: count,
  weeklyVolume: z.array(z.object({
    weekStart: dateTime,
    visitorQuestionCount: count,
    conversationCount: count,
  }).strict()),
  summary: z.string().optional(),
  themes: z.array(shareTheme),
  contentGaps: z.array(z.object({
    themeId: z.string(),
    eligibleEvidenceCount: count,
    distinctConversationCount: count,
  }).strict()),
  totals: z.object({
    ...answerTally.shape,
    conversationCount: count,
    unclassified: answerTally,
  }).strict().optional(),
  dailyVolume: z.array(z.object({ day: z.string().date(), ...periodTotals }).strict()).optional(),
  previousPeriod: z.union([
    z.object({ period: z.object({ start: dateTime, end: dateTime }).strict(), ...periodTotals }).strict(),
    z.null(),
  ]).optional(),
  channels: z.array(z.object({
    channel: z.string().nullable(),
    questionCount: count,
    answeredCount: count,
    contentGapEligibleCount: count,
    notAssessedCount,
  }).strict()).optional(),
  previousGeneratedAt: z.union([dateTime, z.null()]).optional(),
  routines: audiencePulseRoutinesSectionSchema.optional(),
}).strict();

export type AudiencePulseShareSnapshot = z.infer<typeof audiencePulseShareSnapshotSchema>;
type ShareSnapshotTheme = AudiencePulseShareSnapshot["themes"][number];
type ShareSnapshotContentGap = AudiencePulseShareSnapshot["contentGaps"][number];

/**
 * The report fields a share reads, and nothing more. Structural, so the domain imports no
 * contract: any report carrying these fields (and more) is a valid source.
 */
type ShareSourceReport =
  & Pick<
    AudiencePulseShareSnapshot,
    | "period" | "generatedAt" | "isFirstCensus" | "coverage" | "weeklyVolume" | "unclassifiedQuestionCount"
    | "totals" | "dailyVolume" | "previousPeriod" | "channels" | "previousGeneratedAt" | "routines"
  >
  & {
    summary?: string;
    dissolvedTopics: Array<{ id: string }>;
    themes: ShareSnapshotTheme[];
    contentGaps: Array<ShareSnapshotContentGap & { dismissedAt: string | null }>;
  };

const uuid = z.string().uuid();

/** A report saved before topics had stable UUID identities cannot name a topic in a share. */
export const isShareableReport = (report: Pick<ShareSourceReport, "themes">): boolean =>
  report.themes.every((theme) => uuid.safeParse(theme.id).success);

export const shareExpiresAt = (now: Date, days: AudiencePulseShareExpiryDays): Date =>
  new Date(now.getTime() + days * 24 * 60 * 60 * 1000);

/** The one place the shared page's text is decided: the topic titles and, when cleared, the summary. */
export const projectShareSnapshot = (input: {
  report: ShareSourceReport;
  brand: { name: string; hasLogo: boolean } | null;
  summaryCleared: boolean;
}): AudiencePulseShareSnapshot => {
  const { report } = input;
  const themeIds = new Set(report.themes.map((theme) => theme.id));
  return audiencePulseShareSnapshotSchema.parse({
    version: 1,
    brand: input.brand ? { name: input.brand.name, hasLogo: input.brand.hasLogo } : null,
    period: { start: report.period.start, end: report.period.end },
    generatedAt: report.generatedAt,
    isFirstCensus: report.isFirstCensus,
    coverage: {
      populationSize: report.coverage.populationSize,
      sampleSize: report.coverage.sampleSize,
      sampled: report.coverage.sampled,
      facetReadyQuestionCount: report.coverage.facetReadyQuestionCount,
    },
    unclassifiedQuestionCount: report.unclassifiedQuestionCount,
    weeklyVolume: report.weeklyVolume.map((week) => ({
      weekStart: week.weekStart,
      visitorQuestionCount: week.visitorQuestionCount,
      conversationCount: week.conversationCount,
    })),
    ...(input.summaryCleared && report.summary !== undefined ? { summary: report.summary } : {}),
    themes: report.themes.map((theme) => ({
      id: theme.id,
      title: theme.title,
      memberCount: theme.memberCount,
      previousMemberCount: theme.previousMemberCount,
      previousShare: theme.previousShare,
      transition: theme.transition
        ? { kind: theme.transition.kind, viaCentroidFallback: theme.transition.viaCentroidFallback }
        : null,
      share: theme.share,
      distinctQuestionCount: theme.distinctQuestionCount,
      weeklyPulse: theme.weeklyPulse.map((week) => ({ weekStart: week.weekStart, count: week.count })),
      grounding: pickGrounding(theme.grounding),
      answers: pickAnswers(theme.answers),
    })),
    contentGaps: report.contentGaps
      .filter((gap) => gap.dismissedAt === null && themeIds.has(gap.themeId))
      .map((gap) => ({
        themeId: gap.themeId,
        eligibleEvidenceCount: gap.eligibleEvidenceCount,
        distinctConversationCount: gap.distinctConversationCount,
      })),
    ...(report.totals ? { totals: pickTotals(report.totals) } : {}),
    ...(report.dailyVolume ? { dailyVolume: report.dailyVolume.map((day) => ({ day: day.day, ...pickPeriodTotals(day) })) } : {}),
    ...(report.previousPeriod !== undefined
      ? {
          previousPeriod: report.previousPeriod === null
            ? null
            : {
                period: { start: report.previousPeriod.period.start, end: report.previousPeriod.period.end },
                ...pickPeriodTotals(report.previousPeriod),
              },
        }
      : {}),
    ...(report.channels
      ? {
          channels: report.channels.map((channel) => ({
            channel: channel.channel,
            questionCount: channel.questionCount,
            answeredCount: channel.answeredCount,
            contentGapEligibleCount: channel.contentGapEligibleCount,
            ...pickNotAssessed(channel),
          })),
        }
      : {}),
    ...(report.previousGeneratedAt !== undefined ? { previousGeneratedAt: report.previousGeneratedAt } : {}),
    ...(report.routines ? { routines: pickRoutines(report.routines) } : {}),
  });
};

type Answers = ShareSnapshotTheme["answers"];
type Grounding = ShareSnapshotTheme["grounding"];
type Totals = NonNullable<AudiencePulseShareSnapshot["totals"]>;

const pickAnswers = (answers: Answers): Answers => ({
  answered: answers.answered,
  partial: answers.partial,
  unanswered: answers.unanswered,
  unclear: answers.unclear,
  outOfScope: answers.outOfScope,
  notAssessed: answers.notAssessed,
});

const pickGrounding = (grounding: Grounding): Grounding => ({
  grounded: grounding.grounded,
  degraded: grounding.degraded,
  noSupport: grounding.noSupport,
  unknown: grounding.unknown,
  contentGapEligible: grounding.contentGapEligible,
});

/** A report saved before the not-assessed count existed has none to carry. */
const pickNotAssessed = (counts: { notAssessedCount?: number }): { notAssessedCount?: number } =>
  counts.notAssessedCount === undefined ? {} : { notAssessedCount: counts.notAssessedCount };

const pickPeriodTotals = (totals: {
  questionCount: number;
  conversationCount: number;
  answeredCount: number;
  contentGapEligibleCount: number;
  notAssessedCount?: number;
}) => ({
  questionCount: totals.questionCount,
  conversationCount: totals.conversationCount,
  answeredCount: totals.answeredCount,
  contentGapEligibleCount: totals.contentGapEligibleCount,
  ...pickNotAssessed(totals),
});

const pickTotals = (totals: Totals): Totals => ({
  questionCount: totals.questionCount,
  answers: pickAnswers(totals.answers),
  contentGapEligibleCount: totals.contentGapEligibleCount,
  conversationCount: totals.conversationCount,
  unclassified: {
    questionCount: totals.unclassified.questionCount,
    answers: pickAnswers(totals.unclassified.answers),
    contentGapEligibleCount: totals.unclassified.contentGapEligibleCount,
  },
});

type RoutineCounts = AudiencePulseRoutinesSection["totals"];

const pickRoutineCounts = (counts: RoutineCounts): RoutineCounts => ({
  started: counts.started,
  completed: counts.completed,
  handedOff: counts.handedOff,
  stuck: counts.stuck,
  declined: counts.declined,
  dropped: counts.dropped,
  inProgress: counts.inProgress,
  startedAfterNoAnswer: counts.startedAfterNoAnswer,
});

const pickRoutines = (section: AudiencePulseRoutinesSection): AudiencePulseRoutinesSection => ({
  totals: pickRoutineCounts(section.totals),
  previousPeriod: section.previousPeriod
    ? {
        period: { start: section.previousPeriod.period.start, end: section.previousPeriod.period.end },
        totals: pickRoutineCounts(section.previousPeriod.totals),
      }
    : null,
  routines: section.routines.map((routine) => ({
    routineId: routine.routineId,
    name: routine.name,
    inCurrentVersion: routine.inCurrentVersion,
    counts: pickRoutineCounts(routine.counts),
    previous: routine.previous ? pickRoutineCounts(routine.previous) : null,
    mostStoppedStepId: routine.mostStoppedStepId,
    steps: routine.steps.map((step) => ({
      stepId: step.stepId,
      label: step.label,
      inCurrentVersion: step.inCurrentVersion,
      reachedCount: step.reachedCount,
      stoppedCount: step.stoppedCount,
    })),
  })),
  unlistedRoutineCount: section.unlistedRoutineCount,
});
