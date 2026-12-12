import { describe, expect, it } from "vitest";

import {
  AUDIENCE_PULSE_SHARE_ACTIVE_LIMIT,
  AUDIENCE_PULSE_SHARE_DEFAULT_EXPIRY_DAYS,
  AUDIENCE_PULSE_SHARE_EXPIRY_DAYS,
  audiencePulseShareSnapshotSchema,
  isShareableReport,
  projectShareSnapshot,
  shareExpiresAt,
} from "../../../src/modules/audiencePulse/domain/shareSnapshot.js";

const THEME_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const THEME_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const CONVERSATION_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const MESSAGE_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const answers = { answered: 3, partial: 1, unanswered: 1, unclear: 0, outOfScope: 0, notAssessed: 0 };
const grounding = { grounded: 3, degraded: 0, noSupport: 1, unknown: 1, contentGapEligible: 1 };

const routineCounts = (started: number) => ({
  started, completed: started - 2, handedOff: 1, stuck: 1, declined: 0, dropped: 1, inProgress: 0, startedAfterNoAnswer: 2,
});

const routinesSection = () => ({
  totals: routineCounts(12),
  previousPeriod: { period: { start: "2026-10-02T00:00:00.000Z", end: "2026-11-01T00:00:00.000Z" }, totals: routineCounts(8) },
  routines: [{
    routineId: "booking",
    name: "Table booking",
    inCurrentVersion: true,
    counts: routineCounts(12),
    previous: routineCounts(8),
    mostStoppedStepId: "ask_email",
    steps: [{ stepId: "ask_email", label: "Ask for email", inCurrentVersion: true, reachedCount: 11, stoppedCount: 2 }],
  }],
  unlistedRoutineCount: 0,
});

const sourceReport = () => ({
  period: { start: "2026-11-01T00:00:00.000Z", end: "2026-12-01T00:00:00.000Z" },
  generatedAt: "2026-12-01T08:00:00.000Z",
  isFirstCensus: false,
  narrativeGeneratedAt: "2026-12-01T08:00:00.000Z",
  narrativeReuseCount: 2,
  narrativeReuseMaxDrift: 0.2,
  coverage: { populationSize: 50, sampleSize: 50, sampled: false, facetReadyQuestionCount: 48 },
  weeklyVolume: [{ weekStart: "2026-11-02T00:00:00.000Z", visitorQuestionCount: 10, conversationCount: 6 }],
  summary: "Visitors mostly ask about shipping.",
  unclassifiedQuestionCount: 4,
  dissolvedTopics: [{ id: THEME_B, title: "Old topic" }],
  themes: [{
    id: THEME_A,
    title: "Shipping times",
    description: "When orders arrive",
    memberCount: 20,
    previousMemberCount: 10,
    previousShare: 0.2,
    transition: { kind: "survived" as const, parentTopicIds: [THEME_B], viaCentroidFallback: false, membershipOverlap: 0.8 },
    share: 0.4,
    distinctQuestionCount: 12,
    weeklyPulse: [{ weekStart: "2026-11-02T00:00:00.000Z", count: 5 }],
    grounding,
    coverage: { answered: 1, partial: 0, unanswered: 0, unclear: 0, unassessed: 0, legacy: 0, reasons: { sufficient_evidence: 1 } },
    answers,
    evidence: [{
      reference: "e1",
      conversationId: CONVERSATION_ID,
      messageId: MESSAGE_ID,
      question: "VISITOR-SECRET-QUESTION where is my parcel",
      questionPhotoCount: 0,
      occurrenceCount: 1,
    }],
  }],
  contentGaps: [
    { themeId: THEME_A, eligibleEvidenceCount: 5, distinctConversationCount: 4, dismissedAt: null, latestDraft: { documentId: MESSAGE_ID, createdAt: "2026-12-01T00:00:00.000Z" } },
    { themeId: THEME_A, eligibleEvidenceCount: 9, distinctConversationCount: 9, dismissedAt: "2026-12-01T00:00:00.000Z", latestDraft: null },
    { themeId: THEME_B, eligibleEvidenceCount: 7, distinctConversationCount: 7, dismissedAt: null, latestDraft: null },
  ],
  recommendations: [{
    id: "r1",
    themeId: THEME_A,
    title: "RECOMMENDATION-TITLE",
    rationale: "RECOMMENDATION-RATIONALE",
    questions: ["RECOMMENDATION-QUESTION"],
    evidenceReferences: ["e1"],
    startDraft: { title: "DRAFT-TITLE", questions: ["DRAFT-QUESTION"] },
  }],
  caveats: ["CAVEAT-TEXT"],
  totals: {
    questionCount: 50,
    conversationCount: 30,
    answers,
    contentGapEligibleCount: 6,
    unclassified: { questionCount: 4, answers, contentGapEligibleCount: 1 },
  },
  dailyVolume: [{ day: "2026-11-01", questionCount: 2, conversationCount: 1, answeredCount: 1, contentGapEligibleCount: 0, notAssessedCount: 1 }],
  previousPeriod: {
    period: { start: "2026-10-02T00:00:00.000Z", end: "2026-11-01T00:00:00.000Z" },
    questionCount: 40, conversationCount: 20, answeredCount: 30, contentGapEligibleCount: 5, notAssessedCount: 4,
  },
  channels: [{ channel: "web", questionCount: 50, answeredCount: 40, contentGapEligibleCount: 6, notAssessedCount: 2 }],
  previousGeneratedAt: "2026-11-01T08:00:00.000Z",
  routines: routinesSection(),
});

