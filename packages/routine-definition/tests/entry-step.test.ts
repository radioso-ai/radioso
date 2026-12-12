import { describe, expect, it } from "vitest";

import { routineEntryStepId } from "../src/index.js";

describe("routineEntryStepId", () => {
  it("is the step with the lowest ordinal, whatever order the steps are listed in", () => {
    expect(routineEntryStepId([
      { stableStepId: "ask_email", ordinal: 2 },
      { stableStepId: "ask_name", ordinal: 1 },
      { stableStepId: "pick_a_time", ordinal: 3 },
    ])).toBe("ask_name");
  });

  it("keeps the first listed of steps that share an ordinal, as the compiler's stable sort does", () => {
    expect(routineEntryStepId([
      { stableStepId: "first", ordinal: 0 },
      { stableStepId: "second", ordinal: 0 },
    ])).toBe("first");
  });

  it("is null for a routine with no steps", () => {
    expect(routineEntryStepId([])).toBeNull();
  });
});
