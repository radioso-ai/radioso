import { describe, expect, it } from "vitest";

import { createRoutineRunCloseTelemetry } from "../../../src/modules/routines/public.js";
import { MetricsRegistry } from "../../../src/shared/observability/metrics/metricsRegistry.js";

const closesCounted = (metricsRegistry: MetricsRegistry): string[] =>
  metricsRegistry.renderPrometheus().split("\n").filter((line) => line.startsWith("radioso_routine_run_closes_total{"));

describe("routine run close telemetry (#2031)", () => {
  it("counts run closes by outcome and by what closed them, ids never among the labels", () => {
    const metricsRegistry = new MetricsRegistry();
    const telemetry = createRoutineRunCloseTelemetry(metricsRegistry);

    telemetry.closed({ outcome: "complete", closedBy: "ending", count: 1 });
    telemetry.closed({ outcome: "abandoned", closedBy: "sweep", count: 3 });
    telemetry.closed({ outcome: "abandoned", closedBy: "replacement", count: 1 });
    telemetry.closed({ outcome: "abandoned", closedBy: "sweep", count: 2 });

    expect(closesCounted(metricsRegistry).sort()).toEqual([
      'radioso_routine_run_closes_total{closed_by="ending",outcome="complete"} 1',
      'radioso_routine_run_closes_total{closed_by="replacement",outcome="abandoned"} 1',
      'radioso_routine_run_closes_total{closed_by="sweep",outcome="abandoned"} 5',
    ]);
  });

  it("counts nothing for a sweep that closed no run, and runs without a registry", () => {
    const metricsRegistry = new MetricsRegistry();
    createRoutineRunCloseTelemetry(metricsRegistry).closed({ outcome: "abandoned", closedBy: "sweep", count: 0 });
    expect(closesCounted(metricsRegistry)).toEqual([]);

    expect(() => createRoutineRunCloseTelemetry(null).closed({ outcome: "stuck", closedBy: "ending", count: 1 })).not.toThrow();
  });
});