const BRAND = { name: "Acme Helper", hasLogo: true };

describe("share snapshot projection", () => {
  it("keeps no visitor text, recommendation, caveat, or conversation identifier", () => {
    const snapshot = projectShareSnapshot({ report: sourceReport(), brand: BRAND, summaryCleared: true });
    const serialised = JSON.stringify(snapshot);

    for (const forbidden of [
      "VISITOR-SECRET-QUESTION", "RECOMMENDATION", "DRAFT-", "CAVEAT-TEXT", CONVERSATION_ID, MESSAGE_ID,
      "narrativeReuse", "narrativeGeneratedAt", "evidence", "caveats", "recommendations",
      "parentTopicIds", "membershipOverlap", "dismissedAt", "latestDraft",
    ]) {
      expect(serialised).not.toContain(forbidden);
    }
  });

  it("exposes exactly the allowed key set", () => {
    const snapshot = projectShareSnapshot({ report: sourceReport(), brand: BRAND, summaryCleared: true });

    expect(Object.keys(snapshot).sort()).toEqual([
      "brand", "channels", "contentGaps", "coverage", "dailyVolume", "generatedAt",
      "isFirstCensus", "period", "previousGeneratedAt", "previousPeriod", "routines", "summary", "themes", "totals",
      "unclassifiedQuestionCount", "version", "weeklyVolume",
    ]);
    expect(Object.keys(snapshot.themes[0]).sort()).toEqual([
      "answers", "distinctQuestionCount", "grounding", "id", "memberCount", "previousMemberCount",
      "previousShare", "share", "title", "transition", "weeklyPulse",
    ]);
    expect(snapshot).not.toHaveProperty("dissolvedTopics");
    expect(snapshot.themes[0]).not.toHaveProperty("description");
    expect(snapshot.themes[0].transition).toEqual({ kind: "survived", viaCentroidFallback: false });
    expect(snapshot.brand).toEqual(BRAND);
    expect(snapshot.version).toBe(1);
  });

  it("drops dismissed content gaps and gaps of topics that are not in the report", () => {
    const snapshot = projectShareSnapshot({ report: sourceReport(), brand: null, summaryCleared: true });

    expect(snapshot.contentGaps).toEqual([{ themeId: THEME_A, eligibleEvidenceCount: 5, distinctConversationCount: 4 }]);
    expect(snapshot.brand).toBeNull();
  });

  it("omits the summary unless it was cleared", () => {
    const snapshot = projectShareSnapshot({ report: sourceReport(), brand: BRAND, summaryCleared: false });

    expect(snapshot).not.toHaveProperty("summary");
    expect(JSON.stringify(snapshot)).not.toContain("shipping.");
  });

  it("omits optional whole-window fields that the report lacks", () => {
    const {
      totals: _totals, dailyVolume: _daily, channels: _channels, previousPeriod: _previous, previousGeneratedAt: _at, routines: _routines,
      ...older
    } = sourceReport();
    const snapshot = projectShareSnapshot({ report: older, brand: null, summaryCleared: false });

    for (const key of ["totals", "dailyVolume", "channels", "previousPeriod", "previousGeneratedAt", "routines"]) {
      expect(snapshot).not.toHaveProperty(key);
    }
  });

  it("carries the not-assessed count of each day, channel and the previous period, which the answered rates leave out", () => {
    const snapshot = projectShareSnapshot({ report: sourceReport(), brand: null, summaryCleared: false });

    expect(snapshot.dailyVolume?.[0].notAssessedCount).toBe(1);
    expect(snapshot.previousPeriod?.notAssessedCount).toBe(4);
    expect(snapshot.channels?.[0].notAssessedCount).toBe(2);
  });

  it("shares a report saved before not-assessed counts existed, and still reads a link made from one", () => {
    const report = sourceReport();
    const withoutNotAssessed = <Counts extends { notAssessedCount: number }>({ notAssessedCount: _count, ...counts }: Counts) => counts;
    const older = {
      ...report,
      dailyVolume: report.dailyVolume.map(withoutNotAssessed),
      previousPeriod: withoutNotAssessed(report.previousPeriod),
      channels: report.channels.map(withoutNotAssessed),
    };

    const snapshot = projectShareSnapshot({ report: older, brand: null, summaryCleared: false });

    expect(snapshot.dailyVolume?.[0]).not.toHaveProperty("notAssessedCount");
    expect(snapshot.previousPeriod).not.toHaveProperty("notAssessedCount");
    expect(snapshot.channels?.[0]).not.toHaveProperty("notAssessedCount");
    expect(audiencePulseShareSnapshotSchema.safeParse(JSON.parse(JSON.stringify(snapshot))).success).toBe(true);
  });

  it("shares how routines did: counts, routine names and step labels, and nothing a run said", () => {
    const report = sourceReport();
    const routine = report.routines.routines[0];
    const withRunDetail = {
      ...report,
      routines: {
        ...report.routines,
        routines: [{ ...routine, steps: [{ ...routine.steps[0], slotValue: "visitor@example.com" }] }],
      },
    };
    const snapshot = projectShareSnapshot({ report: withRunDetail, brand: null, summaryCleared: false });

    expect(snapshot.routines).toEqual(routinesSection());
    expect(JSON.stringify(snapshot)).not.toContain("visitor@example.com");
  });

  it("carries a null previous period through", () => {
    const snapshot = projectShareSnapshot({ report: { ...sourceReport(), previousPeriod: null }, brand: null, summaryCleared: false });

    expect(snapshot.previousPeriod).toBeNull();
  });

  it("is rejected by the strict schema when it carries an extra key", () => {
    const snapshot = projectShareSnapshot({ report: sourceReport(), brand: BRAND, summaryCleared: true });

    expect(audiencePulseShareSnapshotSchema.safeParse({ ...snapshot, caveats: [] }).success).toBe(false);
    expect(audiencePulseShareSnapshotSchema.safeParse({
      ...snapshot,
      themes: [{ ...snapshot.themes[0], evidence: [] }],
    }).success).toBe(false);
  });
});

