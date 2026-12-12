import { describe, expect, it } from "vitest";

import {
  AudiencePulseService,
  buildSummaryTopics,
} from "../../../src/modules/audiencePulse/services/audiencePulseService.js";
import {
  AUDIENCE_PULSE_NARRATIVE_REUSE_MIN_ABSOLUTE_MOVEMENT,
  AUDIENCE_PULSE_NARRATIVE_MAX_CONSECUTIVE_REUSES,
} from "../../../src/modules/audiencePulse/services/narrativeReuse.js";
import { hydrateReport } from "../../../src/modules/audiencePulse/services/reportHydration.js";
import { AUDIENCE_PULSE_NARRATIVE_REUSE_MAX_DRIFT } from "../../../src/modules/audiencePulse/domain/report.js";
import type { AudiencePulseServiceDependencies } from "../../../src/modules/audiencePulse/services/audiencePulseService.js";
import type {
  AudiencePulseHistorySnapshot,
  AudiencePulseHistorySource,
  AudiencePulseQuestionOutcome,
  AudiencePulseSnapshotRecord,
  AudiencePulseTopicState,
  AudiencePulseTopicStateStore,
} from "../../../src/modules/audiencePulse/contracts.js";
import type { AudiencePulseStoredReport } from "../../../src/modules/audiencePulse/domain/report.js";
import type {
  AudiencePulseRoutineCatalog,
  AudiencePulseRoutineRunSource,
} from "../../../src/modules/audiencePulse/contracts/routines.js";
import type { AudiencePulseRoutinesSection } from "../../../src/modules/audiencePulse/domain/routines.js";
import type { CensusRunResult, CensusService } from "../../../src/modules/audiencePulse/services/censusService.js";
import type { CensusServiceFactory } from "../../../src/modules/audiencePulse/infra/censusServiceFactory.js";
import { AUDIENCE_PULSE_SUMMARY_MAX_TOPICS } from "../../../src/modules/audiencePulse/services/prompt.js";
import type { ModelInferenceRequest } from "../../../src/shared/infra/llm/modelInferencePipeline.js";

const ACCOUNT_ID = "22222222-2222-2222-2222-222222222222";
const USER_ID = "33333333-3333-3333-3333-333333333333";
const WORKSPACE_ID = "11111111-1111-1111-1111-111111111111";

/**
 * Seven previous-window outcomes over five conversations: four answered, two with no answer in the
 * content, and one unclear.
 */
const previousWindowOutcomes = (): AudiencePulseQuestionOutcome[] => [
  ...["c-1", "c-2", "c-3", "c-4"].map((conversationId) => ({
    reference: { conversationId },
    grounding: "grounded" as const,
    legacyCoverage: true,
    contentGapEligible: false,
  })),
  ...["c-4", "c-5"].map((conversationId) => ({
    reference: { conversationId },
    grounding: "no_support" as const,
    legacyCoverage: true,
    contentGapEligible: true,
  })),
  { reference: { conversationId: "c-5" }, grounding: "unknown" as const, legacyCoverage: false, contentGapEligible: false },
];

/** A workspace old enough, and keeping conversations long enough, to compare against the 30 days before. */
const longHistory = () => ({
  async read() {
    return {
      workspaceCreatedAt: new Date("2025-01-01T00:00:00.000Z"),
      conversationRetentionDays: null,
      routineRunsRecordedFrom: new Date("2025-01-01T00:00:00.000Z"),
    };
  },
});

/** A workspace whose agent ran no routine. */
const noRoutineRuns = (): AudiencePulseRoutineRunSource => ({
  async readPeriod() { return []; },
  async readPeriodOutcomes() { return []; },
  async readEntryStepCounts() { return []; },
  async listStoppedRuns() { return { runs: [], total: 0 }; },
});

const history = (): AudiencePulseHistorySnapshot => ({
  period: { start: new Date("2026-07-01T00:00:00.000Z"), end: new Date("2026-07-31T00:00:00.000Z") },
  coverage: { populationSize: 2, sampleSize: 2, sampled: false },
  weeklyVolume: [{ weekStart: "2026-06-29T00:00:00.000Z", visitorQuestionCount: 2, conversationCount: 2 }],
  evidence: [
    {
      id: "evidence-1",
      reference: { messageId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", conversationId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb" },
      question: "How do I change a plan?",
      weekStart: "2026-06-29T00:00:00.000Z",
      day: "2026-07-01",
      channel: null,
      grounding: "no_support",
      contentGapEligible: true,
    },
    {
      id: "evidence-2",
      reference: { messageId: "cccccccc-cccc-cccc-cccc-cccccccccccc", conversationId: "dddddddd-dddd-dddd-dddd-dddddddddddd" },
      question: "Can I update a subscription?",
      weekStart: "2026-06-29T00:00:00.000Z",
      day: "2026-07-01",
      channel: null,
      grounding: "no_support",
      contentGapEligible: true,
    },
  ],
});

/** Census result matching `history()`: one topic claiming both evidence items, nothing unclassified. */
const censusResult = (): CensusRunResult => ({
  runId: "run-1",
  isFirstCensus: false,
  membershipBaselineRunId: "run-0",
  namingCallsIssued: 0,
  populationSize: 2,
  unclassifiedCount: 0,
  facetReadyQuestionCount: 2,
  fullyFacetReady: true,
  requeuedForExtraction: 0,
  dissolvedTopicIds: [],
  dissolvedTopics: [],
  topics: [{
    topicId: "topic-1",
    title: "Subscription changes",
    description: "Repeated questions about changing a plan.",
    memberIds: ["evidence-1", "evidence-2"],
    memberCount: 2,
    share: 1,
    transition: {
      kind: "survived",
      parentTopicIds: ["topic-1"],
      viaCentroidFallback: false,
      membershipOverlap: 1,
    },
  }],
});

const censusResultWithDissolved = (dissolvedTopics: Array<{ id: string; title: string }>) => Object.assign(
  censusResult(),
  { dissolvedTopicIds: dissolvedTopics.map((topic) => topic.id), dissolvedTopics },
);

const recommendationCopy = (themeIndex: number) => ({
  title: `Document topic ${themeIndex + 1}`,
  rationale: `Questions about topic ${themeIndex + 1} recur across visitor conversations.`,
  questions: [`How does topic ${themeIndex + 1} work?`],
});

const modelResponse = JSON.stringify({
  summary: "Visitors ask about subscription changes.",
  themes: [],
  recommendations: { "0": recommendationCopy(0) },
  caveats: [],
});

const priorNarrativeSnapshot = (input: {
  summary?: string;
  memberCount?: number;
  narrativeGeneratedAt?: string;
  narrativeReuseCount?: number;
  recommendations?: Array<{
    id: string;
    themeId: string;
    title: string;
    rationale: string;
    questions: string[];
    evidenceIds: string[];
  }>;
} = {}): AudiencePulseSnapshotRecord => ({
  workspaceId: WORKSPACE_ID,
  revision: "revision-0",
  period: { start: new Date("2026-06-01T00:00:00.000Z"), end: new Date("2026-07-01T00:00:00.000Z") },
  generatedAt: new Date("2026-07-01T00:00:00.000Z"),
  report: {
    period: { start: "2026-06-01T00:00:00.000Z", end: "2026-07-01T00:00:00.000Z" },
    generatedAt: "2026-07-01T00:00:00.000Z",
    censusRunId: "run-0",
    isFirstCensus: false,
    narrativeGeneratedAt: input.narrativeGeneratedAt ?? "2026-06-15T00:00:00.000Z",
    narrativeReuseCount: input.narrativeReuseCount ?? 0,
    narrativeReuseMaxDrift: AUDIENCE_PULSE_NARRATIVE_REUSE_MAX_DRIFT,
    coverage: { populationSize: 2, sampleSize: 2, sampled: false, facetReadyQuestionCount: 2 },
    weeklyVolume: [],
    summary: input.summary ?? "Reused narrative summary.",
    unclassifiedQuestionCount: 0,
    dissolvedTopics: [],
    themes: [{
      id: "topic-1",
      title: "Subscription changes",
      description: "Repeated questions about changing a plan.",
      evidenceIds: ["evidence-1", "evidence-2"],
      memberCount: input.memberCount ?? 2,
      previousMemberCount: null,
      previousShare: null,
      transition: {
        kind: "survived",
        parentTopicIds: ["topic-1"],
        viaCentroidFallback: false,
        membershipOverlap: 1,
      },
      share: 1,
      weeklyPulse: [],
      grounding: { grounded: 0, degraded: 0, noSupport: 2, unknown: 0, contentGapEligible: 2 },
    }],
    contentGaps: [{ themeId: "topic-1", eligibleEvidenceCount: 2, distinctConversationCount: 2 }],
    recommendations: input.recommendations ?? [{
      id: "recommendation-1",
      themeId: "topic-1",
      title: "Reused recommendation",
      rationale: "The recurring question merits durable guidance.",
      questions: ["How do I change a plan?"],
      evidenceIds: ["evidence-1", "evidence-2"],
    }],
    caveats: ["Visitors rarely mention which plan they are on."],
  },
  promptEvidenceRefs: [],
});

const snapshotStoreFor = (snapshot: AudiencePulseSnapshotRecord | null) => ({
  async find() { return snapshot; },
  async replace(input: Omit<AudiencePulseSnapshotRecord, "revision">) {
    return { ...input, revision: "revision-1" };
  },
  async invalidate() { return true; },
});

const topicStateStoreWith = (overrides: Partial<AudiencePulseTopicStateStore> = {}): AudiencePulseTopicStateStore => ({
  async readTopicStates() { return new Map(); },
  async dismiss() { return "changed"; },
  async restore() { return "changed"; },
  async linkDraft() { return "changed"; },
  ...overrides,
});

const historySourceWith = (overrides: Partial<AudiencePulseHistorySource> = {}): AudiencePulseHistorySource => ({
  async read() { return history(); },
  async listEligibleQuestionIds() { return []; },
  async readPeriodOutcomes() { return []; },
  async rehydrate(input) {
    return new Map(input.references.map((reference) => [reference.evidenceId, {
      evidenceId: reference.evidenceId,
      conversationId: reference.conversationId,
      messageId: reference.messageId,
      question: "Rehydrated question",
    }]));
  },
  async readEvidenceAnchor() { return null; },
  ...overrides,
});

const createService = (overrides: Partial<AudiencePulseServiceDependencies> = {}) => {
  const calls = {
    inference: 0,
    reserve: 0,
    commit: 0,
    release: 0,
    leaseRelease: 0,
    rate: 0,
    replace: 0,
    invalidate: 0,
    censusRun: 0,
    facetDrain: 0,
    facetDrainInputs: [] as Array<{ workspaceId: string; analysisStart: Date; analysisEnd: Date }>,
    censusWindows: [] as Array<{ windowStart: Date; windowEnd: Date }>,
    lifecycle: [] as string[],
    auditEvents: [] as Array<{ eventType: string; eventStatus: string; metadata?: Record<string, unknown> }>,
  };
  const dependencies: AudiencePulseServiceDependencies = {
    historySource: {
      async read() { return history(); },
      async listEligibleQuestionIds() { return []; },
      async readPeriodOutcomes() { return []; },
      async rehydrate(input) {
        return new Map(input.references.map((reference) => [reference.evidenceId, {
          evidenceId: reference.evidenceId,
          conversationId: reference.conversationId,
          messageId: reference.messageId,
          question: "Rehydrated question",
        }]));
      },
      async readEvidenceAnchor() { return null; },
    },
    snapshotStore: {
      async find() { return null; },
      async replace(input) {
        calls.replace += 1;
        calls.lifecycle.push("snapshot");
        return { ...input, revision: "revision-1" };
      },
      async invalidate() { calls.invalidate += 1; return true; },
    },
    runGate: {
      async tryAcquire() {
        return { async release() { calls.leaseRelease += 1; } };
      },
    },
    refreshRateLimit: {
      async enforce() { calls.rate += 1; },
    },
    facetDrain: {
      async requestWorkspaceDrain(input) {
        calls.facetDrain += 1;
        calls.facetDrainInputs.push(input);
        calls.lifecycle.push("facet-drain");
        return false;
      },
      async hasPendingWorkspaceWork() { return false; },
    },
    inferenceFactory: {
      async create() {
        return {
          metadata: { capability: "chat", provider: "openai", model: "test" },
          async complete(request) {
            if (request.dispatchRecord) request.dispatchRecord.dispatched = true;
            calls.inference += 1;
            calls.lifecycle.push("inference");
            return { text: modelResponse };
          },
          stream() { throw new Error("not used"); },
        };
      },
    },
    censusServiceFactory: {
      // `CensusService` is a class with private state a test double cannot satisfy
      // structurally; this fake only ever needs to honor `run()`, the one method
      // `refresh()` calls, so it stands in for the whole class through `unknown`.
      create: () => ({
        run: async (input: { workspaceId: string; windowStart: Date; windowEnd: Date; signal?: AbortSignal }) => {
          calls.censusRun += 1;
          calls.lifecycle.push("census");
          calls.censusWindows.push({ windowStart: input.windowStart, windowEnd: input.windowEnd });
          return censusResult();
        },
      } as unknown as CensusService),
    } satisfies CensusServiceFactory,
    usageLimitPolicy: {
      async reserveAnswer() {
        calls.reserve += 1;
        calls.lifecycle.push("reserve");
        return {
          async commit() {
            calls.commit += 1;
            calls.lifecycle.push("commit");
          },
          async release() { calls.release += 1; },
        };
      },
      async reserveDocument() { throw new Error("not used"); },
      async reserveIndexedStorage() { throw new Error("not used"); },
      async reserveMonthlyIndexedContent() { throw new Error("not used"); },
      async recordVoiceTime() { throw new Error("not used"); },
    },
    auditService: {
      async record(input) {
        calls.auditEvents.push(input);
      },
    },
    topicStateStore: topicStateStoreWith(),
    historyHorizon: longHistory(),
    routineRuns: noRoutineRuns(),
    routineCatalog: { async describe() { return new Map(); } },
    topicMembers: { async listTopicMembers() { throw new Error("not used"); } },
    questionSource: { async readQuestions() { throw new Error("not used"); } },
    now: () => new Date("2026-08-01T00:00:00.000Z"),
    ...overrides,
  };
  const service = new AudiencePulseService({ ...dependencies, ...overrides });
  return { service, calls };
};

