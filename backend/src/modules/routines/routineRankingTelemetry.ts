import type { AppLogger } from "../../shared/observability/logger.js";
import type { MetricsRegistry } from "../../shared/observability/metrics/metricsRegistry.js";
import type { RoutineRankingObserver } from "./domain.js";

interface RoutineRankingTelemetryContext {
  logger: Pick<AppLogger, "debug">;
  metricsRegistry: Pick<MetricsRegistry, "incrementCounter"> | null;
  agentId: string;
  workspaceId?: string;
}

/**
 * Counts the rankings of every ranked routine decision, from the turn planner or the staged
 * ranker alike, by verdict (#1927): `routine`, `information`, or `unjudged` when the ranker left
 * the verdict out and the ranking stood on its confidence alone, as an OpenAI-compatible provider
 * given no response schema can. A decision that held a routine back or ranked without a verdict
 * is also logged at debug level, with counts and routine ids only, never text.
 */
export const routineRankingTelemetry = (context: RoutineRankingTelemetryContext): RoutineRankingObserver => (report) => {
  const counts = {
    routine: report.rankingCount - report.informationRankingCount - report.unjudgedRankingCount,
    information: report.informationRankingCount,
    unjudged: report.unjudgedRankingCount,
  };
  for (const [verdict, value] of Object.entries(counts)) {
    if (value > 0) {
      context.metricsRegistry?.incrementCounter("routine_activation_rankings_total", {
        help: "Routine rankings by the verdict on what the message asks of the routine",
        labels: { verdict },
        value,
      });
    }
  }
  if (report.heldBackRoutineIds.length === 0 && report.unjudgedRankingCount === 0) {
    return;
  }
  context.logger.debug(
    {
      event: "routine.activation.rankings",
      rankingCount: report.rankingCount,
      informationRankingCount: report.informationRankingCount,
      unjudgedRankingCount: report.unjudgedRankingCount,
      heldBackRoutineIds: report.heldBackRoutineIds,
      agentId: context.agentId,
      workspaceId: context.workspaceId,
    },
    "Routine rankings held a routine back or came without a verdict",
  );
};