describe("share eligibility and expiry", () => {
  it("refuses a report whose topic ids are not UUIDs", () => {
    expect(isShareableReport(sourceReport())).toBe(true);
    expect(isShareableReport({ ...sourceReport(), themes: [{ ...sourceReport().themes[0], id: "theme-1" }] })).toBe(false);
    // Dissolved topics never reach the snapshot, so their ids do not matter.
    const withOldDissolved = { ...sourceReport(), dissolvedTopics: [{ id: "old" }] };
    expect(isShareableReport(withOldDissolved)).toBe(true);
  });

  it("offers 7, 30 and 90 days, defaulting to 30, with a cap of 20 live links", () => {
    const now = new Date("2026-12-01T00:00:00.000Z");

    expect(AUDIENCE_PULSE_SHARE_EXPIRY_DAYS).toEqual([7, 30, 90]);
    expect(AUDIENCE_PULSE_SHARE_DEFAULT_EXPIRY_DAYS).toBe(30);
    expect(AUDIENCE_PULSE_SHARE_ACTIVE_LIMIT).toBe(20);
    expect(shareExpiresAt(now, 7).toISOString()).toBe("2026-12-08T00:00:00.000Z");
    expect(shareExpiresAt(now, 30).toISOString()).toBe("2026-12-31T00:00:00.000Z");
    expect(shareExpiresAt(now, 90).toISOString()).toBe("2027-03-01T00:00:00.000Z");
  });
});