describe("AudiencePulseService", () => {
  describe("a visitor question with photos", () => {
    const READING = "A landscape photo of rolling countryside.";
    const photoQuestions = (): AudiencePulseHistorySnapshot => {
      const base = history();
      return {
        ...base,
        evidence: [
          {
            ...base.evidence[0],
            question: `Something like this, please\n<attached_photo index="1">${READING}</attached_photo>`,
            displayQuestion: "Something like this, please",
            questionPhotoCount: 1,
          },
          {
            ...base.evidence[1],
            question: `<attached_photo index="1">${READING}</attached_photo>`,
            displayQuestion: "",
            questionPhotoCount: 1,
          },
        ],
      };
    };

    it("shows the typed words and the photo count in the report and keeps the readings for the model that names the topic", async () => {
      const requests: string[] = [];
      const { service } = createService({
        historySource: {
          async read() { return photoQuestions(); },
          async listEligibleQuestionIds() { return []; },
          async readPeriodOutcomes() { return []; },
          async rehydrate() { return new Map(); },
          async readEvidenceAnchor() { return null; },
        },
        inferenceFactory: {
          async create() {
            return {
              metadata: { capability: "chat", provider: "openai", model: "test" },
              async complete(request: ModelInferenceRequest) {
                requests.push(JSON.stringify(request));
                if (request.dispatchRecord) request.dispatchRecord.dispatched = true;
                return { text: modelResponse };
              },
              stream() { throw new Error("not used"); },
            };
          },
        },
      });

      const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

      expect(result.kind).toBe("completed");
      const evidence = result.kind === "completed" ? result.report.themes[0]?.evidence : [];
      expect(evidence?.map(({ question, questionPhotoCount }) => ({ question, questionPhotoCount }))).toEqual([
        { question: "Something like this, please", questionPhotoCount: 1 },
        { question: "", questionPhotoCount: 1 },
      ]);
      expect(JSON.stringify(result)).not.toContain("attached_photo");
      expect(JSON.stringify(result)).not.toContain(READING);
      expect(requests.join("\n")).toContain(READING);
    });

    it("merges a repeated question only where it carried as many photos, and counts a question with no photos as zero", () => {
      const stored = {
        period: { start: "2026-07-01T00:00:00.000Z", end: "2026-07-31T00:00:00.000Z" },
        generatedAt: "2026-08-01T00:00:00.000Z",
        isFirstCensus: false,
        narrativeGeneratedAt: "2026-08-01T00:00:00.000Z",
        narrativeReuseCount: 0,
        narrativeReuseMaxDrift: AUDIENCE_PULSE_NARRATIVE_REUSE_MAX_DRIFT,
        coverage: { populationSize: 5, sampleSize: 5, sampled: false, facetReadyQuestionCount: 5 },
        weeklyVolume: [],
        summary: "Summary",
        unclassifiedQuestionCount: 0,
        dissolvedTopics: [],
        themes: [{
          id: "theme-1", title: "Plans", description: "Visitors ask about plans.", memberCount: 5,
          previousMemberCount: null, previousShare: null, transition: null, share: 1, weeklyPulse: [],
          grounding: { grounded: 1, degraded: 1, noSupport: 2, unknown: 1, contentGapEligible: 3 },
          evidenceIds: ["e-1", "e-2", "e-3", "e-4", "e-5"],
        }],
        contentGaps: [],
        recommendations: [],
        caveats: [],
      } as unknown as AudiencePulseStoredReport;
      const source = (index: number, question: string, questionPhotoCount?: number) => [`e-${index}`, {
        evidenceId: `e-${index}`,
        conversationId: `aaaaaaaa-aaaa-aaaa-aaaa-00000000000${index}`,
        messageId: `11111111-1111-1111-1111-00000000000${index}`,
        question,
        ...(questionPhotoCount === undefined ? {} : { questionPhotoCount }),
      }] as const;

      const hydrated = hydrateReport(stored, new Map([
        source(1, "Do you have this in blue?", 1),
        source(2, "do you have   this in blue?", 1),
        source(3, "Do you have this in blue?", 2),
        source(4, "", 1),
        source(5, "Do you have this in blue?"),
      ]), new Map());

      expect(hydrated.themes[0]?.evidence.map(({ question, questionPhotoCount, occurrenceCount }) => ({ question, questionPhotoCount, occurrenceCount }))).toEqual([
        { question: "Do you have this in blue?", questionPhotoCount: 1, occurrenceCount: 2 },
        { question: "Do you have this in blue?", questionPhotoCount: 2, occurrenceCount: 1 },
        { question: "", questionPhotoCount: 1, occurrenceCount: 1 },
        { question: "Do you have this in blue?", questionPhotoCount: 0, occurrenceCount: 1 },
      ]);
      expect(hydrated.themes[0]?.distinctQuestionCount).toBe(4);
    });
  });

  it("releases the pre-census reservation when every label and the narrative are reused", async () => {
    const { service, calls } = createService({
      snapshotStore: snapshotStoreFor(priorNarrativeSnapshot({ narrativeReuseCount: 1 })),
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result).toMatchObject({
      kind: "completed",
      report: {
        isFirstCensus: false,
        summary: "Reused narrative summary.",
        narrativeGeneratedAt: "2026-06-15T00:00:00.000Z",
        narrativeReuseCount: 2,
        recommendations: [{ title: "Reused recommendation" }],
        // Caveats come from the same completion as the summary, and the prompt forbids
        // them from restating coverage or counts, so they stay valid for exactly as long
        // as the summary does.
        caveats: ["Visitors rarely mention which plan they are on."],
      },
    });
    expect(calls).toMatchObject({ inference: 0, reserve: 1, commit: 0, release: 1 });
    expect(calls.lifecycle.slice(0, 2)).toEqual(["reserve", "census"]);
    expect(calls.auditEvents.at(-1)).toMatchObject({
      eventType: "audience_pulse.refresh_completed",
      metadata: { narrativeReused: true },
    });
  });

  it("publishes a real first-census signal when no prior snapshot exists", async () => {
    const { service } = createService({
      censusServiceFactory: {
        create: () => ({
          run: async () => Object.assign(censusResult(), { isFirstCensus: true }),
        } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    await expect(service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
      .resolves.toMatchObject({ kind: "completed", report: { isFirstCensus: true } });
  });

  it("does not call a retry the first census when topics survived a run whose snapshot write failed", async () => {
    const { service } = createService({
      snapshotStore: snapshotStoreFor(null),
      censusServiceFactory: {
        create: () => ({
          run: async () => Object.assign(censusResult(), { isFirstCensus: false }),
        } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    await expect(service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
      .resolves.toMatchObject({ kind: "completed", report: { isFirstCensus: false } });
  });

  it("persists the current census run id on a generated report", async () => {
    let savedReport: AudiencePulseStoredReport | undefined;
    const { service } = createService({
      snapshotStore: {
        async find() { return null; },
        async replace(input) {
          savedReport = input.report;
          return { ...input, revision: "revision-1" };
        },
        async invalidate() { return true; },
      },
    });

    await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(savedReport?.censusRunId).toBe("run-1");
  });

  it("commits the pre-census reservation when naming ran but the narrative was reused", async () => {
    const { service, calls } = createService({
      snapshotStore: snapshotStoreFor(priorNarrativeSnapshot()),
      censusServiceFactory: {
        create: () => ({
          run: async (input: { onModelCallIssued?: () => void }) => {
            input.onModelCallIssued?.();
            return { ...censusResultWithDissolved([]), namingCallsIssued: 1 };
          },
        } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    await expect(service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
      .resolves.toMatchObject({ kind: "completed", report: { summary: "Reused narrative summary." } });
    expect(calls).toMatchObject({ inference: 0, reserve: 1, commit: 1, release: 0 });
  });

  it("commits when the census reports a naming call before a later census failure", async () => {
    const censusFailure = new Error("later cluster failed");
    const { service, calls } = createService({
      censusServiceFactory: {
        create: () => ({
          run: async (input: { onModelCallIssued?: () => void }) => {
            input.onModelCallIssued?.();
            throw censusFailure;
          },
        } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    await expect(service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
      .resolves.toEqual({ kind: "unavailable", reason: "provider" });
    expect(calls).toMatchObject({ inference: 0, reserve: 1, commit: 1, release: 0, leaseRelease: 1 });
  });

  it("releases when the census fails before issuing any model call", async () => {
    const { service, calls } = createService({
      censusServiceFactory: {
        create: () => ({
          run: async () => { throw new Error("clustering failed before naming"); },
        } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    await expect(service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
      .resolves.toEqual({ kind: "unavailable", reason: "provider" });
    expect(calls).toMatchObject({ inference: 0, reserve: 1, commit: 0, release: 1, leaseRelease: 1 });
  });

  it("commits when a narrative request fails after it is dispatched", async () => {
    const { service, calls } = createService({
      inferenceFactory: {
        async create() {
          return {
            metadata: { capability: "chat", provider: "openai", model: "test" },
            async complete(request) {
              if (request.dispatchRecord) request.dispatchRecord.dispatched = true;
              throw new Error("provider failed after dispatch");
            },
            stream() { throw new Error("not used"); },
          };
        },
      },
    });

    await expect(service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
      .resolves.toEqual({ kind: "unavailable", reason: "provider" });
    expect(calls).toMatchObject({ reserve: 1, commit: 1, release: 0, leaseRelease: 1 });
  });

  it("releases when cancellation wins during narrative provider request preparation", async () => {
    let finishPreparation!: () => void;
    let markPreparationStarted!: () => void;
    const preparationStarted = new Promise<void>((resolve) => {
      markPreparationStarted = resolve;
    });
    const preparation = new Promise<void>((resolve) => {
      finishPreparation = resolve;
    });
    const controller = new AbortController();
    const { service, calls } = createService({
      inferenceFactory: {
        async create() {
          return {
            metadata: { capability: "chat", provider: "openai", model: "test" },
            async complete(request: ModelInferenceRequest) {
              calls.inference += 1;
              markPreparationStarted();
              await preparation;
              if (request.signal?.aborted) {
                throw Object.assign(new Error("aborted during provider request preparation"), { name: "AbortError" });
              }
              if (request.dispatchRecord) request.dispatchRecord.dispatched = true;
              return { text: modelResponse };
            },
            stream() { throw new Error("not used"); },
          };
        },
      },
    });

    const refresh = service.refresh({
      accountId: ACCOUNT_ID,
      userId: USER_ID,
      workspaceId: WORKSPACE_ID,
      signal: controller.signal,
    });
    await preparationStarted;
    controller.abort();
    finishPreparation();

    await expect(refresh).resolves.toEqual({ kind: "unavailable", reason: "cancelled" });
    expect(calls).toMatchObject({ reserve: 1, commit: 0, release: 1, leaseRelease: 1 });
  });

  it("regenerates when the saved narrative belongs to a different census baseline", async () => {
    const snapshot = priorNarrativeSnapshot();
    (snapshot.report as AudiencePulseStoredReport & { censusRunId: string }).censusRunId = "run-before-snapshot-failure";
    const mismatchedCensus = Object.assign(censusResult(), {
      membershipBaselineRunId: "run-after-snapshot-failure",
    });
    const { service, calls } = createService({
      snapshotStore: snapshotStoreFor(snapshot),
      censusServiceFactory: {
        create: () => ({ run: async () => mismatchedCensus } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(calls).toMatchObject({ inference: 1, commit: 1, release: 0 });
  });

  it("does not start the census when usage capacity cannot be reserved", async () => {
    const { service, calls } = createService({
      snapshotStore: snapshotStoreFor(priorNarrativeSnapshot()),
      usageLimitPolicy: {
        async reserveAnswer() {
          // Mirrors the real policy, which throws an Error carrying the code rather
          // than a bare object (see `CopilotUsageLimitReachedError`).
          throw Object.assign(new Error("usage limit reached"), { code: "usage_limit_exceeded" });
        },
        async reserveDocument() { throw new Error("not used"); },
        async reserveIndexedStorage() { throw new Error("not used"); },
        async reserveMonthlyIndexedContent() { throw new Error("not used"); },
        async recordVoiceTime() { throw new Error("not used"); },
      },
    });

    await expect(service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
      .resolves.toEqual({ kind: "usage_limited" });
    expect(calls).toMatchObject({ inference: 0, censusRun: 0, commit: 0, release: 0 });
    expect(calls.auditEvents.at(-1)).toMatchObject({
      eventType: "audience_pulse.refresh_failed",
      metadata: { outcome: "usage_limited", narrativeReused: false },
    });
  });

  it("surfaces an accounting failure when a free reuse reservation cannot be released", async () => {
    let reserveCalls = 0;
    let releaseCalls = 0;
    const { service, calls } = createService({
      snapshotStore: snapshotStoreFor(priorNarrativeSnapshot()),
      censusServiceFactory: {
        create: () => ({ run: async () => censusResultWithDissolved([]) } as unknown as CensusService),
      } satisfies CensusServiceFactory,
      usageLimitPolicy: {
        async reserveAnswer() {
          reserveCalls += 1;
          return {
            async commit() { throw new Error("not used"); },
            async release() {
              releaseCalls += 1;
              throw new Error("unused reservation release failed");
            },
          };
        },
        async reserveDocument() { throw new Error("not used"); },
        async reserveIndexedStorage() { throw new Error("not used"); },
        async reserveMonthlyIndexedContent() { throw new Error("not used"); },
        async recordVoiceTime() { throw new Error("not used"); },
      },
    });

    await expect(service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
      .rejects.toThrow("unused reservation release failed");
    expect({ reserveCalls, releaseCalls }).toEqual({ reserveCalls: 1, releaseCalls: 1 });
    expect(calls).toMatchObject({ inference: 0, commit: 0 });
    expect(calls.auditEvents.at(-1)).toMatchObject({
      eventType: "audience_pulse.refresh_failed",
      metadata: { outcome: "internal", narrativeReused: true },
    });
  });

  it("reuses a stable legacy narrative with report time as its provenance baseline", async () => {
    const snapshot = priorNarrativeSnapshot();
    const legacyReport = snapshot.report as unknown as Record<string, unknown>;
    delete legacyReport.narrativeGeneratedAt;
    delete legacyReport.narrativeReuseCount;
    const { service, calls } = createService({
      snapshotStore: snapshotStoreFor(snapshot),
      censusServiceFactory: {
        create: () => ({ run: async () => censusResultWithDissolved([]) } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result).toMatchObject({
      kind: "completed",
      report: {
        narrativeGeneratedAt: "2026-07-01T00:00:00.000Z",
        narrativeReuseCount: 1,
      },
    });
    expect(calls).toMatchObject({ inference: 0, reserve: 1, commit: 0, release: 1 });
  });

  it("regenerates when the prior narrative has reached the consecutive reuse cap", async () => {
    const { service, calls } = createService({
      snapshotStore: snapshotStoreFor(priorNarrativeSnapshot({
        narrativeReuseCount: AUDIENCE_PULSE_NARRATIVE_MAX_CONSECUTIVE_REUSES,
      })),
      censusServiceFactory: {
        create: () => ({ run: async () => censusResultWithDissolved([]) } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result).toMatchObject({
      kind: "completed",
      report: {
        summary: "Visitors ask about subscription changes.",
        narrativeGeneratedAt: "2026-08-01T00:00:00.000Z",
        narrativeReuseCount: 0,
        narrativeReuseMaxDrift: AUDIENCE_PULSE_NARRATIVE_REUSE_MAX_DRIFT,
      },
    });
    expect(calls).toMatchObject({ inference: 1, commit: 1, release: 0 });
  });

  it("regenerates when the prior snapshot has no non-empty summary", async () => {
    const { service, calls } = createService({
      snapshotStore: snapshotStoreFor(priorNarrativeSnapshot({ summary: "  " })),
      censusServiceFactory: {
        create: () => ({ run: async () => censusResultWithDissolved([]) } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result).toMatchObject({ kind: "completed", report: { summary: "Visitors ask about subscription changes." } });
    expect(calls).toMatchObject({ inference: 1, reserve: 1, commit: 1, release: 0 });
  });

  it("regenerates when a current topic did not survive", async () => {
    const changedCensus = censusResultWithDissolved([]);
    changedCensus.topics[0].transition = {
      kind: "emerged",
      parentTopicIds: [],
      viaCentroidFallback: false,
      membershipOverlap: null,
    };
    const { service, calls } = createService({
      snapshotStore: snapshotStoreFor(priorNarrativeSnapshot()),
      censusServiceFactory: {
        create: () => ({ run: async () => changedCensus } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(calls).toMatchObject({ inference: 1, commit: 1, release: 0 });
  });

  it("regenerates when a survived topic was matched only by centroid fallback", async () => {
    const changedCensus = censusResultWithDissolved([]);
    changedCensus.topics[0].transition = {
      kind: "survived",
      parentTopicIds: ["topic-1"],
      viaCentroidFallback: true,
      membershipOverlap: null,
    };
    const { service, calls } = createService({
      snapshotStore: snapshotStoreFor(priorNarrativeSnapshot()),
      censusServiceFactory: {
        create: () => ({ run: async () => changedCensus } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(calls).toMatchObject({ inference: 1, commit: 1, release: 0 });
  });

  it("regenerates when prior theme evidence is no longer in the same topic", async () => {
    const replacementEvidence = [3, 4].map((ordinal) => ({
      ...history().evidence[0],
      id: `evidence-${ordinal}`,
      reference: {
        messageId: `aaaaaaaa-aaaa-aaaa-aaaa-${String(ordinal).padStart(12, "0")}`,
        conversationId: `bbbbbbbb-bbbb-bbbb-bbbb-${String(ordinal).padStart(12, "0")}`,
      },
      question: `Replacement question ${ordinal}`,
    }));
    const currentHistory = {
      ...history(),
      coverage: { populationSize: 4, sampleSize: 4, sampled: false },
      evidence: [...history().evidence, ...replacementEvidence],
    };
    const snapshot = priorNarrativeSnapshot({ recommendations: [] });
    snapshot.report.coverage = { populationSize: 4, sampleSize: 4, sampled: false, facetReadyQuestionCount: 4 };
    snapshot.report.unclassifiedQuestionCount = 2;
    snapshot.report.themes[0].share = 0.5;
    const changedCensus = censusResultWithDissolved([]);
    changedCensus.populationSize = 4;
    changedCensus.unclassifiedCount = 2;
    changedCensus.facetReadyQuestionCount = 4;
    changedCensus.topics[0] = {
      ...changedCensus.topics[0],
      memberIds: replacementEvidence.map((item) => item.id),
      share: 0.5,
    };
    const { service, calls } = createService({
      historySource: {
        async read() { return currentHistory; },
        async listEligibleQuestionIds() { return []; },
        async readPeriodOutcomes() { return []; },
        async rehydrate() { return new Map(); },
        async readEvidenceAnchor() { return null; },
      },
      snapshotStore: snapshotStoreFor(snapshot),
      censusServiceFactory: {
        create: () => ({ run: async () => changedCensus } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(calls).toMatchObject({ inference: 1, commit: 1, release: 0 });
  });

  it("regenerates when full topic membership overlap falls below the reuse threshold", async () => {
    const retained = Array.from({ length: 12 }, (_unused, index) => ({
      ...history().evidence[index % 2],
      id: `retained-${index + 1}`,
      reference: { messageId: `retained-message-${index + 1}`, conversationId: `retained-conversation-${index + 1}` },
      question: `Retained question ${index + 1}`,
      contentGapEligible: false,
    }));
    const replacements = Array.from({ length: 88 }, (_unused, index) => ({
      ...history().evidence[index % 2],
      id: `replacement-${index + 1}`,
      reference: { messageId: `replacement-message-${index + 1}`, conversationId: `replacement-conversation-${index + 1}` },
      question: `Unrelated replacement ${index + 1}`,
      contentGapEligible: false,
    }));
    const evidence = [...retained, ...replacements];
    const snapshot = priorNarrativeSnapshot({ memberCount: 100, recommendations: [] });
    snapshot.report.coverage = { populationSize: 100, sampleSize: 100, sampled: false, facetReadyQuestionCount: 100 };
    snapshot.report.themes[0] = {
      ...snapshot.report.themes[0],
      evidenceIds: retained.map((item) => item.id),
      memberCount: 100,
      share: 1,
    };
    snapshot.report.contentGaps = [];
    const { service, calls } = createService({
      historySource: {
        async read() {
          return {
            ...history(),
            coverage: { populationSize: 100, sampleSize: 100, sampled: false },
            evidence,
          };
        },
        async listEligibleQuestionIds() { return []; },
        async readPeriodOutcomes() { return []; },
        async rehydrate() { return new Map(); },
        async readEvidenceAnchor() { return null; },
      },
      snapshotStore: snapshotStoreFor(snapshot),
      censusServiceFactory: {
        create: () => ({ run: async () => ({
          ...censusResultWithDissolved([]),
          populationSize: 100,
          facetReadyQuestionCount: 100,
          topics: [{
            ...censusResult().topics[0],
            memberIds: evidence.map((item) => item.id),
            memberCount: 100,
            transition: {
              kind: "survived",
              parentTopicIds: ["topic-1"],
              viaCentroidFallback: false,
              membershipOverlap: 0.12,
            },
          }],
        }) } as unknown as CensusService),
      } satisfies CensusServiceFactory,
      inferenceFactory: {
        async create() {
          return {
            metadata: { capability: "chat", provider: "openai", model: "test" },
            async complete(request) {
              if (request.dispatchRecord) request.dispatchRecord.dispatched = true;
              calls.inference += 1;
              return { text: JSON.stringify({ summary: "Membership changed.", themes: [], recommendations: {}, caveats: [] }) };
            },
            stream() { throw new Error("not used"); },
          };
        },
      },
    });

    await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(calls).toMatchObject({ inference: 1, commit: 1, release: 0 });
  });

  it("regenerates when recommendation evidence moved to another topic", async () => {
    const evidence = Array.from({ length: 26 }, (_unused, index) => ({
      ...history().evidence[index % 2],
      id: `evidence-${index + 1}`,
      reference: {
        messageId: `aaaaaaaa-aaaa-aaaa-aaaa-${String(index + 1).padStart(12, "0")}`,
        conversationId: `bbbbbbbb-bbbb-bbbb-bbbb-${String(index + 1).padStart(12, "0")}`,
      },
      question: `Question ${index + 1}`,
    }));
    const currentHistory = {
      ...history(),
      coverage: { populationSize: 26, sampleSize: 26, sampled: false },
      evidence,
    };
    const snapshot = priorNarrativeSnapshot({
      memberCount: 13,
      recommendations: [{
        ...priorNarrativeSnapshot().report.recommendations[0],
        evidenceIds: ["evidence-12", "evidence-13"],
      }],
    });
    snapshot.report.coverage = { populationSize: 26, sampleSize: 26, sampled: false, facetReadyQuestionCount: 26 };
    snapshot.report.themes[0].evidenceIds = evidence.slice(0, 12).map((item) => item.id);
    snapshot.report.themes[0].share = 0.5;
    snapshot.report.themes.push({
      ...snapshot.report.themes[0],
      id: "topic-2",
      title: "Billing questions",
      evidenceIds: evidence.slice(13, 25).map((item) => item.id),
    });
    snapshot.report.contentGaps = [
      { themeId: "topic-1", eligibleEvidenceCount: 13, distinctConversationCount: 13 },
      { themeId: "topic-2", eligibleEvidenceCount: 13, distinctConversationCount: 13 },
    ];
    const changedCensus: CensusRunResult = {
      ...censusResultWithDissolved([]),
      populationSize: 26,
      unclassifiedCount: 0,
      facetReadyQuestionCount: 26,
      topics: [
        {
          ...censusResult().topics[0],
          memberIds: [...evidence.slice(0, 12).map((item) => item.id), "evidence-26"],
          memberCount: 13,
          share: 0.5,
        },
        {
          ...censusResult().topics[0],
          topicId: "topic-2",
          title: "Billing questions",
          memberIds: [...evidence.slice(13, 25).map((item) => item.id), "evidence-13"],
          memberCount: 13,
          share: 0.5,
          transition: {
            kind: "survived",
            parentTopicIds: ["topic-2"],
            viaCentroidFallback: false,
            membershipOverlap: 1,
          },
        },
      ],
    };
    const { service, calls } = createService({
      historySource: {
        async read() { return currentHistory; },
        async listEligibleQuestionIds() { return []; },
        async readPeriodOutcomes() { return []; },
        async rehydrate() { return new Map(); },
        async readEvidenceAnchor() { return null; },
      },
      snapshotStore: snapshotStoreFor(snapshot),
      censusServiceFactory: {
        create: () => ({ run: async () => changedCensus } as unknown as CensusService),
      } satisfies CensusServiceFactory,
      inferenceFactory: {
        async create() {
          return {
            metadata: { capability: "chat", provider: "openai", model: "test" },
            async complete(request) {
              if (request.dispatchRecord) request.dispatchRecord.dispatched = true;
              calls.inference += 1;
              return { text: JSON.stringify({
                summary: "Current summary.",
                themes: [],
                recommendations: { "0": recommendationCopy(0), "1": recommendationCopy(1) },
                caveats: [],
              }) };
            },
            stream() { throw new Error("not used"); },
          };
        },
      },
    });

    await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(calls).toMatchObject({ inference: 1, commit: 1, release: 0 });
  });

  it("regenerates when stored recommendation evidence differs from the current selector output", async () => {
    const snapshot = priorNarrativeSnapshot({ recommendations: [{
      ...priorNarrativeSnapshot().report.recommendations[0],
      evidenceIds: ["evidence-2", "evidence-1"],
    }] });
    const { service, calls } = createService({
      snapshotStore: snapshotStoreFor(snapshot),
      censusServiceFactory: {
        create: () => ({ run: async () => censusResultWithDissolved([]) } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(calls).toMatchObject({ inference: 1, commit: 1, release: 0 });
  });

  it("regenerates when a partially facet-ready run still contains a topic", async () => {
    const changedCensus = censusResultWithDissolved([]);
    changedCensus.fullyFacetReady = false;
    const { service, calls } = createService({
      snapshotStore: snapshotStoreFor(priorNarrativeSnapshot()),
      censusServiceFactory: {
        create: () => ({ run: async () => changedCensus } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(calls).toMatchObject({ inference: 1, commit: 1, release: 0 });
  });

  it("regenerates when a fully facet-ready run produces no topics", async () => {
    const snapshot = priorNarrativeSnapshot({ recommendations: [] });
    snapshot.report.contentGaps = [];
    snapshot.report.unclassifiedQuestionCount = 2;
    const changedCensus = censusResultWithDissolved([]);
    changedCensus.unclassifiedCount = 2;
    changedCensus.topics = [];
    const { service, calls } = createService({
      snapshotStore: snapshotStoreFor(snapshot),
      censusServiceFactory: {
        create: () => ({ run: async () => changedCensus } as unknown as CensusService),
      } satisfies CensusServiceFactory,
      inferenceFactory: {
        async create() {
          return {
            metadata: { capability: "chat", provider: "openai", model: "test" },
            async complete(request) {
              if (request.dispatchRecord) request.dispatchRecord.dispatched = true;
              calls.inference += 1;
              return { text: JSON.stringify({ summary: "No recurring topics.", themes: [], recommendations: {}, caveats: [] }) };
            },
            stream() { throw new Error("not used"); },
          };
        },
      },
    });

    await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(calls).toMatchObject({ inference: 1, commit: 1, release: 0 });
  });

  it("regenerates when a topic dissolved in the census run", async () => {
    const { service, calls } = createService({
      snapshotStore: snapshotStoreFor(priorNarrativeSnapshot()),
      censusServiceFactory: {
        create: () => ({
          run: async () => censusResultWithDissolved([{ id: "dissolved-topic", title: "Former topic" }]),
        } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result).toMatchObject({
      kind: "completed",
      report: { dissolvedTopics: [{ id: "dissolved-topic", title: "Former topic" }] },
    });
    expect(calls).toMatchObject({ inference: 1, commit: 1, release: 0 });
  });

  it("regenerates when the ordered narrative topic set changes at the display cap", async () => {
    const priorCounts = [109, 108, 107, 106, 105, 104, 103, 102, 101];
    const currentCounts = [109, 108, 107, 106, 105, 104, 103, 101, 102];
    const population = currentCounts.flatMap((count, topicIndex) =>
      Array.from({ length: count }, (_unused, memberIndex) => ({
        id: `topic-${topicIndex + 1}-evidence-${memberIndex + 1}`,
        reference: {
          messageId: `topic-${topicIndex + 1}-message-${memberIndex + 1}`,
          conversationId: `topic-${topicIndex + 1}-conversation-${memberIndex + 1}`,
        },
        question: `Question ${memberIndex + 1} for topic ${topicIndex + 1}`,
        weekStart: "2026-06-29T00:00:00.000Z",
        day: "2026-07-01",
        channel: null,
        grounding: "no_support" as const,
        contentGapEligible: true,
      })),
    );
    const populationSize = population.length;
    const currentTopics = currentCounts.map((memberCount, index) => ({
      topicId: `topic-${index + 1}`,
      title: `Topic ${index + 1}`,
      description: `Questions for topic ${index + 1}.`,
      memberIds: population
        .filter((item) => item.id.startsWith(`topic-${index + 1}-evidence-`))
        .map((item) => item.id),
      memberCount,
      share: memberCount / populationSize,
      transition: {
        kind: "survived" as const,
        parentTopicIds: [`topic-${index + 1}`],
        viaCentroidFallback: false,
        membershipOverlap: 1,
      },
    }));
    const snapshot = priorNarrativeSnapshot();
    snapshot.report.coverage = {
      populationSize,
      sampleSize: populationSize,
      sampled: false,
      facetReadyQuestionCount: populationSize,
    };
    snapshot.report.themes = priorCounts.map((memberCount, index) => ({
      id: `topic-${index + 1}`,
      title: `Topic ${index + 1}`,
      description: `Questions for topic ${index + 1}.`,
      evidenceIds: [`topic-${index + 1}-evidence-1`, `topic-${index + 1}-evidence-2`],
      memberCount,
      previousMemberCount: null,
      previousShare: null,
      transition: {
        kind: "survived" as const,
        parentTopicIds: [`topic-${index + 1}`],
        viaCentroidFallback: false,
        membershipOverlap: 1,
      },
      share: memberCount / populationSize,
      weeklyPulse: [],
      grounding: {
        grounded: 0,
        degraded: 0,
        noSupport: memberCount,
        unknown: 0,
        contentGapEligible: memberCount,
      },
    }));
    snapshot.report.contentGaps = priorCounts.map((_count, index) => ({
      themeId: `topic-${index + 1}`,
      eligibleEvidenceCount: priorCounts[index],
      distinctConversationCount: priorCounts[index],
    }));
    snapshot.report.recommendations = priorCounts.slice(0, AUDIENCE_PULSE_SUMMARY_MAX_TOPICS).map((_count, index) => ({
      id: `recommendation-${index + 1}`,
      themeId: `topic-${index + 1}`,
      title: `Prior recommendation ${index + 1}`,
      rationale: `Prior rationale ${index + 1}`,
      questions: [`Prior question ${index + 1}`],
      evidenceIds: [`topic-${index + 1}-evidence-1`, `topic-${index + 1}-evidence-2`],
    }));
    const { service, calls } = createService({
      historySource: {
        async read() {
          return {
            ...history(),
            coverage: { populationSize, sampleSize: populationSize, sampled: false },
            evidence: population,
          };
        },
        async listEligibleQuestionIds() { return []; },
        async readPeriodOutcomes() { return []; },
        async rehydrate() { return new Map(); },
        async readEvidenceAnchor() { return null; },
      },
      snapshotStore: snapshotStoreFor(snapshot),
      censusServiceFactory: {
        create: () => ({ run: async () => ({
          ...censusResult(),
          populationSize,
          facetReadyQuestionCount: populationSize,
          topics: currentTopics,
        }) } as unknown as CensusService),
      } satisfies CensusServiceFactory,
      inferenceFactory: {
        async create() {
          return {
            metadata: { capability: "chat", provider: "openai", model: "test" },
            async complete(request) {
              if (request.dispatchRecord) request.dispatchRecord.dispatched = true;
              calls.inference += 1;
              return {
                text: JSON.stringify({
                  summary: "The eighth-ranked topic changed.",
                  themes: [],
                  recommendations: Object.fromEntries(
                    Array.from({ length: AUDIENCE_PULSE_SUMMARY_MAX_TOPICS }, (_unused, index) => [
                      String(index),
                      recommendationCopy(index),
                    ]),
                  ),
                  caveats: [],
                }),
              };
            },
            stream() { throw new Error("not used"); },
          };
        },
      },
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result).toMatchObject({
      kind: "completed",
      report: { recommendations: expect.arrayContaining([expect.objectContaining({ themeId: "topic-9" })]) },
    });
    expect(calls).toMatchObject({ inference: 1, commit: 1, release: 0 });
  });

  it("ignores ratio drift when a survived topic moves by less than the absolute noise floor", async () => {
    const { service, calls } = createService({
      snapshotStore: snapshotStoreFor(priorNarrativeSnapshot({ memberCount: 3 })),
      censusServiceFactory: {
        create: () => ({ run: async () => censusResultWithDissolved([]) } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(AUDIENCE_PULSE_NARRATIVE_REUSE_MIN_ABSOLUTE_MOVEMENT).toBe(3);
    expect(calls).toMatchObject({ inference: 0, commit: 0, reserve: 1, release: 1 });
  });

  it("regenerates when topic count drift reaches both the ratio and absolute floors", async () => {
    const { service, calls } = createService({
      snapshotStore: snapshotStoreFor(priorNarrativeSnapshot({ memberCount: 5 })),
      censusServiceFactory: {
        create: () => ({ run: async () => censusResultWithDissolved([]) } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(calls).toMatchObject({ inference: 1, commit: 1, release: 0 });
  });

  it("regenerates when topic share drifts even though every count remains below the reuse threshold", async () => {
    const evidence = Array.from({ length: 848 }, (_unused, index) => ({
      id: `evidence-${index + 1}`,
      reference: { messageId: `message-${index + 1}`, conversationId: `conversation-${index + 1}` },
      question: `Question ${index + 1}`,
      weekStart: "2026-06-29T00:00:00.000Z",
      day: "2026-07-01",
      channel: null,
      grounding: "no_support" as const,
      contentGapEligible: true,
    }));
    const currentHistory = {
      ...history(),
      coverage: { populationSize: 848, sampleSize: 848, sampled: false },
      evidence,
    };
    const snapshot = priorNarrativeSnapshot();
    snapshot.report.coverage = { populationSize: 1000, sampleSize: 1000, sampled: false, facetReadyQuestionCount: 1000 };
    snapshot.report.unclassifiedQuestionCount = 100;
    snapshot.report.themes = [
      {
        ...snapshot.report.themes[0],
        id: "topic-2",
        title: "Billing questions",
        evidenceIds: evidence.slice(119, 131).map((item) => item.id),
        memberCount: 800,
        share: 0.8,
      },
      {
        ...snapshot.report.themes[0],
        evidenceIds: evidence.slice(0, 12).map((item) => item.id),
        memberCount: 100,
        share: 0.1,
      },
    ];
    snapshot.report.contentGaps = [
      { themeId: "topic-1", eligibleEvidenceCount: 100, distinctConversationCount: 100 },
      { themeId: "topic-2", eligibleEvidenceCount: 800, distinctConversationCount: 800 },
    ];
    snapshot.report.recommendations[0].evidenceIds = evidence.slice(0, 6).map((item) => item.id);
    const { service, calls } = createService({
      historySource: {
        async read() { return currentHistory; },
        async listEligibleQuestionIds() { return []; },
        async readPeriodOutcomes() { return []; },
        async rehydrate() { return new Map(); },
        async readEvidenceAnchor() { return null; },
      },
      snapshotStore: snapshotStoreFor(snapshot),
      censusServiceFactory: {
        create: () => ({ run: async () => ({
          ...censusResultWithDissolved([]),
          populationSize: 848,
          unclassifiedCount: 81,
          facetReadyQuestionCount: 848,
          topics: [
            { ...censusResult().topics[0], memberIds: evidence.slice(0, 119).map((item) => item.id), memberCount: 119, share: 119 / 848 },
            {
              ...censusResult().topics[0],
              topicId: "topic-2",
              title: "Billing questions",
              memberIds: evidence.slice(119, 767).map((item) => item.id),
              memberCount: 648,
              share: 648 / 848,
              transition: {
                kind: "survived",
                parentTopicIds: ["topic-2"],
                viaCentroidFallback: false,
                membershipOverlap: 1,
              },
            },
          ],
        }) } as unknown as CensusService),
      } satisfies CensusServiceFactory,
      inferenceFactory: {
        async create() {
          return {
            metadata: { capability: "chat", provider: "openai", model: "test" },
            async complete(request) {
              if (request.dispatchRecord) request.dispatchRecord.dispatched = true;
              calls.inference += 1;
              return {
                text: JSON.stringify({
                  summary: "Topic mix shifted.",
                  themes: [],
                  recommendations: { "0": recommendationCopy(0), "1": recommendationCopy(1) },
                  caveats: [],
                }),
              };
            },
            stream() { throw new Error("not used"); },
          };
        },
      },
    });

    await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    // topic-1 changes from 100 / 1000 (10%) to 119 / 848 (about 14%), a 40% share drift.
    expect(calls).toMatchObject({ inference: 1, commit: 1, release: 0 });
  });

  it("regenerates when population drift reaches both floors while topic and unclassified drift do not", async () => {
    const evidence = Array.from({ length: 14 }, (_unused, index) => ({
      ...history().evidence[index % 2],
      id: `population-${index + 1}`,
      reference: {
        messageId: `population-message-${index + 1}`,
        conversationId: `population-conversation-${index + 1}`,
      },
      question: `Population question ${index + 1}`,
      contentGapEligible: false,
    }));
    const snapshot = priorNarrativeSnapshot({ memberCount: 2, recommendations: [] });
    snapshot.report.coverage = { populationSize: 10, sampleSize: 10, sampled: false, facetReadyQuestionCount: 10 };
    snapshot.report.unclassifiedQuestionCount = 8;
    snapshot.report.themes[0] = {
      ...snapshot.report.themes[0],
      evidenceIds: evidence.slice(0, 2).map((item) => item.id),
      memberCount: 2,
      share: 0.2,
    };
    snapshot.report.contentGaps = [];
    const { service, calls } = createService({
      historySource: {
        async read() {
          return {
            ...history(),
            coverage: { populationSize: 14, sampleSize: 14, sampled: false },
            evidence,
          };
        },
        async listEligibleQuestionIds() { return []; },
        async readPeriodOutcomes() { return []; },
        async rehydrate() { return new Map(); },
        async readEvidenceAnchor() { return null; },
      },
      snapshotStore: snapshotStoreFor(snapshot),
      censusServiceFactory: {
        create: () => ({ run: async () => ({
          ...censusResultWithDissolved([]),
          populationSize: 14,
          unclassifiedCount: 10,
          facetReadyQuestionCount: 14,
          topics: [{
            ...censusResult().topics[0],
            memberIds: evidence.slice(0, 4).map((item) => item.id),
            memberCount: 4,
            share: 4 / 14,
          }],
        }) } as unknown as CensusService),
      } satisfies CensusServiceFactory,
      inferenceFactory: {
        async create() {
          return {
            metadata: { capability: "chat", provider: "openai", model: "test" },
            async complete(request) {
              if (request.dispatchRecord) request.dispatchRecord.dispatched = true;
              calls.inference += 1;
              return { text: JSON.stringify({ summary: "Population changed.", themes: [], recommendations: {}, caveats: [] }) };
            },
            stream() { throw new Error("not used"); },
          };
        },
      },
    });

    await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(calls).toMatchObject({ inference: 1, commit: 1, release: 0 });
  });

  it("ignores population ratio drift below the absolute noise floor", async () => {
    const currentHistory = {
      ...history(),
      coverage: { populationSize: 3, sampleSize: 3, sampled: false },
      evidence: [...history().evidence, {
        id: "evidence-unclassified",
        reference: { messageId: "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee", conversationId: "ffffffff-ffff-ffff-ffff-ffffffffffff" },
        question: "A one-off question outside this topic.",
        weekStart: "2026-06-29T00:00:00.000Z",
        day: "2026-07-01",
        channel: null,
        grounding: "unknown" as const,
        contentGapEligible: false,
      }],
    };
    const snapshot = priorNarrativeSnapshot();
    snapshot.report.coverage.populationSize = 2;
    snapshot.report.unclassifiedQuestionCount = 1;
    snapshot.report.themes[0].share = 2 / 3;
    const { service, calls } = createService({
      historySource: {
        async read() { return currentHistory; },
        async listEligibleQuestionIds() { return []; },
        async readPeriodOutcomes() { return []; },
        async rehydrate() { return new Map(); },
        async readEvidenceAnchor() { return null; },
      },
      snapshotStore: snapshotStoreFor(snapshot),
      censusServiceFactory: {
        create: () => ({ run: async () => ({
          ...censusResultWithDissolved([]),
          populationSize: 3,
          unclassifiedCount: 1,
          facetReadyQuestionCount: 3,
        }) } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(calls).toMatchObject({ inference: 0, commit: 0, reserve: 1, release: 1 });
  });

  it("ignores unclassified ratio drift below the absolute noise floor", async () => {
    const currentHistory = {
      ...history(),
      coverage: { populationSize: 4, sampleSize: 4, sampled: false },
      evidence: [...history().evidence, ...[3, 4].map((ordinal) => ({
        id: `evidence-unclassified-${ordinal}`,
        reference: {
          messageId: `eeeeeeee-eeee-eeee-eeee-${String(ordinal).padStart(12, "0")}`,
          conversationId: `ffffffff-ffff-ffff-ffff-${String(ordinal).padStart(12, "0")}`,
        },
        question: `A one-off question ${ordinal}.`,
        weekStart: "2026-06-29T00:00:00.000Z",
        day: "2026-07-01",
        channel: null,
        grounding: "unknown" as const,
        contentGapEligible: false,
      }))],
    };
    const snapshot = priorNarrativeSnapshot();
    snapshot.report.coverage.populationSize = 4;
    snapshot.report.coverage.sampleSize = 4;
    snapshot.report.unclassifiedQuestionCount = 0;
    snapshot.report.themes[0].share = 0.5;
    const { service, calls } = createService({
      historySource: {
        async read() { return currentHistory; },
        async listEligibleQuestionIds() { return []; },
        async readPeriodOutcomes() { return []; },
        async rehydrate() { return new Map(); },
        async readEvidenceAnchor() { return null; },
      },
      snapshotStore: snapshotStoreFor(snapshot),
      censusServiceFactory: {
        create: () => ({ run: async () => ({
          ...censusResultWithDissolved([]),
          populationSize: 4,
          unclassifiedCount: 2,
          facetReadyQuestionCount: 4,
        }) } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(calls).toMatchObject({ inference: 0, commit: 0, reserve: 1, release: 1 });
  });

  it("regenerates when unclassified drift reaches both the ratio and absolute floors", async () => {
    const extraEvidence = Array.from({ length: 3 }, (_unused, index) => ({
      id: `unclassified-floor-${index + 1}`,
      reference: {
        messageId: `unclassified-message-${index + 1}`,
        conversationId: `unclassified-conversation-${index + 1}`,
      },
      question: `One-off question ${index + 1}`,
      weekStart: "2026-06-29T00:00:00.000Z",
      day: "2026-07-01",
      channel: null,
      grounding: "unknown" as const,
      contentGapEligible: false,
    }));
    const currentHistory = {
      ...history(),
      coverage: { populationSize: 5, sampleSize: 5, sampled: false },
      evidence: [...history().evidence, ...extraEvidence],
    };
    const snapshot = priorNarrativeSnapshot();
    snapshot.report.coverage = { populationSize: 5, sampleSize: 5, sampled: false, facetReadyQuestionCount: 5 };
    snapshot.report.themes[0].share = 2 / 5;
    const { service, calls } = createService({
      historySource: {
        async read() { return currentHistory; },
        async listEligibleQuestionIds() { return []; },
        async readPeriodOutcomes() { return []; },
        async rehydrate() { return new Map(); },
        async readEvidenceAnchor() { return null; },
      },
      snapshotStore: snapshotStoreFor(snapshot),
      censusServiceFactory: {
        create: () => ({ run: async () => ({
          ...censusResultWithDissolved([]),
          populationSize: 5,
          unclassifiedCount: 3,
          facetReadyQuestionCount: 5,
          topics: [{ ...censusResult().topics[0], share: 2 / 5 }],
        }) } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(calls).toMatchObject({ inference: 1, commit: 1, release: 0 });
  });

  it("regenerates when a current content gap has closed", async () => {
    const closedGapHistory = {
      ...history(),
      evidence: history().evidence.map((evidence) => ({ ...evidence, contentGapEligible: false })),
    };
    const { service, calls } = createService({
      historySource: {
        async read() { return closedGapHistory; },
        async listEligibleQuestionIds() { return []; },
        async readPeriodOutcomes() { return []; },
        async rehydrate() { return new Map(); },
        async readEvidenceAnchor() { return null; },
      },
      snapshotStore: snapshotStoreFor(priorNarrativeSnapshot()),
      censusServiceFactory: {
        create: () => ({ run: async () => censusResultWithDissolved([]) } as unknown as CensusService),
      } satisfies CensusServiceFactory,
      inferenceFactory: {
        async create() {
          return {
            metadata: { capability: "chat", provider: "openai", model: "test" },
            async complete(request) {
              if (request.dispatchRecord) request.dispatchRecord.dispatched = true;
              calls.inference += 1;
              return { text: JSON.stringify({ summary: "The gap closed.", themes: [], recommendations: {}, caveats: [] }) };
            },
            stream() { throw new Error("not used"); },
          };
        },
      },
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result).toMatchObject({ kind: "completed", report: { recommendations: [] } });
    expect(calls).toMatchObject({ inference: 1, commit: 1, release: 0 });
  });

  it("regenerates when a current content gap has newly opened", async () => {
    const snapshot = priorNarrativeSnapshot({ recommendations: [] });
    snapshot.report.contentGaps = [];
    const { service, calls } = createService({
      snapshotStore: snapshotStoreFor(snapshot),
      censusServiceFactory: {
        create: () => ({ run: async () => censusResultWithDissolved([]) } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(calls).toMatchObject({ inference: 1, commit: 1, release: 0 });
  });

  it("regenerates when a survived topic has no prior report member count", async () => {
    const snapshot = priorNarrativeSnapshot();
    snapshot.report.themes = [];
    const { service, calls } = createService({
      snapshotStore: snapshotStoreFor(snapshot),
      censusServiceFactory: {
        create: () => ({ run: async () => censusResultWithDissolved([]) } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(calls).toMatchObject({ inference: 1, commit: 1, release: 0 });
  });

  it("regenerates when a reused recommendation references evidence outside the current window", async () => {
    const { service, calls } = createService({
      snapshotStore: snapshotStoreFor(priorNarrativeSnapshot({ recommendations: [{
        id: "recommendation-1",
        themeId: "topic-1",
        title: "Expired recommendation",
        rationale: "Its source left the current analysis window.",
        questions: ["How do I change a plan?"],
        evidenceIds: ["expired-evidence"],
      }] })),
      censusServiceFactory: {
        create: () => ({ run: async () => censusResultWithDissolved([]) } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result).toMatchObject({
      kind: "completed",
      report: { recommendations: [{ title: "Document topic 1" }] },
    });
    expect(calls).toMatchObject({ inference: 1, commit: 1, release: 0 });
  });

  it("regenerates when reused recommendation evidence remains in the window but is no longer content-gap eligible", async () => {
    const currentHistory = {
      ...history(),
      coverage: { populationSize: 4, sampleSize: 4, sampled: false },
      evidence: [
        ...history().evidence.map((item) => ({ ...item, grounding: "grounded" as const, contentGapEligible: false })),
        ...[3, 4].map((ordinal) => ({
          ...history().evidence[0],
          id: `evidence-${ordinal}`,
          reference: { messageId: `message-${ordinal}`, conversationId: `conversation-${ordinal}` },
          question: `New unanswered question ${ordinal}`,
        })),
      ],
    };
    const snapshot = priorNarrativeSnapshot();
    snapshot.report.coverage = { populationSize: 4, sampleSize: 4, sampled: false, facetReadyQuestionCount: 4 };
    snapshot.report.themes[0] = { ...snapshot.report.themes[0], memberCount: 4, share: 1 };
    const { service, calls } = createService({
      historySource: {
        async read() { return currentHistory; },
        async listEligibleQuestionIds() { return []; },
        async readPeriodOutcomes() { return []; },
        async rehydrate() { return new Map(); },
        async readEvidenceAnchor() { return null; },
      },
      snapshotStore: snapshotStoreFor(snapshot),
      censusServiceFactory: {
        create: () => ({ run: async () => ({
          ...censusResultWithDissolved([]),
          populationSize: 4,
          facetReadyQuestionCount: 4,
          topics: [{ ...censusResult().topics[0], memberIds: currentHistory.evidence.map((item) => item.id), memberCount: 4 }],
        }) } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result).toMatchObject({ kind: "completed", report: { recommendations: [{ title: "Document topic 1" }] } });
    expect(calls).toMatchObject({ inference: 1, commit: 1, release: 0 });
  });

  it("samples a regenerated report timestamp after the model completion", async () => {
    let completionFinished = false;
    const beforeCompletion = new Date("2026-08-01T00:00:00.000Z");
    const afterCompletion = new Date("2026-08-01T00:01:00.000Z");
    const { service } = createService({
      now: () => completionFinished ? afterCompletion : beforeCompletion,
      inferenceFactory: {
        async create() {
          return {
            metadata: { capability: "chat", provider: "openai", model: "test" },
            async complete(request) {
              if (request.dispatchRecord) request.dispatchRecord.dispatched = true;
              completionFinished = true;
              return { text: modelResponse };
            },
            stream() { throw new Error("not used"); },
          };
        },
      },
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result).toMatchObject({
      kind: "completed",
      report: {
        generatedAt: afterCompletion.toISOString(),
        narrativeGeneratedAt: afterCompletion.toISOString(),
        narrativeReuseCount: 0,
      },
    });
  });

  it("maps a census-only report integrity failure to an unavailable census result", async () => {
    const { service, calls } = createService({
      censusServiceFactory: {
        create: () => ({ run: async () => ({
          ...censusResult(),
          topics: [{ ...censusResult().topics[0], memberIds: ["evidence-1"], memberCount: 1, share: 0.5 }],
        }) } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    await expect(service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
      .resolves.toEqual({ kind: "unavailable", reason: "census" });
    expect(calls).toMatchObject({ inference: 0, reserve: 1, commit: 0, release: 1, replace: 0 });
    expect(calls.auditEvents.at(-1)).toMatchObject({
      eventType: "audience_pulse.refresh_failed",
      metadata: { outcome: "census" },
    });
  });

  it("weights shown exemplars toward eligible questions from distinct conversations", () => {
    const evidenceById = new Map([
      ["evidence-1", { ...history().evidence[0], id: "evidence-1", reference: { messageId: "message-1", conversationId: "conversation-1" }, contentGapEligible: true }],
      ["evidence-2", { ...history().evidence[1], id: "evidence-2", contentGapEligible: false }],
      ["evidence-3", { ...history().evidence[0], id: "evidence-3", reference: { messageId: "message-3", conversationId: "conversation-1" }, contentGapEligible: true }],
      ["evidence-4", { ...history().evidence[0], id: "evidence-4", reference: { messageId: "message-4", conversationId: "conversation-2" }, contentGapEligible: true }],
      ["evidence-5", { ...history().evidence[0], id: "evidence-5", reference: { messageId: "message-5", conversationId: "conversation-3" }, contentGapEligible: true }],
      ["evidence-6", { ...history().evidence[1], id: "evidence-6", reference: { messageId: "message-6", conversationId: "conversation-4" }, contentGapEligible: false }],
    ]);

    const { shown } = buildSummaryTopics({
      topics: [{
        topicId: "topic-1",
        title: "Topic",
        description: "Description",
        memberIds: ["evidence-1", "evidence-2", "evidence-3", "evidence-4", "evidence-5", "evidence-6"],
        memberCount: 6,
        share: 1,
      }],
      evidenceById,
    });

    expect(shown[0]?.exemplars.map((item) => item.id)).toEqual([
      "evidence-1", "evidence-4", "evidence-5", "evidence-2", "evidence-3", "evidence-6",
    ]);
    expect(shown[0]?.contentGapQualifies).toBe(true);
  });

  it("presents repeated normalized question text once with its occurrence count", () => {
    const report: AudiencePulseStoredReport = {
      period: { start: "2026-07-01T00:00:00.000Z", end: "2026-07-31T00:00:00.000Z" },
      generatedAt: "2026-08-01T00:00:00.000Z",
      isFirstCensus: false,
      narrativeGeneratedAt: "2026-08-01T00:00:00.000Z",
      narrativeReuseCount: 0,
      narrativeReuseMaxDrift: AUDIENCE_PULSE_NARRATIVE_REUSE_MAX_DRIFT,
      coverage: { populationSize: 3, sampleSize: 3, sampled: false, facetReadyQuestionCount: 3 },
      weeklyVolume: [],
      summary: "Summary",
      unclassifiedQuestionCount: 1,
      dissolvedTopics: [],
      themes: [{
        id: "theme-1",
        title: "Plans",
        description: "Visitors ask about plans.",
        evidenceIds: ["evidence-1", "evidence-2"],
        memberCount: 2,
        previousMemberCount: null,
        previousShare: null,
        transition: null,
        share: 2 / 3,
        weeklyPulse: [],
        grounding: { grounded: 0, degraded: 0, noSupport: 2, unknown: 0, contentGapEligible: 2 },
      }],
      contentGaps: [{ themeId: "theme-1", eligibleEvidenceCount: 2, distinctConversationCount: 2 }],
      recommendations: [],
      caveats: [],
    };

    const hydrated = hydrateReport(report, new Map([
      ["evidence-1", {
        evidenceId: "evidence-1",
        conversationId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
        messageId: "11111111-1111-1111-1111-111111111111",
        question: "How do I change my plan?",
      }],
      ["evidence-2", {
        evidenceId: "evidence-2",
        conversationId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
        messageId: "22222222-2222-2222-2222-222222222222",
        question: "  how do I change   my plan?  ",
      }],
      ["evidence-3", {
        evidenceId: "evidence-3",
        conversationId: "cccccccc-cccc-cccc-cccc-cccccccccccc",
        messageId: "33333333-3333-3333-3333-333333333333",
        question: "What does the annual plan include?",
      }],
    ]), new Map());

    expect(hydrated).toMatchObject({
      narrativeReuseMaxDrift: AUDIENCE_PULSE_NARRATIVE_REUSE_MAX_DRIFT,
      dissolvedTopics: [],
      unclassifiedQuestionCount: 1,
      themes: [{
        memberCount: 2,
        share: 2 / 3,
        distinctQuestionCount: 1,
        evidence: [{
          question: "How do I change my plan?",
          occurrenceCount: 2,
        }],
      }],
    });
  });

  describe("topic answers on read", () => {
    const savedReport = (theme: Record<string, unknown>): AudiencePulseStoredReport => ({
      period: { start: "2026-07-01T00:00:00.000Z", end: "2026-07-31T00:00:00.000Z" },
      generatedAt: "2026-08-01T00:00:00.000Z",
      isFirstCensus: false,
      narrativeGeneratedAt: "2026-08-01T00:00:00.000Z",
      narrativeReuseCount: 0,
      narrativeReuseMaxDrift: AUDIENCE_PULSE_NARRATIVE_REUSE_MAX_DRIFT,
      coverage: { populationSize: 5, sampleSize: 5, sampled: false, facetReadyQuestionCount: 5 },
      weeklyVolume: [],
      summary: "Summary",
      unclassifiedQuestionCount: 0,
      dissolvedTopics: [],
      themes: [{
        id: "theme-1",
        title: "Plans",
        description: "Visitors ask about plans.",
        memberCount: 5,
        previousMemberCount: null,
        previousShare: null,
        transition: null,
        share: 1,
        weeklyPulse: [],
        grounding: { grounded: 1, degraded: 1, noSupport: 2, unknown: 1, contentGapEligible: 3 },
        ...theme,
      }],
      contentGaps: [],
      recommendations: [],
      caveats: [],
    } as unknown as AudiencePulseStoredReport);

    const sources = (questions: Record<string, string>) => new Map(Object.entries(questions).map(([evidenceId, question], index) => [
      evidenceId,
      {
        evidenceId,
        conversationId: `aaaaaaaa-aaaa-aaaa-aaaa-00000000000${index}`,
        messageId: `11111111-1111-1111-1111-00000000000${index}`,
        question,
      },
    ]));

    it("passes the stored answers through and merges a repeated question only within one status", () => {
      const answers = { answered: 2, partial: 0, unanswered: 1, unclear: 0, outOfScope: 1, notAssessed: 1 };
      const hydrated = hydrateReport(savedReport({
        evidenceIds: ["e-1", "e-2", "e-3", "e-4", "e-5"],
        answers,
        answerStatusByEvidenceId: {
          "e-1": "unanswered", "e-2": "answered", "e-3": "answered", "e-4": "out_of_scope", "e-5": "not_assessed",
        },
      }), sources({
        "e-1": "Is there parking?",
        "e-2": "Is there parking?",
        "e-3": "  is there   parking? ",
        "e-4": "Can you read my tarot cards?",
        "e-5": "Do you open late?",
      }), new Map());

      expect(hydrated.themes[0]?.answers).toEqual(answers);
      expect(hydrated.themes[0]?.evidence.map(({ question, occurrenceCount, answerStatus }) => ({ question, occurrenceCount, answerStatus })))
        .toEqual([
          { question: "Is there parking?", occurrenceCount: 1, answerStatus: "unanswered" },
          { question: "Is there parking?", occurrenceCount: 2, answerStatus: "answered" },
          { question: "Can you read my tarot cards?", occurrenceCount: 1, answerStatus: "out_of_scope" },
          { question: "Do you open late?", occurrenceCount: 1, answerStatus: "not_assessed" },
        ]);
      expect(hydrated.themes[0]?.distinctQuestionCount).toBe(3);
    });

    it("reads an older snapshot's answers and examples from the same coverage verdicts, scope declines included", () => {
      const hydrated = hydrateReport(savedReport({
        evidenceIds: ["e-3", "e-1", "e-2"],
        coverage: {
          answered: 1, partial: 0, unanswered: 2, unclear: 0, unassessed: 1, legacy: 1,
          reasons: { sufficient_evidence: 1, intentional_scope_boundary: 1, insufficient_evidence: 1 },
        },
        coverageByEvidenceId: {
          "e-1": { availability: "assessed", coverage: "unanswered", reason: "intentional_scope_boundary", schemaVersion: 1, producer: "answer_head" },
          "e-2": { availability: "assessed", coverage: "unanswered", reason: "insufficient_evidence", schemaVersion: 1, producer: "answer_head" },
        },
      }), sources({
        "e-1": "Can you read my tarot cards?",
        "e-2": "Is there parking?",
        "e-3": "Do you open late?",
      }), new Map());

      expect(hydrated.themes[0]?.answers).toEqual({ answered: 1, partial: 0, unanswered: 2, unclear: 0, outOfScope: 0, notAssessed: 2 });
      expect(hydrated.themes[0]?.evidence.map(({ reference, answerStatus }) => [reference, answerStatus])).toEqual([
        ["e-1", "unanswered"],
        ["e-2", "unanswered"],
        ["e-3", "not_assessed"],
      ]);
    });

    it("reads a snapshot saved before answer coverage from its grounding and leaves its examples unlabelled", () => {
      const hydrated = hydrateReport(savedReport({ evidenceIds: ["e-1", "e-2"] }), sources({
        "e-1": "Is there parking?",
        "e-2": "Do you open late?",
      }), new Map());

      expect(hydrated.themes[0]?.answers).toEqual({ answered: 1, partial: 1, unanswered: 2, unclear: 0, outOfScope: 0, notAssessed: 1 });
      expect(hydrated.themes[0]?.evidence.map((item) => "answerStatus" in item)).toEqual([false, false]);
    });
  });

  it("normalizes legacy saved reports that predate census coverage fields", () => {
    const legacyReport = {
      period: { start: "2026-07-01T00:00:00.000Z", end: "2026-07-31T00:00:00.000Z" },
      generatedAt: "2026-08-01T00:00:00.000Z",
      coverage: { populationSize: 3, sampleSize: 3, sampled: false },
      weeklyVolume: [],
      summary: "Legacy summary",
      themes: [{
        id: "theme-1",
        title: "Plans",
        description: "Visitors ask about plans.",
        evidenceIds: ["evidence-1", "evidence-2"],
        sampleCount: 2,
        weeklyPulse: [],
        grounding: { grounded: 0, degraded: 0, noSupport: 2, unknown: 0, contentGapEligible: 2 },
      }],
      contentGaps: [],
      recommendations: [],
      caveats: [],
    } as unknown as AudiencePulseStoredReport;

    const hydrated = hydrateReport(legacyReport, new Map([
      ["evidence-1", {
        evidenceId: "evidence-1",
        conversationId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
        messageId: "11111111-1111-1111-1111-111111111111",
        question: "How do I change my plan?",
      }],
      ["evidence-2", {
        evidenceId: "evidence-2",
        conversationId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
        messageId: "22222222-2222-2222-2222-222222222222",
        question: "Can I upgrade?",
      }],
      ["evidence-3", {
        evidenceId: "evidence-3",
        conversationId: "cccccccc-cccc-cccc-cccc-cccccccccccc",
        messageId: "33333333-3333-3333-3333-333333333333",
        question: "What does annual include?",
      }],
    ]), new Map());

    expect(hydrated.coverage.facetReadyQuestionCount).toBe(3);
    expect(hydrated.narrativeGeneratedAt).toBe(legacyReport.generatedAt);
    expect(hydrated.narrativeReuseCount).toBe(0);
    expect(hydrated.narrativeReuseMaxDrift).toBe(AUDIENCE_PULSE_NARRATIVE_REUSE_MAX_DRIFT);
    expect(hydrated.isFirstCensus).toBe(false);
    expect(hydrated.unclassifiedQuestionCount).toBe(1);
    expect(hydrated.dissolvedTopics).toEqual([]);
    expect(hydrated.themes[0]).toMatchObject({ memberCount: 2, share: 2 / 3 });
    expect(hydrated.themes[0]?.transition).toBeNull();
    expect(hydrated.themes[0]?.previousMemberCount).toBeNull();
  });

  it("reads the prior snapshot before replacing it to carry forward full member counts", async () => {
    const lifecycle: string[] = [];
    const priorSnapshot = {
      workspaceId: WORKSPACE_ID,
      revision: "revision-0",
      period: { start: new Date("2026-06-01T00:00:00.000Z"), end: new Date("2026-06-30T00:00:00.000Z") },
      generatedAt: new Date("2026-07-01T00:00:00.000Z"),
      report: {
        themes: [{ id: "topic-1", memberCount: 7 }],
      },
      promptEvidenceRefs: [],
    } as unknown as AudiencePulseSnapshotRecord;
    const { service } = createService({
      snapshotStore: {
        async find() {
          lifecycle.push("find");
          return priorSnapshot;
        },
        async replace(input) {
          lifecycle.push("replace");
          return { ...input, revision: "revision-1" };
        },
        async invalidate() { return true; },
      },
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result).toMatchObject({
      kind: "completed",
      report: { themes: [{ id: "topic-1", previousMemberCount: 7 }] },
    });
    expect(lifecycle).toEqual(["find", "replace"]);
  });

  it("delegates an evidence anchor to the Chat-owned history port without report or provider work", async () => {
    const anchor = {
      conversationId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
      source: {
        messageId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
        role: "user" as const,
        source: "customer" as const,
        content: "How do I change a plan?",
        photoCount: 0,
        createdAt: "2026-07-01T00:00:00.000Z",
      },
      nextAssistant: null,
    };
    const historyCalls: Array<{ workspaceId: string; conversationId: string; messageId: string }> = [];
    const { service, calls } = createService({
      historySource: {
        async read() { return history(); },
        async listEligibleQuestionIds() { return []; },
        async readPeriodOutcomes() { return []; },
        async rehydrate() { return new Map(); },
        async readEvidenceAnchor(input) {
          historyCalls.push(input);
          return anchor;
        },
      },
    });

    await expect(service.readEvidenceAnchor({
      accountId: ACCOUNT_ID,
      userId: USER_ID,
      workspaceId: WORKSPACE_ID,
      conversationId: anchor.conversationId,
      messageId: anchor.source.messageId,
    })).resolves.toEqual(anchor);

    expect(historyCalls).toEqual([{
      workspaceId: WORKSPACE_ID,
      conversationId: anchor.conversationId,
      messageId: anchor.source.messageId,
    }]);
    expect(calls).toMatchObject({ inference: 0, reserve: 0, replace: 0, leaseRelease: 0 });
  });

  it("does not reserve usage or call a provider for no traffic", async () => {
    const { service, calls } = createService({
      historySource: {
        async read() {
          return { ...history(), coverage: { populationSize: 0, sampleSize: 0, sampled: false }, evidence: [] };
        },
        async listEligibleQuestionIds() { return []; },
        async readPeriodOutcomes() { return []; },
        async rehydrate() { return new Map(); },
        async readEvidenceAnchor() { return null; },
      },
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result.kind).toBe("no_traffic");
    expect(calls).toMatchObject({ inference: 0, reserve: 0, commit: 0, release: 0, rate: 1, replace: 0, leaseRelease: 1 });
  });

  it("charges the durable refresh budget only after acquiring a refresh lease", async () => {
    const lifecycle: string[] = [];
    const { service } = createService({
      runGate: {
        async tryAcquire() {
          lifecycle.push("gate");
          return { async release() {} };
        },
      },
      refreshRateLimit: {
        async enforce() { lifecycle.push("rate_limit"); },
      },
      historySource: {
        async read() {
          lifecycle.push("history");
          return history();
        },
        async listEligibleQuestionIds() { return []; },
        async readPeriodOutcomes() { return []; },
        async rehydrate() { return new Map(); },
        async readEvidenceAnchor() { return null; },
      },
    });

    await expect(service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
      .resolves.toMatchObject({ kind: "completed" });

    expect(lifecycle.slice(0, 3)).toEqual(["gate", "rate_limit", "history"]);
  });

  it("releases an acquired lease when the durable refresh budget rejects", async () => {
    const rateLimitError = Object.assign(new Error("Rate limit exceeded"), { statusCode: 429 });
    const { service, calls } = createService({
      refreshRateLimit: {
        async enforce() { throw rateLimitError; },
      },
    });

    await expect(service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
      .rejects.toBe(rateLimitError);

    expect(calls).toMatchObject({ inference: 0, reserve: 0, rate: 0, leaseRelease: 1 });
    expect(calls.auditEvents.at(-1)).toMatchObject({
      eventType: "audience_pulse.refresh_failed",
      eventStatus: "failure",
      metadata: { outcome: "rate_limited" },
    });
  });

  it("commits usage after a validated model result before saving the report", async () => {
    const { service, calls } = createService();

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result.kind).toBe("completed");
    expect(calls).toMatchObject({ inference: 1, reserve: 1, replace: 1, commit: 1, release: 0, rate: 1, leaseRelease: 1, censusRun: 1, facetDrain: 0 });
    expect(calls.facetDrainInputs).toEqual([]);
    expect(calls.lifecycle).toEqual(["reserve", "census", "inference", "commit", "snapshot"]);
  });

  it("maps structurally keyed recommendation copy to every qualifying domain topic", async () => {
    const evidence = Array.from({ length: 6 }, (_unused, index) => ({
      id: `evidence-${index + 1}`,
      reference: { messageId: `message-${index + 1}`, conversationId: `conversation-${index + 1}` },
      question: `Question ${index + 1}`,
      weekStart: "2026-06-29T00:00:00.000Z",
      day: "2026-07-01",
      channel: null,
      grounding: "no_support" as const,
      contentGapEligible: index < 2 || index >= 4,
    }));
    const response = JSON.stringify({
      summary: "Visitors ask about two recurring topics.",
      themes: [],
      recommendations: { "0": recommendationCopy(0), "2": recommendationCopy(2) },
      caveats: [],
    });
    const { service } = createService({
      historySource: {
        async read() {
          return {
            ...history(),
            coverage: { populationSize: 6, sampleSize: 6, sampled: false },
            evidence,
          };
        },
        async listEligibleQuestionIds() { return []; },
        async readPeriodOutcomes() { return []; },
        async rehydrate() { return new Map(); },
        async readEvidenceAnchor() { return null; },
      },
      censusServiceFactory: {
        create: () => ({
          run: async () => ({
            ...censusResult(),
            populationSize: 6,
            facetReadyQuestionCount: 6,
            topics: [
              { topicId: "topic-1", title: "Topic 1", description: "Description 1", memberIds: ["evidence-1", "evidence-2"], memberCount: 2, share: 1 / 3 },
              { topicId: "topic-2", title: "Topic 2", description: "Description 2", memberIds: ["evidence-3", "evidence-4"], memberCount: 2, share: 1 / 3 },
              { topicId: "topic-3", title: "Topic 3", description: "Description 3", memberIds: ["evidence-5", "evidence-6"], memberCount: 2, share: 1 / 3 },
            ],
          }),
        } as unknown as CensusService),
      } satisfies CensusServiceFactory,
      inferenceFactory: {
        async create() {
          return {
            metadata: { capability: "chat", provider: "openai", model: "test" },
            async complete(request) {
              if (request.dispatchRecord) request.dispatchRecord.dispatched = true;
              return { text: response };
            },
            stream() { throw new Error("not used"); },
          };
        },
      },
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result.kind).toBe("completed");
    if (result.kind !== "completed") throw new Error("expected a completed refresh");
    expect(result.report.recommendations.map((recommendation) => recommendation.themeId)).toEqual(["topic-1", "topic-3"]);
  });

  it("does not report recommendation divergence for qualifying topics beyond the narrative cap", async () => {
    const topicCount = AUDIENCE_PULSE_SUMMARY_MAX_TOPICS + 1;
    const evidence = Array.from({ length: topicCount * 2 }, (_unused, index) => ({
      id: `evidence-${index + 1}`,
      reference: { messageId: `message-${index + 1}`, conversationId: `conversation-${index + 1}` },
      question: `Question ${index + 1}`,
      weekStart: "2026-06-29T00:00:00.000Z",
      day: "2026-07-01",
      channel: null,
      grounding: "no_support" as const,
      contentGapEligible: true,
    }));
    const topics = Array.from({ length: topicCount }, (_unused, index) => ({
      topicId: `topic-${index + 1}`,
      title: `Topic ${index + 1}`,
      description: `Description ${index + 1}`,
      memberIds: [`evidence-${index * 2 + 1}`, `evidence-${index * 2 + 2}`],
      memberCount: 2,
      share: 1 / topicCount,
    }));
    const warnings: string[] = [];
    const response = JSON.stringify({
      summary: "Visitors ask about several recurring topics.",
      themes: [],
      recommendations: Object.fromEntries(
        Array.from({ length: AUDIENCE_PULSE_SUMMARY_MAX_TOPICS }, (_unused, index) =>
          [String(index), recommendationCopy(index)]),
      ),
      caveats: [],
    });
    const { service } = createService({
      logger: { warn(_context, message) { warnings.push(message); } },
      historySource: {
        async read() {
          return {
            ...history(),
            coverage: { populationSize: evidence.length, sampleSize: evidence.length, sampled: false },
            evidence,
          };
        },
        async listEligibleQuestionIds() { return []; },
        async readPeriodOutcomes() { return []; },
        async rehydrate() { return new Map(); },
        async readEvidenceAnchor() { return null; },
      },
      censusServiceFactory: {
        create: () => ({
          run: async () => ({
            ...censusResult(),
            populationSize: evidence.length,
            facetReadyQuestionCount: evidence.length,
            topics,
          }),
        } as unknown as CensusService),
      } satisfies CensusServiceFactory,
      inferenceFactory: {
        async create() {
          return {
            metadata: { capability: "chat", provider: "openai", model: "test" },
            async complete(request) {
              if (request.dispatchRecord) request.dispatchRecord.dispatched = true;
              return { text: response };
            },
            stream() { throw new Error("not used"); },
          };
        },
      },
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result.kind).toBe("completed");
    if (result.kind !== "completed") throw new Error("expected a completed refresh");
    expect(result.report.contentGaps).toHaveLength(topicCount);
    expect(result.report.recommendations).toHaveLength(AUDIENCE_PULSE_SUMMARY_MAX_TOPICS);
    expect(warnings).not.toContain("audience_pulse_recommendation_divergence");
  });

  it("starts durable facet preparation without reserving or publishing a partial report", async () => {
    let requested = 0;
    const { service, calls } = createService({
      facetDrain: {
        async hasPendingWorkspaceWork() { return true; },
        async requestWorkspaceDrain() { requested += 1; return false; },
      },
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result).toEqual({ kind: "preparing" });
    expect(requested).toBe(1);
    expect(calls).toMatchObject({ inference: 0, reserve: 0, replace: 0, censusRun: 0, leaseRelease: 1 });
  });

  it("runs the census over the same fixed window as the history read and builds the report from its real membership", async () => {
    const { service, calls } = createService();

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    if (result.kind !== "completed") throw new Error("expected a completed refresh");
    expect(calls.censusWindows).toEqual([{
      windowStart: new Date("2026-07-02T00:00:00.000Z"),
      windowEnd: new Date("2026-08-01T00:00:00.000Z"),
    }]);
    // The invariant the whole feature exists for (spec 956 FR-005): every eligible
    // question is a member of exactly one topic or unclassified, and the two sum to
    // the population -- with no sampling code path reachable to bias either number.
    const classified = result.report.themes.reduce((sum, theme) => sum + theme.memberCount, 0);
    expect(classified + result.report.unclassifiedQuestionCount).toBe(result.report.coverage.populationSize);
    expect(result.report.coverage).toEqual({ populationSize: 2, sampleSize: 2, sampled: false, facetReadyQuestionCount: 2 });
    expect(result.report.themes).toMatchObject([{
      title: "Subscription changes",
      description: "Repeated questions about changing a plan.",
      memberCount: 2,
      share: 1,
    }]);
  });

  it("rejects a refresh when the census and the history read disagree on the population", async () => {
    const { service, calls } = createService({
      censusServiceFactory: {
        create: () => ({
          run: async () => ({ ...censusResult(), populationSize: 3 }),
        } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    await expect(service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
      .rejects.toThrow(/census population .* does not match/);
    expect(calls).toMatchObject({ inference: 0, replace: 0, leaseRelease: 1 });
    expect(calls.auditEvents.at(-1)).toMatchObject({
      eventType: "audience_pulse.refresh_failed",
      metadata: { outcome: "internal" },
    });
  });

  it("builds report membership from the census result", async () => {
    const { service } = createService();

    await expect(service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
      .resolves.toMatchObject({ kind: "completed" });
  });

  it("rejects a refresh when the report's derived unclassified count disagrees with the census", async () => {
    const { service } = createService({
      censusServiceFactory: {
        create: () => ({
          run: async () => ({
            ...censusResult(),
            unclassifiedCount: 1,
          }),
        } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    await expect(service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
      .rejects.toThrow(/unclassified count .* does not match/);
  });

  it("persists prompt evidence refs only for evidence a topic actually claimed, not the whole population", async () => {
    let savedRefs: Array<{ evidenceId: string }> | undefined;
    const captureDeps = createService({
      historySource: {
        async read() {
          const base = history();
          return {
            ...base,
            coverage: { populationSize: 3, sampleSize: 3, sampled: false },
            evidence: [...base.evidence, {
              id: "evidence-unclassified",
              reference: { messageId: "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee", conversationId: "ffffffff-ffff-ffff-ffff-ffffffffffff" },
              question: "An unrelated one-off question",
              weekStart: "2026-06-29T00:00:00.000Z",
              day: "2026-07-01",
              channel: null,
              grounding: "unknown",
              contentGapEligible: false,
            }],
          };
        },
        async listEligibleQuestionIds() { return []; },
        async readPeriodOutcomes() { return []; },
        async rehydrate() { return new Map(); },
        async readEvidenceAnchor() { return null; },
      },
      censusServiceFactory: {
        create: () => ({
          run: async () => ({ ...censusResult(), populationSize: 3, unclassifiedCount: 1 }),
        } as unknown as CensusService),
      } satisfies CensusServiceFactory,
      snapshotStore: {
        async find() { return null; },
        async replace(input) {
          savedRefs = input.promptEvidenceRefs;
          return { ...input, revision: "revision-1" };
        },
        async invalidate() { return true; },
      },
    });

    const result = await captureDeps.service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result.kind).toBe("completed");
    expect(savedRefs?.map((ref) => ref.evidenceId).sort()).toEqual(["evidence-1", "evidence-2"]);
  });

  it("bounds saved display evidence while preserving exact topic member counts", async () => {
    const topicEvidence = Array.from({ length: 20 }, (_unused, index) => {
      const ordinal = index + 1;
      return {
        id: `evidence-${ordinal}`,
        reference: {
          messageId: `aaaaaaaa-aaaa-aaaa-aaaa-${String(ordinal).padStart(12, "0")}`,
          conversationId: `bbbbbbbb-bbbb-bbbb-bbbb-${String(ordinal).padStart(12, "0")}`,
        },
        question: `Question ${ordinal}`,
        weekStart: "2026-06-29T00:00:00.000Z",
        day: "2026-07-01",
        channel: null,
        grounding: "unknown" as const,
        contentGapEligible: false,
      };
    });
    let savedRefs: Array<{ evidenceId: string }> | undefined;
    const { service } = createService({
      historySource: {
        async read() {
          return {
            ...history(),
            coverage: { populationSize: topicEvidence.length, sampleSize: topicEvidence.length, sampled: false },
            evidence: topicEvidence,
          };
        },
        async listEligibleQuestionIds() { return []; },
        async readPeriodOutcomes() { return []; },
        async rehydrate() { return new Map(); },
        async readEvidenceAnchor() { return null; },
      },
      censusServiceFactory: {
        create: () => ({
          run: async () => ({
            ...censusResult(),
            populationSize: topicEvidence.length,
            facetReadyQuestionCount: topicEvidence.length,
            topics: [{
              ...censusResult().topics[0],
              memberIds: topicEvidence.map((item) => item.id),
              memberCount: topicEvidence.length,
              share: 1,
            }],
          }),
        } as unknown as CensusService),
      } satisfies CensusServiceFactory,
      inferenceFactory: {
        async create() {
          return {
            metadata: { capability: "chat", provider: "openai", model: "test" },
            async complete(request) {
              if (request.dispatchRecord) request.dispatchRecord.dispatched = true;
              return {
                text: JSON.stringify({
                  summary: "Visitors ask about a recurring topic.",
                  themes: [],
                  recommendations: {},
                  caveats: [],
                }),
              };
            },
            stream() { throw new Error("not used"); },
          };
        },
      },
      snapshotStore: {
        async find() { return null; },
        async replace(input) {
          savedRefs = input.promptEvidenceRefs;
          return { ...input, revision: "revision-1" };
        },
        async invalidate() { return true; },
      },
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result.kind).toBe("completed");
    if (result.kind !== "completed") throw new Error("expected a completed refresh");
    expect(result.report.themes[0]).toMatchObject({ memberCount: 20, share: 1 });
    expect(result.report.themes[0].evidence).toHaveLength(12);
    expect(savedRefs).toHaveLength(12);
    expect(savedRefs?.map((ref) => ref.evidenceId)).not.toContain("evidence-20");
  });

  it("rethrows persistence and accounting failures after completed model work", async () => {
    const snapshotFailure = new Error("snapshot write failed");
    let snapshotReplaceCalls = 0;
    const snapshot = createService({
      snapshotStore: {
        async find() { return null; },
        async replace() {
          snapshotReplaceCalls += 1;
          throw snapshotFailure;
        },
        async invalidate() { return true; },
      },
    });

    await expect(snapshot.service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
      .rejects.toBe(snapshotFailure);
    expect(snapshot.calls).toMatchObject({ inference: 1, reserve: 1, replace: 0, commit: 1, release: 0, leaseRelease: 1 });
    expect(snapshotReplaceCalls).toBe(1);
    expect(snapshot.calls.auditEvents.at(-1)).toMatchObject({
      eventType: "audience_pulse.refresh_failed",
      metadata: { outcome: "internal" },
    });

    const accountingFailure = new Error("usage commit failed");
    let accountingCommitCalls = 0;
    let accountingReleaseCalls = 0;
    const accounting = createService({
      usageLimitPolicy: {
        async reserveAnswer() {
          return {
            async commit() {
              accountingCommitCalls += 1;
              throw accountingFailure;
            },
            async release() { accountingReleaseCalls += 1; },
          };
        },
        async reserveDocument() { throw new Error("not used"); },
        async reserveIndexedStorage() { throw new Error("not used"); },
        async reserveMonthlyIndexedContent() { throw new Error("not used"); },
        async recordVoiceTime() { throw new Error("not used"); },
      },
    });

    await expect(accounting.service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
      .rejects.toBe(accountingFailure);
    expect(accounting.calls).toMatchObject({ inference: 1, replace: 0, leaseRelease: 1 });
    expect({ accountingCommitCalls, accountingReleaseCalls }).toEqual({ accountingCommitCalls: 1, accountingReleaseCalls: 0 });

    const historyFailure = new Error("history read failed");
    const historyRead = createService({
      historySource: {
        async read() { throw historyFailure; },
        async listEligibleQuestionIds() { return []; },
        async readPeriodOutcomes() { return []; },
        async rehydrate() { return new Map(); },
        async readEvidenceAnchor() { return null; },
      },
    });

    await expect(historyRead.service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
      .rejects.toBe(historyFailure);
    expect(historyRead.calls).toMatchObject({ inference: 0, reserve: 0, replace: 0, commit: 0, release: 0, leaseRelease: 1 });
  });

  it("records narrative reuse when persistence fails after the reuse gate passes", async () => {
    const snapshotFailure = new Error("snapshot write failed after reuse");
    const priorSnapshot = priorNarrativeSnapshot();
    const { service, calls } = createService({
      snapshotStore: {
        async find() { return priorSnapshot; },
        async replace() { throw snapshotFailure; },
        async invalidate() { return true; },
      },
      censusServiceFactory: {
        create: () => ({ run: async () => censusResultWithDissolved([]) } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    await expect(service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
      .rejects.toBe(snapshotFailure);

    expect(calls).toMatchObject({ inference: 0, reserve: 1, commit: 0, release: 1, leaseRelease: 1 });
    expect(calls.auditEvents.at(-1)).toMatchObject({
      eventType: "audience_pulse.refresh_failed",
      metadata: { outcome: "internal", narrativeReused: true },
    });
  });

  it("rethrows release accounting failures and still releases the refresh lease", async () => {
    const releaseFailure = new Error("usage release failed");
    let releaseCalls = 0;
    const { service, calls } = createService({
      inferenceFactory: {
        async create() { throw new Error("provider unavailable before dispatch"); },
      },
      usageLimitPolicy: {
        async reserveAnswer() {
          return {
            async commit() { throw new Error("not used"); },
            async release() {
              releaseCalls += 1;
              throw releaseFailure;
            },
          };
        },
        async reserveDocument() { throw new Error("not used"); },
        async reserveIndexedStorage() { throw new Error("not used"); },
        async reserveMonthlyIndexedContent() { throw new Error("not used"); },
        async recordVoiceTime() { throw new Error("not used"); },
      },
    });

    await expect(service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
      .rejects.toBe(releaseFailure);
    expect({ releaseCalls, leaseReleaseCalls: calls.leaseRelease }).toEqual({ releaseCalls: 1, leaseReleaseCalls: 1 });
    expect(calls.auditEvents.filter((event) => event.eventType === "audience_pulse.refresh_failed")).toEqual([
      expect.objectContaining({ metadata: expect.objectContaining({ outcome: "internal" }) }),
    ]);
  });

  it("records only the release failure when provider setup fails before cleanup", async () => {
    const providerFailure = Object.assign(new Error("provider unavailable"), { statusCode: 503 });
    const releaseFailure = new Error("usage release failed");
    let releaseCalls = 0;
    const { service, calls } = createService({
      inferenceFactory: {
        async create() { throw providerFailure; },
      },
      usageLimitPolicy: {
        async reserveAnswer() {
          return {
            async commit() { throw new Error("not used"); },
            async release() {
              releaseCalls += 1;
              throw releaseFailure;
            },
          };
        },
        async reserveDocument() { throw new Error("not used"); },
        async reserveIndexedStorage() { throw new Error("not used"); },
        async reserveMonthlyIndexedContent() { throw new Error("not used"); },
        async recordVoiceTime() { throw new Error("not used"); },
      },
    });

    await expect(service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
      .rejects.toBe(releaseFailure);
    expect({ releaseCalls, leaseReleaseCalls: calls.leaseRelease }).toEqual({ releaseCalls: 1, leaseReleaseCalls: 1 });
    expect(calls.auditEvents.filter((event) => event.eventType === "audience_pulse.refresh_failed")).toEqual([
      expect.objectContaining({ metadata: expect.objectContaining({ outcome: "internal" }) }),
    ]);
  });

  it("invalidates the whole saved revision when any full prompt evidence reference cannot rehydrate", async () => {
    const snapshot: AudiencePulseSnapshotRecord = {
      workspaceId: WORKSPACE_ID,
      revision: "revision-1",
      period: { start: new Date("2026-07-01T00:00:00.000Z"), end: new Date("2026-07-31T00:00:00.000Z") },
      generatedAt: new Date("2026-08-01T00:00:00.000Z"),
      report: {
        period: { start: "2026-07-01T00:00:00.000Z", end: "2026-07-31T00:00:00.000Z" },
        generatedAt: "2026-08-01T00:00:00.000Z",
        isFirstCensus: false,
        narrativeGeneratedAt: "2026-08-01T00:00:00.000Z",
        narrativeReuseCount: 0,
        narrativeReuseMaxDrift: AUDIENCE_PULSE_NARRATIVE_REUSE_MAX_DRIFT,
        coverage: { populationSize: 2, sampleSize: 2, sampled: false, facetReadyQuestionCount: 2 },
        weeklyVolume: [],
        summary: "Summary",
        unclassifiedQuestionCount: 0,
        dissolvedTopics: [],
        themes: [],
        contentGaps: [],
        recommendations: [],
        caveats: [],
      },
      promptEvidenceRefs: [{
        evidenceId: "evidence-1",
        messageId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
        conversationId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
      }],
    };
    const { service, calls } = createService({
      snapshotStore: {
        async find() { return snapshot; },
        async replace() { throw new Error("not used"); },
        async invalidate() { calls.invalidate += 1; return true; },
      },
      historySource: {
        async read() { return history(); },
        async listEligibleQuestionIds() { return []; },
        async readPeriodOutcomes() { return []; },
        async rehydrate() { return new Map(); },
        async readEvidenceAnchor() { return null; },
      },
    });

    await expect(service.read({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
      .resolves.toEqual({ kind: "not_generated" });
    expect(calls.invalidate).toBe(1);
  });

  it("loads a valid saved report without acquiring a lease, reserving usage, or calling inference", async () => {
    const snapshot: AudiencePulseSnapshotRecord = {
      workspaceId: WORKSPACE_ID,
      revision: "revision-1",
      period: { start: new Date("2026-07-01T00:00:00.000Z"), end: new Date("2026-07-31T00:00:00.000Z") },
      generatedAt: new Date("2026-08-01T00:00:00.000Z"),
      report: {
        period: { start: "2026-07-01T00:00:00.000Z", end: "2026-07-31T00:00:00.000Z" },
        generatedAt: "2026-08-01T00:00:00.000Z",
        isFirstCensus: false,
        narrativeGeneratedAt: "2026-08-01T00:00:00.000Z",
        narrativeReuseCount: 0,
        narrativeReuseMaxDrift: AUDIENCE_PULSE_NARRATIVE_REUSE_MAX_DRIFT,
        coverage: { populationSize: 1, sampleSize: 1, sampled: false, facetReadyQuestionCount: 1 },
        weeklyVolume: [],
        summary: "Saved summary",
        unclassifiedQuestionCount: 0,
        dissolvedTopics: [],
        themes: [],
        contentGaps: [],
        recommendations: [],
        caveats: [],
      },
      promptEvidenceRefs: [{
        evidenceId: "evidence-1",
        messageId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
        conversationId: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
      }],
    };
    const { service, calls } = createService({
      snapshotStore: {
        async find() { return snapshot; },
        async replace() { throw new Error("not used"); },
        async invalidate() { throw new Error("not used"); },
      },
    });

    await expect(service.read({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
      .resolves.toMatchObject({ kind: "completed", report: { summary: "Saved summary" } });
    expect(calls).toMatchObject({ inference: 0, reserve: 0, commit: 0, release: 0, leaseRelease: 0 });
  });

  it("commits a reservation and preserves the prior snapshot when dispatched provider or validation work fails", async () => {
    const failureCases = [
      {
        expectedReason: "provider",
        complete: async () => { throw new Error("provider unavailable"); },
      },
      {
        expectedReason: "validation",
        complete: async () => ({ text: "not json" }),
      },
      {
        expectedReason: "validation",
        complete: async () => ({
          text: JSON.stringify({ summary: "Summary", themes: [], recommendations: {}, caveats: [] }),
        }),
      },
    ] as const;

    for (const failure of failureCases) {
      let providerCalls = 0;
      const { service, calls } = createService({
        inferenceFactory: {
          async create() {
            return {
              metadata: { capability: "chat", provider: "openai", model: "test" },
              async complete(request) {
                providerCalls += 1;
                if (request.dispatchRecord) request.dispatchRecord.dispatched = true;
                return failure.complete();
              },
              stream() { throw new Error("not used"); },
            };
          },
        },
      });

      await expect(service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
        .resolves.toEqual({ kind: "unavailable", reason: failure.expectedReason });
      expect(providerCalls).toBe(1);
      expect(calls).toMatchObject({ reserve: 1, commit: 1, release: 0, replace: 0, leaseRelease: 1 });
    }
  });

  it("keeps a validation failure available when the injected logger needs its receiver", async () => {
    const logger = {
      warningCount: 0,
      warn(this: { warningCount: number }, _context: Record<string, unknown>, _message: string) {
        this.warningCount += 1;
      },
    };
    const { service } = createService({
      logger,
      inferenceFactory: {
        async create() {
          return {
            metadata: { capability: "chat", provider: "openai", model: "test" },
            async complete(request) {
              if (request.dispatchRecord) request.dispatchRecord.dispatched = true;
              return { text: "not json" };
            },
            stream() { throw new Error("not used"); },
          };
        },
      },
    });

    await expect(service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
      .resolves.toEqual({ kind: "unavailable", reason: "validation" });
    expect(logger.warningCount).toBe(1);
  });

  it("returns distinct busy and usage-limit outcomes without a provider call and records safe audit outcomes", async () => {
    const busy = createService({
      runGate: { async tryAcquire() { return null; } },
    });
    await expect(busy.service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
      .resolves.toEqual({ kind: "busy" });
    expect(busy.calls).toMatchObject({ inference: 0, reserve: 0, rate: 0, leaseRelease: 0 });
    expect(busy.calls.auditEvents.map((event) => [event.eventType, event.eventStatus])).toEqual([
      ["audience_pulse.refresh_requested", "success"],
      ["audience_pulse.refresh_failed", "failure"],
    ]);

    const usageLimited = createService({
      usageLimitPolicy: {
        async reserveAnswer() { throw Object.assign(new Error("Usage limit exceeded"), { code: "usage_limit_exceeded" }); },
        async reserveDocument() { throw new Error("not used"); },
        async reserveIndexedStorage() { throw new Error("not used"); },
        async reserveMonthlyIndexedContent() { throw new Error("not used"); },
        async recordVoiceTime() { throw new Error("not used"); },
      },
    });
    await expect(usageLimited.service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
      .resolves.toEqual({ kind: "usage_limited" });
    expect(usageLimited.calls).toMatchObject({ inference: 0, censusRun: 0, commit: 0, release: 0, leaseRelease: 1 });
    expect(usageLimited.calls.auditEvents.at(-1)).toMatchObject({
      eventType: "audience_pulse.refresh_failed",
      eventStatus: "failure",
      metadata: { outcome: "usage_limited", populationSize: 2, sampleSize: 2 },
    });
  });
});

describe("AudiencePulseService facet readiness (spec 956 follow-up)", () => {
  it("skips the narrative model call and commits no usage when nothing has been computed for the window yet", async () => {
    let savedReport: AudiencePulseStoredReport | undefined;
    const { service, calls } = createService({
      censusServiceFactory: {
        create: () => ({
          run: async () => ({
            ...censusResult(),
            facetReadyQuestionCount: 0,
            unclassifiedCount: 2,
            topics: [],
          }),
        } as unknown as CensusService),
      } satisfies CensusServiceFactory,
      snapshotStore: {
        async find() { return null; },
        async replace(input) {
          savedReport = input.report;
          return { ...input, revision: "revision-1" };
        },
        async invalidate() { return true; },
      },
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result.kind).toBe("completed");
    if (result.kind !== "completed") throw new Error("expected a completed refresh");
    // No model call runs, so the pre-census reservation is released rather than committed.
    expect(calls).toMatchObject({ inference: 0, reserve: 1, commit: 0, release: 1, leaseRelease: 1 });
    expect(result.report.summary).toBeUndefined();
    expect(result.report.isFirstCensus).toBe(false);
    expect(savedReport?.censusRunId).toBe("run-1");
    expect(result.report.themes).toEqual([]);
    expect(result.report.recommendations).toEqual([]);
    // Every population question is still unclassified, but the report says so
    // through `coverage.facetReadyQuestionCount`, not by pretending clustering ran.
    expect(result.report.unclassifiedQuestionCount).toBe(2);
    expect(result.report.coverage).toEqual({
      populationSize: 2,
      sampleSize: 2,
      sampled: false,
      facetReadyQuestionCount: 0,
    });
  });

  it("records a completed outcome carrying facetReadyQuestionCount when nothing has been computed yet", async () => {
    const { service, calls } = createService({
      censusServiceFactory: {
        create: () => ({
          run: async () => ({
            ...censusResult(),
            facetReadyQuestionCount: 0,
            unclassifiedCount: 2,
            topics: [],
          }),
        } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(calls.auditEvents.at(-1)).toMatchObject({
      eventType: "audience_pulse.refresh_completed",
      eventStatus: "success",
      metadata: { outcome: "completed", facetReadyQuestionCount: 0, topicCount: 0 },
    });
  });

  it("still calls the model and commits usage when the window is partially facet-ready", async () => {
    const { service, calls } = createService({
      censusServiceFactory: {
        create: () => ({
          run: async () => ({ ...censusResult(), facetReadyQuestionCount: 1 }),
        } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result.kind).toBe("completed");
    expect(calls).toMatchObject({ inference: 1, reserve: 1, commit: 1, release: 0, replace: 1 });
    if (result.kind !== "completed") throw new Error("expected a completed refresh");
    expect(result.report.coverage).toMatchObject({ facetReadyQuestionCount: 1 });
  });
});

/** A saved report whose examples all still rehydrate. */
const savedSnapshot = (): AudiencePulseSnapshotRecord => ({
  ...priorNarrativeSnapshot(),
  promptEvidenceRefs: history().evidence.map((item) => ({ evidenceId: item.id, ...item.reference })),
});

describe("whole-window counts and comparisons", () => {
  /** `history()` dated inside the refresh window that `now` (2026-08-01) gives. */
  const inWindowHistory = (): AudiencePulseHistorySnapshot => {
    const base = history();
    return {
      ...base,
      evidence: [
        { ...base.evidence[0], day: "2026-07-20", channel: "web" },
        { ...base.evidence[1], day: "2026-07-21", channel: null },
      ],
    };
  };

  it("counts the 30 days before the window from text-free outcomes, beside the census, and logs the read once", async () => {
    const periodReads: Array<{ workspaceId: string; analysisStart: Date; analysisEnd: Date; signal?: AbortSignal }> = [];
    const logs: Array<{ context: Record<string, unknown>; message: string }> = [];
    const stored: AudiencePulseStoredReport[] = [];
    const controller = new AbortController();
    let previousReadStarted!: () => void;
    const previousReadStart = new Promise<void>((resolve) => { previousReadStarted = resolve; });
    const { service, calls } = createService({
      historySource: historySourceWith({
        async read() { return inWindowHistory(); },
        async readPeriodOutcomes(input) {
          periodReads.push(input);
          calls.lifecycle.push("previous-period");
          previousReadStarted();
          return previousWindowOutcomes();
        },
      }),
      // The census finishes only once the previous-period read has started: run one after the
      // other, the refresh would never complete.
      censusServiceFactory: {
        create: () => ({
          run: async () => {
            calls.lifecycle.push("census");
            await previousReadStart;
            return censusResult();
          },
        } as unknown as CensusService),
      },
      snapshotStore: {
        async find() { return null; },
        async replace(input) { stored.push(input.report); return { ...input, revision: "revision-1" }; },
        async invalidate() { return true; },
      },
      logger: { info: (context, message) => logs.push({ context, message }), warn: () => undefined },
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID, signal: controller.signal });

    expect(periodReads).toEqual([{
      workspaceId: WORKSPACE_ID,
      analysisStart: new Date("2026-06-02T00:00:00.000Z"),
      analysisEnd: new Date("2026-07-02T00:00:00.000Z"),
      signal: controller.signal,
    }]);
    expect(calls.lifecycle.indexOf("reserve")).toBeLessThan(calls.lifecycle.indexOf("previous-period"));
    expect(calls.lifecycle.indexOf("reserve")).toBeLessThan(calls.lifecycle.indexOf("census"));
    const previousPeriod = {
      period: { start: "2026-06-02T00:00:00.000Z", end: "2026-07-02T00:00:00.000Z" },
      questionCount: 7,
      conversationCount: 5,
      answeredCount: 4,
      contentGapEligibleCount: 2,
      notAssessedCount: 1,
    };
    expect(stored[0]?.previousPeriod).toEqual(previousPeriod);
    expect(result.kind === "completed" && result.report.previousPeriod).toEqual(previousPeriod);
    const periodLogs = logs.filter((log) => log.message === "audience_pulse_previous_period_read");
    expect(periodLogs).toEqual([{
      message: "audience_pulse_previous_period_read",
      context: { workspaceId: WORKSPACE_ID, questionCount: 7, durationMs: expect.any(Number) },
    }]);
  });

  it("stores no previous period when the 30 days before had no eligible question", async () => {
    const { service } = createService({
      historySource: historySourceWith({ async read() { return inWindowHistory(); } }),
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result.kind === "completed" && result.report.previousPeriod).toBeNull();
  });

  it.each([
    ["was created 40 days ago", { workspaceCreatedAt: new Date("2026-06-22T00:00:00.000Z"), conversationRetentionDays: null, routineRunsRecordedFrom: null }],
    ["keeps conversations 45 days", { workspaceCreatedAt: new Date("2025-01-01T00:00:00.000Z"), conversationRetentionDays: 45, routineRunsRecordedFrom: null }],
  ])("compares against nothing when the workspace %s, so part of the 30 days before is out of sight", async (_label, horizon) => {
    let periodReads = 0;
    const { service } = createService({
      historySource: historySourceWith({
        async read() { return inWindowHistory(); },
        async readPeriodOutcomes() { periodReads += 1; return previousWindowOutcomes(); },
      }),
      historyHorizon: { async read() { return horizon; } },
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result.kind === "completed" && result.report.previousPeriod).toBeNull();
    expect(periodReads).toBe(0);
  });

  it("compares when retention still keeps the whole previous window", async () => {
    const { service } = createService({
      historySource: historySourceWith({
        async read() { return inWindowHistory(); },
        async readPeriodOutcomes() { return previousWindowOutcomes(); },
      }),
      historyHorizon: {
        async read() { return { workspaceCreatedAt: new Date("2025-01-01T00:00:00.000Z"), conversationRetentionDays: 60, routineRunsRecordedFrom: null }; },
      },
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result.kind === "completed" && result.report.previousPeriod).toMatchObject({ questionCount: 7 });
  });

  it.each([
    ["throws", () => { throw new Error("statement timeout"); }],
  ])("completes and bills the refresh as usual, with no previous period, when that read %s", async (_label, failure) => {
    const baseline = createService({ historySource: historySourceWith({ async read() { return inWindowHistory(); } }) });
    await baseline.service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });
    const warnings: Array<{ context: Record<string, unknown>; message: string }> = [];
    const { service, calls } = createService({
      historySource: historySourceWith({
        async read() { return inWindowHistory(); },
        async readPeriodOutcomes() { return failure(); },
      }),
      logger: { info: () => undefined, warn: (context, message) => warnings.push({ context, message }) },
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result.kind).toBe("completed");
    expect(result.kind === "completed" && result.report.previousPeriod).toBeNull();
    const billing = (counts: typeof calls) => ({ reserve: counts.reserve, commit: counts.commit, release: counts.release, inference: counts.inference });
    expect(billing(calls)).toEqual(billing(baseline.calls));
    expect(warnings).toEqual([{
      message: "audience_pulse_previous_period_read_failed",
      context: { workspaceId: WORKSPACE_ID, durationMs: expect.any(Number), errorName: expect.any(String) },
    }]);
  });

  it("returns and stores whole-window totals, days and channels with the refreshed report", async () => {
    const stored: AudiencePulseStoredReport[] = [];
    const { service } = createService({
      historySource: historySourceWith({ async read() { return inWindowHistory(); } }),
      snapshotStore: {
        async find() { return null; },
        async replace(input) { stored.push(input.report); return { ...input, revision: "revision-1" }; },
        async invalidate() { return true; },
      },
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });
    if (result.kind !== "completed") throw new Error(`expected a completed refresh, got ${result.kind}`);

    expect(result.report.totals).toEqual({
      questionCount: 2,
      conversationCount: 2,
      answers: { answered: 0, partial: 0, unanswered: 2, unclear: 0, outOfScope: 0, notAssessed: 0 },
      contentGapEligibleCount: 2,
      unclassified: {
        questionCount: 0,
        answers: { answered: 0, partial: 0, unanswered: 0, unclear: 0, outOfScope: 0, notAssessed: 0 },
        contentGapEligibleCount: 0,
      },
    });
    expect(result.report.dailyVolume).toHaveLength(30);
    expect(result.report.dailyVolume?.find((entry) => entry.day === "2026-07-20")).toEqual({
      day: "2026-07-20", questionCount: 1, conversationCount: 1, answeredCount: 0, contentGapEligibleCount: 1, notAssessedCount: 0,
    });
    expect(result.report.channels).toEqual([
      { channel: "web", questionCount: 1, answeredCount: 0, contentGapEligibleCount: 1, notAssessedCount: 0 },
      { channel: null, questionCount: 1, answeredCount: 0, contentGapEligibleCount: 1, notAssessedCount: 0 },
    ]);
    expect(stored[0]).toMatchObject({
      totals: result.report.totals,
      dailyVolume: result.report.dailyVolume,
      channels: result.report.channels,
    });
  });

  it("stops a cancelled refresh when the previous-period read is aborted, with no failure warning", async () => {
    const warnings: string[] = [];
    const controller = new AbortController();
    const { service, calls } = createService({
      historySource: historySourceWith({
        async read() { return inWindowHistory(); },
        async readPeriodOutcomes() {
          controller.abort();
          throw new DOMException("The operation was aborted.", "AbortError");
        },
      }),
      logger: { info: () => undefined, warn: (_context, message) => warnings.push(message) },
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID, signal: controller.signal });

    expect(result).toEqual({ kind: "unavailable", reason: "cancelled" });
    expect(calls.replace).toBe(0);
    expect(warnings).not.toContain("audience_pulse_previous_period_read_failed");
  });

  it("does no previous-period work when usage capacity cannot be reserved", async () => {
    let periodReads = 0;
    const { service } = createService({
      historySource: historySourceWith({
        async read() { return inWindowHistory(); },
        async readPeriodOutcomes() { periodReads += 1; return previousWindowOutcomes(); },
      }),
      usageLimitPolicy: {
        async reserveAnswer() { throw Object.assign(new Error("usage limit reached"), { code: "usage_limit_exceeded" }); },
        async reserveDocument() { throw new Error("not used"); },
        async reserveIndexedStorage() { throw new Error("not used"); },
        async reserveMonthlyIndexedContent() { throw new Error("not used"); },
        async recordVoiceTime() { throw new Error("not used"); },
      },
    });

    await expect(service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID }))
      .resolves.toEqual({ kind: "usage_limited" });
    expect(periodReads).toBe(0);
  });

  it("names no compared snapshot when the prior one gave no topic a previous count", async () => {
    const prior = priorNarrativeSnapshot();
    const { service } = createService({
      historySource: historySourceWith({ async read() { return inWindowHistory(); } }),
      snapshotStore: snapshotStoreFor({ ...prior, report: { ...prior.report, themes: [], contentGaps: [], recommendations: [] } }),
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result.kind === "completed" && result.report.previousGeneratedAt).toBeNull();
    expect(result.kind === "completed" && result.report.themes[0]?.previousMemberCount).toBeNull();
  });

  it("names the snapshot each topic's previous count was read from", async () => {
    const { service } = createService({
      historySource: historySourceWith({ async read() { return inWindowHistory(); } }),
      snapshotStore: snapshotStoreFor(priorNarrativeSnapshot()),
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result.kind === "completed" && result.report.previousGeneratedAt).toBe("2026-07-01T00:00:00.000Z");
    expect(result.kind === "completed" && result.report.themes[0]?.previousMemberCount).toBe(2);
  });

  it("gives a report still waiting on topics its totals and previous period", async () => {
    const { service } = createService({
      historySource: historySourceWith({
        async read() { return inWindowHistory(); },
        async readPeriodOutcomes() { return previousWindowOutcomes().slice(0, 3); },
      }),
      censusServiceFactory: {
        create: () => ({
          run: async () => ({ ...censusResult(), facetReadyQuestionCount: 0, unclassifiedCount: 2, topics: [] }),
        } as unknown as CensusService),
      },
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });
    if (result.kind !== "completed") throw new Error(`expected a completed refresh, got ${result.kind}`);

    expect(result.report.themes).toEqual([]);
    expect(result.report.totals).toMatchObject({ questionCount: 2, unclassified: { questionCount: 2 } });
    expect(result.report.previousPeriod).toMatchObject({ questionCount: 3 });
    expect(result.report.channels).toHaveLength(2);
  });

  it("leaves the counts absent when a snapshot saved before them is read", async () => {
    const { service } = createService({ snapshotStore: snapshotStoreFor(savedSnapshot()) });

    const result = await service.read({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });
    if (result.kind !== "completed") throw new Error(`expected a saved report, got ${result.kind}`);

    for (const field of ["totals", "dailyVolume", "previousPeriod", "channels", "previousGeneratedAt"]) {
      expect(result.report).not.toHaveProperty(field);
    }
  });
});

describe("operator state on content gaps", () => {
  const draftedAt = new Date("2026-07-20T09:00:00.000Z");
  const dismissedAt = new Date("2026-07-21T09:00:00.000Z");
  const DOCUMENT_ID = "44444444-4444-4444-4444-444444444444";
  const TOPIC_ID = "55555555-5555-4555-8555-555555555555";

  it("reads each content gap's dismissal and latest draft at request time, leaving every count as stored", async () => {
    const reads: Array<{ workspaceId: string; topicIds: readonly string[] }> = [];
    const states = new Map<string, AudiencePulseTopicState>([["topic-1", {
      dismissedAt,
      latestDraft: { documentId: DOCUMENT_ID, createdAt: draftedAt },
    }]]);
    const { service } = createService({
      snapshotStore: snapshotStoreFor(savedSnapshot()),
      topicStateStore: topicStateStoreWith({
        async readTopicStates(input) { reads.push(input); return states; },
      }),
    });

    const result = await service.read({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });
    if (result.kind !== "completed") throw new Error(`expected a saved report, got ${result.kind}`);

    expect(reads).toEqual([{ workspaceId: WORKSPACE_ID, topicIds: ["topic-1"] }]);
    expect(result.report.contentGaps).toEqual([{
      themeId: "topic-1",
      eligibleEvidenceCount: 2,
      distinctConversationCount: 2,
      dismissedAt: dismissedAt.toISOString(),
      latestDraft: { documentId: DOCUMENT_ID, createdAt: draftedAt.toISOString() },
    }]);
    expect(result.report.themes[0]?.memberCount).toBe(2);
  });

  it("reads a content gap with no operator state as neither dismissed nor drafted", async () => {
    const { service } = createService({ snapshotStore: snapshotStoreFor(savedSnapshot()) });

    const result = await service.read({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result.kind === "completed" && result.report.contentGaps[0]).toMatchObject({ dismissedAt: null, latestDraft: null });
  });

  it("carries operator state onto a freshly refreshed report too", async () => {
    const { service } = createService({
      topicStateStore: topicStateStoreWith({
        async readTopicStates() { return new Map([["topic-1", { dismissedAt, latestDraft: null }]]); },
      }),
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result.kind === "completed" && result.report.contentGaps[0]).toMatchObject({
      themeId: "topic-1",
      dismissedAt: dismissedAt.toISOString(),
      latestDraft: null,
    });
  });

  it("serves the report without operator state, and warns without content, when the state read fails", async () => {
    const warnings: Array<{ context: Record<string, unknown>; message: string }> = [];
    const { service, calls } = createService({
      snapshotStore: snapshotStoreFor(savedSnapshot()),
      topicStateStore: topicStateStoreWith({
        async readTopicStates() { throw new Error("connection reset"); },
      }),
      logger: { info: () => undefined, warn: (context, message) => warnings.push({ context, message }) },
    });
    const input = { accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID };

    const read = await service.read(input);
    const refreshed = await service.refresh(input);

    for (const result of [read, refreshed]) {
      expect(result.kind === "completed" && result.report.contentGaps[0]).toMatchObject({
        themeId: "topic-1",
        dismissedAt: null,
        latestDraft: null,
      });
    }
    // The saved narrative is reused, so the one reservation is released, as it is with state.
    expect({ reserve: calls.reserve, commit: calls.commit, release: calls.release }).toEqual({ reserve: 1, commit: 0, release: 1 });
    expect(warnings.filter((warning) => warning.message === "audience_pulse_topic_state_read_failed")).toEqual([
      { message: "audience_pulse_topic_state_read_failed", context: { workspaceId: WORKSPACE_ID, topicCount: 1, errorName: "Error" } },
      { message: "audience_pulse_topic_state_read_failed", context: { workspaceId: WORKSPACE_ID, topicCount: 1, errorName: "Error" } },
    ]);
  });

  it("audits a dismissal and a restore that changed something, and nothing else", async () => {
    const outcomes: Array<"changed" | "unchanged" | "topic_not_found"> = ["changed", "unchanged", "topic_not_found"];
    const writes: string[] = [];
    const { service, calls } = createService({
      topicStateStore: topicStateStoreWith({
        async dismiss(input) { writes.push(`dismiss:${input.topicId}:${input.userId}`); return outcomes.shift()!; },
        async restore(input) { writes.push(`restore:${input.topicId}`); return "changed"; },
      }),
    });
    const input = { accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID, topicId: TOPIC_ID };

    expect(await service.dismissTopic(input)).toBe("changed");
    expect(await service.dismissTopic(input)).toBe("unchanged");
    expect(await service.dismissTopic(input)).toBe("topic_not_found");
    expect(await service.restoreTopic(input)).toBe("changed");

    expect(writes).toEqual([
      `dismiss:${TOPIC_ID}:${USER_ID}`,
      `dismiss:${TOPIC_ID}:${USER_ID}`,
      `dismiss:${TOPIC_ID}:${USER_ID}`,
      `restore:${TOPIC_ID}`,
    ]);
    expect(calls.auditEvents).toEqual([
      {
        accountId: ACCOUNT_ID,
        workspaceId: WORKSPACE_ID,
        eventType: "audience_pulse.topic_dismissed",
        eventStatus: "success",
        metadata: { userId: USER_ID, topicId: TOPIC_ID },
      },
      {
        accountId: ACCOUNT_ID,
        workspaceId: WORKSPACE_ID,
        eventType: "audience_pulse.topic_restored",
        eventStatus: "success",
        metadata: { userId: USER_ID, topicId: TOPIC_ID },
      },
    ]);
  });

  it("links a draft document to a topic, audits the link, and reports a document outside the workspace", async () => {
    const links: Array<{ topicId: string; documentId: string; userId: string }> = [];
    const outcomes: Array<"changed" | "document_not_found"> = ["changed", "document_not_found"];
    const { service, calls } = createService({
      topicStateStore: topicStateStoreWith({
        async linkDraft(input) { links.push(input); return outcomes.shift()!; },
      }),
    });
    const input = { accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID, topicId: TOPIC_ID, documentId: DOCUMENT_ID };

    expect(await service.linkTopicDraft(input)).toBe("changed");
    expect(await service.linkTopicDraft(input)).toBe("document_not_found");

    expect(links).toEqual([
      { workspaceId: WORKSPACE_ID, topicId: TOPIC_ID, documentId: DOCUMENT_ID, userId: USER_ID },
      { workspaceId: WORKSPACE_ID, topicId: TOPIC_ID, documentId: DOCUMENT_ID, userId: USER_ID },
    ]);
    expect(calls.auditEvents).toEqual([{
      accountId: ACCOUNT_ID,
      workspaceId: WORKSPACE_ID,
      eventType: "audience_pulse.topic_draft_linked",
      eventStatus: "success",
      metadata: { userId: USER_ID, topicId: TOPIC_ID, documentId: DOCUMENT_ID },
    }]);
  });
});

describe("AudiencePulseService routines (#2032)", () => {
  const bookingRuns = (complete: number, abandoned: number): AudiencePulseRoutineRunSource => ({
    ...noRoutineRuns(),
    async readPeriod() {
      return [{
        routineId: "booking",
        agentId: "agent-1",
        outcomes: { complete, handoff: 0, action: 0, stuck: 0, consentDeclined: 0, abandoned, open: 0, noAnswerStarts: 2 },
        revisionIds: [],
        ranWithoutRevision: false,
        steps: [{ stepId: "ask_email", reachedCount: complete + abandoned, stoppedCount: abandoned }],
      }];
    },
  });
  const bookingCatalog: AudiencePulseRoutineCatalog = {
    async describe() {
      return new Map([["booking", {
        name: "Table booking",
        inCurrentVersion: true,
        steps: [{ stepId: "ask_email", label: "Ask for email" }],
        formerSteps: [],
        entrySteps: { stepId: "ask_email", versions: [] },
      }]]);
    },
  };
  const routinesOf = (
    started: number,
    completed: number,
    named: Array<{ routineId: string; mostStoppedStepId: string | null }> = [],
  ): AudiencePulseRoutinesSection => {
    const totals = { started, completed, handedOff: 0, stuck: 0, declined: 0, dropped: started - completed, inProgress: 0, startedAfterNoAnswer: 0 };
    return {
      totals,
      previousPeriod: null,
      routines: named.map(({ routineId, mostStoppedStepId }) => ({
        routineId,
        name: routineId,
        inCurrentVersion: true,
        counts: totals,
        previous: null,
        steps: [{ stepId: "ask_email", label: "Ask for email", inCurrentVersion: true, reachedCount: started, stoppedCount: started - completed }],
        mostStoppedStepId,
      })),
      unlistedRoutineCount: 0,
    };
  };
  const priorWithRoutines = (routines: AudiencePulseRoutinesSection) => {
    const snapshot = priorNarrativeSnapshot();
    return { ...snapshot, report: { ...snapshot.report, routines } };
  };

  it("saves how routines did with the report, and hands the summary call their figures", async () => {
    const prompts: string[] = [];
    let saved: AudiencePulseStoredReport | null = null;
    const { service, calls } = createService({
      routineRuns: bookingRuns(31, 13),
      routineCatalog: bookingCatalog,
      snapshotStore: {
        ...snapshotStoreFor(null),
        async replace(input) { saved = input.report; return { ...input, revision: "revision-1" }; },
      },
      inferenceFactory: {
        async create() {
          return {
            metadata: { capability: "chat", provider: "openai", model: "test" },
            async complete(request: ModelInferenceRequest) {
              prompts.push(request.prompt);
              if (request.dispatchRecord) request.dispatchRecord.dispatched = true;
              return { text: modelResponse };
            },
            stream() { throw new Error("not used"); },
          };
        },
      },
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    const expected = {
      totals: { started: 44, completed: 31, dropped: 13, startedAfterNoAnswer: 2 },
      routines: [{ name: "Table booking", mostStoppedStepId: "ask_email", previous: { started: 0 } }],
    };
    expect(result).toMatchObject({ kind: "completed", report: { routines: expected } });
    expect(saved).toMatchObject({
      routines: expected,
      routineDrillDown: { asOf: expect.any(String), entrySteps: [{ routineId: "booking", stepId: "ask_email", versions: [] }] },
    });
    // Kept for the drill-down, never served.
    expect(result.kind === "completed" ? result.report : null).not.toHaveProperty("routineDrillDown");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("\"routines\"");
    expect(prompts[0]).toContain("Table booking");
    expect(prompts[0]).toContain("Ask for email");
    expect(calls.auditEvents.at(-1)).toMatchObject({
      eventType: "audience_pulse.refresh_completed",
      metadata: { routineRunCount: 44 },
    });
  });

  it("saves a report of how routines did when visitors ran them but asked nothing, without a summary or quota", async () => {
    let saved: AudiencePulseStoredReport | null = null;
    const noQuestions: AudiencePulseServiceDependencies["historySource"] = {
      async read() { return { ...history(), coverage: { populationSize: 0, sampleSize: 0, sampled: false }, evidence: [] }; },
      async listEligibleQuestionIds() { return []; },
      async readPeriodOutcomes() { return []; },
      async rehydrate() { return new Map(); },
      async readEvidenceAnchor() { return null; },
    };
    const { service, calls } = createService({
      historySource: noQuestions,
      routineRuns: bookingRuns(3, 1),
      routineCatalog: bookingCatalog,
      snapshotStore: {
        ...snapshotStoreFor(null),
        async replace(input) { saved = input.report; return { ...input, revision: "revision-1" }; },
      },
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result).toMatchObject({
      kind: "completed",
      report: {
        coverage: { populationSize: 0, facetReadyQuestionCount: 0 },
        themes: [],
        totals: { questionCount: 0 },
        routines: { totals: { started: 4, completed: 3 }, routines: [{ name: "Table booking" }] },
      },
    });
    expect(result.kind === "completed" ? result.report.summary : "unread").toBeUndefined();
    expect(saved).toMatchObject({ routines: { totals: { started: 4 } }, routineDrillDown: { entrySteps: [{ routineId: "booking" }] } });
    expect(calls).toMatchObject({ inference: 0, reserve: 0, censusRun: 0, leaseRelease: 1 });
    expect(calls.auditEvents.at(-1)).toMatchObject({
      eventType: "audience_pulse.refresh_completed",
      metadata: { populationSize: 0, routineRunCount: 4 },
    });
  });

  it("finds no traffic when visitors asked nothing and ran no routine", async () => {
    const { service, calls } = createService({
      historySource: {
        async read() { return { ...history(), coverage: { populationSize: 0, sampleSize: 0, sampled: false }, evidence: [] }; },
        async listEligibleQuestionIds() { return []; },
        async readPeriodOutcomes() { return []; },
        async rehydrate() { return new Map(); },
        async readEvidenceAnchor() { return null; },
      },
      // Runs in the previous period only: nothing started in this one.
      routineRuns: { ...bookingRuns(0, 0), async readPeriod() { return []; } },
      routineCatalog: bookingCatalog,
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result.kind).toBe("no_traffic");
    expect(calls).toMatchObject({ inference: 0, reserve: 0, replace: 0 });
  });

  it("tells the summary call nothing about routines when none ran", async () => {
    const prompts: string[] = [];
    const { service } = createService({
      inferenceFactory: {
        async create() {
          return {
            metadata: { capability: "chat", provider: "openai", model: "test" },
            async complete(request: ModelInferenceRequest) {
              prompts.push(request.prompt);
              if (request.dispatchRecord) request.dispatchRecord.dispatched = true;
              return { text: modelResponse };
            },
            stream() { throw new Error("not used"); },
          };
        },
      },
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result).toMatchObject({ kind: "completed", report: { routines: { totals: { started: 0 }, routines: [] } } });
    expect(prompts[0]?.split("<audience-pulse-input>")[1]).not.toContain("\"routines\"");
  });

  it("saves the report without routines when run history cannot be read", async () => {
    const { service } = createService({
      routineRuns: { ...noRoutineRuns(), async readPeriod() { throw new Error("connection reset"); } },
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result.kind).toBe("completed");
    expect(result.kind === "completed" && "routines" in result.report).toBe(false);
  });

  it("saves routines with a report whose topics are still being prepared", async () => {
    const { service } = createService({
      routineRuns: bookingRuns(2, 1),
      routineCatalog: bookingCatalog,
      censusServiceFactory: {
        create: () => ({
          run: async () => Object.assign(censusResult(), { facetReadyQuestionCount: 0, fullyFacetReady: false, topics: [], unclassifiedCount: 2 }),
        } as unknown as CensusService),
      } satisfies CensusServiceFactory,
    });

    const result = await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(result).toMatchObject({ kind: "completed", report: { routines: { totals: { started: 3 } } } });
  });

  it("writes the narrative afresh when routines start running", async () => {
    const { service, calls } = createService({
      snapshotStore: snapshotStoreFor(priorNarrativeSnapshot()),
      routineRuns: bookingRuns(10, 2),
      routineCatalog: bookingCatalog,
    });

    await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(calls.inference).toBe(1);
  });

  it("keeps the narrative while routine figures hold steady, and writes it afresh once they move", async () => {
    const prior = (routines: AudiencePulseRoutinesSection) => priorWithRoutines(routines);
    const booking = [{ routineId: "booking", mostStoppedStepId: "ask_email" }];
    const steady = createService({
      snapshotStore: snapshotStoreFor(prior(routinesOf(12, 10, booking))),
      routineRuns: bookingRuns(10, 2),
      routineCatalog: bookingCatalog,
    });
    const moved = createService({
      snapshotStore: snapshotStoreFor(prior(routinesOf(12, 10, booking))),
      routineRuns: bookingRuns(5, 7),
      routineCatalog: bookingCatalog,
    });

    await steady.service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });
    await moved.service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(steady.calls.inference).toBe(0);
    expect(moved.calls.inference).toBe(1);
  });

  it("writes the narrative afresh when the summary would name another routine, though the totals hold", async () => {
    const { service, calls } = createService({
      snapshotStore: snapshotStoreFor(priorWithRoutines(routinesOf(12, 10, [{ routineId: "class-booking", mostStoppedStepId: "ask_email" }]))),
      routineRuns: bookingRuns(10, 2),
      routineCatalog: bookingCatalog,
    });

    await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(calls.inference).toBe(1);
  });

  it("writes the narrative afresh when the step most runs stop at moves, though the totals hold", async () => {
    const { service, calls } = createService({
      snapshotStore: snapshotStoreFor(priorWithRoutines(routinesOf(12, 10, [{ routineId: "booking", mostStoppedStepId: "ask_name" }]))),
      routineRuns: bookingRuns(10, 2),
      routineCatalog: bookingCatalog,
    });

    await service.refresh({ accountId: ACCOUNT_ID, userId: USER_ID, workspaceId: WORKSPACE_ID });

    expect(calls.inference).toBe(1);
  });

  it("lists a saved routine's stopped runs from the report's period", async () => {
    const generatedAt = new Date("2026-08-01T00:00:00.000Z");
    const snapshot = priorNarrativeSnapshot();
    const reads: unknown[] = [];
    const { service } = createService({
      snapshotStore: snapshotStoreFor({
        ...snapshot,
        generatedAt,
        report: {
          ...snapshot.report,
          generatedAt: generatedAt.toISOString(),
          routines: { ...routinesOf(1, 0), routines: [{
            routineId: "booking",
            name: "Table booking",
            inCurrentVersion: true,
            counts: routinesOf(1, 0).totals,
            previous: null,
            mostStoppedStepId: null,
            steps: [],
          }] },
        },
      }),
      routineRuns: {
        ...noRoutineRuns(),
        async listStoppedRuns(input) {
          reads.push(input);
          return { runs: [{ conversationId: "c-1", stepId: "ask_email", outcome: "dropped", endedAt: generatedAt }], total: 1 };
        },
      },
    });

    const result = await service.listRoutineStoppedRuns({
      accountId: ACCOUNT_ID,
      userId: USER_ID,
      workspaceId: WORKSPACE_ID,
      routineId: "booking",
      reportGeneratedAt: generatedAt.toISOString(),
      offset: 0,
      limit: 25,
    });

    expect(reads).toMatchObject([{ analysisStart: snapshot.period.start, analysisEnd: snapshot.period.end, stepId: null }]);
    expect(result).toEqual({
      kind: "completed",
      page: { runs: [{ conversationId: "c-1", stepId: "ask_email", outcome: "dropped", endedAt: generatedAt.toISOString() }], total: 1, nextOffset: null },
    });
  });
});
