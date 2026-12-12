import { describe, expect, it, vi } from "vitest";

import {
  AUDIENCE_PULSE_ROUTINE_LIMIT,
  AUDIENCE_PULSE_ROUTINE_STEP_LIMIT,
  buildAudiencePulseRoutinesSection,
} from "../../../src/modules/audiencePulse/domain/routines.js";
import { OPERATOR_MCP_MAX_RESULT_BYTES } from "../../../src/modules/operatorCopilot/payloadCompaction.js";
import { createAudiencePulseCopilotTools } from "../../../src/modules/operatorCopilot/tools/audiencePulse.js";
import { createEvalCopilotTools } from "../../../src/modules/operatorCopilot/tools/eval.js";
import { createQualityCopilotTools } from "../../../src/modules/operatorCopilot/tools/quality.js";
import type { CopilotEvalCaseSummary } from "../../../src/modules/operatorCopilot/contracts/evalCases.js";
import type { CopilotQualityTurn } from "../../../src/modules/operatorCopilot/tools/quality.js";

const qualityTurn: CopilotQualityTurn = {
  assistantMessageId: "message-1",
  conversationId: "conversation-1",
  agentId: "agent-1",
  agentName: "Support",
  question: "Where is my order?",
  questionPhotoCount: 0,
  answerPreview: "I could not find it.",
  createdAt: "2026-08-20T09:00:00.000Z",
  feedback: { downCount: 1, latestDownUpdatedAt: "2026-08-20T09:05:00.000Z", comments: [] },
  triage: { state: "open", version: 0 },
};

const context = {
  workspaceId: "workspace-1",
  accountId: "account-1",
  operatorUserId: "operator-1",
  surface: "dashboard" as const,
  currentAuthorization: { hasAllPermissions: vi.fn(async () => true) },
  pageContext: { view: "evals" as const, agentId: "agent-1", conversationId: null, selection: null, entities: [] },
};

describe("copilot analytics readers", () => {
  it("provides bounded eval, quality, and stored audience readers with their required permissions", async () => {
    // The extra field is deliberate: the reader passes the whole eval row through, so the payload
    // bound has to hold for fields the port does not name.
    const listWithLatestRun = vi.fn(async (): Promise<ReadonlyArray<CopilotEvalCaseSummary>> => [{
      id: "case-1",
      name: "Checkout",
      status: "failing",
      updatedAt: "2026-08-20T10:00:00.000Z",
      agent: { agentId: "agent-1", name: "Support" },
      latestRun: { startedAt: "2026-08-20T10:00:00.000Z", completedAt: "2026-08-20T10:01:00.000Z" },
      oversized: "x".repeat(1_000),
    } as CopilotEvalCaseSummary]);
    const voice = { calls: 4, turns: 21, firstSpeechMedianMs: 2_100, turnLimitTurns: 1, interruptions: 3, callbackCalls: 1 };
    const getQualityStats = vi.fn(async () => ({ backlog: { grounding_gaps: 1 }, voice }));
    const listLowQualityTurns = vi.fn(async (): Promise<{ items: CopilotQualityTurn[]; total: number }> => ({ items: [qualityTurn], total: 1 }));
    const read = vi.fn(async () => ({ kind: "completed" as const, report: { themes: [{ title: "Checkout questions" }] } }));
    const refreshStatus = vi.fn(async () => ({ pending: true }));
    const descriptors = [
      ...createEvalCopilotTools({ evalResultsService: { listWithLatestRun } }),
      ...createQualityCopilotTools({ qualitySignalsService: { getQualityStats, listLowQualityTurns } }),
      ...createAudiencePulseCopilotTools({ audiencePulseService: { read, refreshStatus } }),
    ];

    expect(descriptors.map(({ name, requiredPermissions, shape }) => ({ name, requiredPermissions, shape }))).toEqual([
      { name: "eval_results", requiredPermissions: ["workspace.retrieval.query"], shape: "read" },
      { name: "quality_signals", requiredPermissions: ["workspace.quality.read"], shape: "read" },
      { name: "audience_topics", requiredPermissions: ["workspace.quality.read"], shape: "read" },
    ]);

    const evalResult = await descriptors[0].createTool(context).invoke({}, {} as never);
    const qualityResult = await descriptors[1].createTool(context).invoke({}, {} as never);
    const audienceResult = await descriptors[2].createTool(context).invoke({}, {} as never);

    expect(listWithLatestRun).toHaveBeenCalledWith("workspace-1");
    expect(getQualityStats).toHaveBeenCalledWith("workspace-1", { range: "30d", agentId: "agent-1" });
    expect(listLowQualityTurns).toHaveBeenCalledWith("workspace-1", { limit: 20, agentId: "agent-1" });
    expect(read).toHaveBeenCalledWith({ accountId: "account-1", userId: "operator-1", workspaceId: "workspace-1" });
    expect(refreshStatus).toHaveBeenCalledWith({ accountId: "account-1", userId: "operator-1", workspaceId: "workspace-1" });
    expect(JSON.stringify(evalResult).length).toBeGreaterThan(0);
    expect(JSON.stringify(evalResult)).not.toContain("x".repeat(1_000));
    expect(qualityResult).toMatchObject({ summary: { backlog: { grounding_gaps: 1 }, voice } });
    expect(audienceResult).toMatchObject({ result: { kind: "completed" }, preparation: { pending: true } });
  });
});

