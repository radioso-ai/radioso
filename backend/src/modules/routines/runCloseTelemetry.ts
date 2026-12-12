import type { RoutineRunCloseObserver } from "../../shared/domain/routineRun.js";
import type { MetricsRegistry } from "../../shared/observability/metrics/metricsRegistry.js";

const ROUTINE_RUN_CLOSES_TOTAL = "routine_run_closes_total";
const CLOSES_HELP = "Routine runs closed, by outcome and by what closed them: the run's ending, the retention sweep, another run replacing its state, or a turn clearing it.";

/**
 * Counts routine runs as they close (#2031), `routine_run_closes_total{outcome, closed_by}`, so a
 * rise in runs visitors leave shows. Labels are the outcome and the closer only: never an id, a
 * step, or a value.
 */
export const createRoutineRunCloseTelemetry = (
  metricsRegistry: Pick<MetricsRegistry, "incrementCounter"> | null,
): RoutineRunCloseObserver => ({
  closed({ outcome, closedBy, count }) {
    if (count > 0) {
      metricsRegistry?.incrementCounter(ROUTINE_RUN_CLOSES_TOTAL, { help: CLOSES_HELP, labels: { outcome, closed_by: closedBy }, value: count });
    }
  },
});
