import { describe, expect, it, vi } from "vitest";

import { routineRankingTelemetry } from "../../src/modules/routines/routineRankingTelemetry.js";

const context = () => ({
  logger: { debug: vi.fn() },
  metricsRegistry: { incrementCounter: vi.fn() },
  agentId: "agent_1",
  workspaceId: "ws_1",
});

const countedVerdicts = (telemetry: ReturnType<typeof context>) =>
  telemetry.metricsRegistry.incrementCounter.mock.calls.map(([name, options]) => [name, options.labels, options.value]);

describe("routineRankingTelemetry (#1927)", () => {
  it("counts every ranking by its verdict, from the planner and the staged ranker alike", () => {
    const telemetry = context();

    routineRankingTelemetry(telemetry)({
      rankingCount: 4,
      informationRankingCount: 1,
      unjudgedRankingCount: 1,
      heldBackRoutineIds: [],
    });

    expect(countedVerdicts(telemetry)).toEqual([
      ["routine_activation_rankings_total", { verdict: "routine" }, 2],
      ["routine_activation_rankings_total", { verdict: "information" }, 1],
      ["routine_activation_rankings_total", { verdict: "unjudged" }, 1],
    ]);
  });

  it("counts nothing for a verdict no ranking carried", () => {
    const telemetry = context();

    routineRankingTelemetry(telemetry)({
      rankingCount: 2,
      informationRankingCount: 0,
      unjudgedRankingCount: 0,
      heldBackRoutineIds: [],
    });

    expect(countedVerdicts(telemetry)).toEqual([["routine_activation_rankings_total", { verdict: "routine" }, 2]]);
  });

  it("logs a decision that held a routine back, or ranked without a verdict, with counts and routine ids only", () => {
    const telemetry = context();

    routineRankingTelemetry(telemetry)({
      rankingCount: 2,
      informationRankingCount: 1,
      unjudgedRankingCount: 0,
      heldBackRoutineIds: ["book-course"],
    });

    expect(telemetry.logger.debug).toHaveBeenCalledExactlyOnceWith(
      {
        event: "routine.activation.rankings",
        rankingCount: 2,
        informationRankingCount: 1,
        unjudgedRankingCount: 0,
        heldBackRoutineIds: ["book-course"],
        agentId: "agent_1",
        workspaceId: "ws_1",
      },
      "Routine rankings held a routine back or came without a verdict",
    );
  });

  it("logs nothing when every ranking carried a verdict and none was held back", () => {
    const telemetry = context();

    routineRankingTelemetry(telemetry)({
      rankingCount: 3,
      informationRankingCount: 1,
      unjudgedRankingCount: 0,
      heldBackRoutineIds: [],
    });

    expect(telemetry.logger.debug).not.toHaveBeenCalled();
  });
});