describe("audience_topics result size", () => {
  const uuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
  // Three UTF-8 bytes a character: the most a report's text can cost.
  const wide = (length: number) => "語".repeat(length);

  /** Topics with as many examples as a report shows; at forty of `wide` 1,200-character questions, the most a report holds. */
  const topics = (count: number, questionLength: number, unit: (length: number) => string = wide) => Array.from({ length: count }, (_, topic) => ({
    id: uuid(topic),
    title: unit(80),
    description: unit(300),
    memberCount: 100_000,
    share: 0.5,
    weeklyPulse: Array.from({ length: 5 }, (_, week) => ({ weekStart: "2026-11-02T00:00:00.000Z", count: 10_000 + week })),
    answers: { answered: 10_000, partial: 10_000, unanswered: 10_000, unclear: 10_000, outOfScope: 10_000, notAssessed: 10_000 },
    evidence: Array.from({ length: 12 }, (_, example) => ({
      reference: `ev-${topic}-${example}`,
      conversationId: uuid(example),
      messageId: uuid(example),
      question: unit(questionLength),
      occurrenceCount: 10_000,
      answerStatus: "unanswered",
    })),
  }));

  /** Twenty routines whose steps all stopped runs, every name and label as long as a report keeps it. */
  const maximalRoutines = () => {
    const routineIds = Array.from({ length: AUDIENCE_PULSE_ROUTINE_LIMIT }, (_, index) => `${"r".repeat(190)}${String(index).padStart(10, "0")}`);
    const stepId = (index: number) => `${"s".repeat(110)}${String(index).padStart(10, "0")}`;
    const steps = Array.from({ length: AUDIENCE_PULSE_ROUTINE_STEP_LIMIT + 20 }, (_, index) => ({ stepId: stepId(index), label: wide(400) }));
    const outcomes = { complete: 1_000_000, handoff: 1_000_000, action: 0, stuck: 1_000_000, consentDeclined: 1_000_000, abandoned: 1_000_000, open: 1_000_000, noAnswerStarts: 1_000_000 };
    return buildAudiencePulseRoutinesSection({
      current: routineIds.map((routineId) => ({
        routineId,
        agentId: "agent-1",
        outcomes,
        revisionIds: [],
        ranWithoutRevision: false,
        steps: steps.map((step) => ({ stepId: step.stepId, reachedCount: 1_000_000, stoppedCount: 1_000 })),
      })),
      previous: { period: { start: new Date("2026-10-01T00:00:00.000Z"), end: new Date("2026-11-01T00:00:00.000Z") }, routines: routineIds.map((routineId) => ({ routineId, outcomes })) },
      descriptions: new Map(routineIds.map((routineId) => [routineId, {
        name: wide(400),
        inCurrentVersion: true,
        steps,
        formerSteps: [],
        entrySteps: { stepId: stepId(0), versions: [] },
      }])),
      entryCounts: [],
    });
  };

  const readWith = async (report: Record<string, unknown>) => {
    const [descriptor] = createAudiencePulseCopilotTools({
      audiencePulseService: { read: async () => ({ kind: "completed", report }), refreshStatus: async () => ({ pending: false }) },
    });
    return descriptor.createTool(context).invoke({}, {} as never) as Promise<Record<string, unknown>>;
  };

  it("reads a report's routines whole, at their largest, beside a busy report's topics", async () => {
    const routines = maximalRoutines();

    const result = await readWith({ themes: topics(20, 200, (length) => "q".repeat(length)), routines });

    expect(result).toMatchObject({ result: { report: { routines } } });
    expect(result).not.toHaveProperty("truncation");
    expect(Buffer.byteLength(JSON.stringify(result), "utf8")).toBeLessThanOrEqual(OPERATOR_MCP_MAX_RESULT_BYTES);
  });

  it("stays within what one operator MCP result carries at the largest topics and routines a report holds", async () => {
    const result = await readWith({ themes: topics(40, 1_200), routines: maximalRoutines() });

    expect(Buffer.byteLength(JSON.stringify(result), "utf8")).toBeLessThanOrEqual(OPERATOR_MCP_MAX_RESULT_BYTES);
    // Cut to fit, and saying so, rather than failing the call.
    expect(result).toMatchObject({ truncation: { truncated: true } });
  });
});
