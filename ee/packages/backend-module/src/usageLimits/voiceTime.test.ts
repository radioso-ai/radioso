import { describe, expect, it } from "vitest";

import { voiceTenthsBetween } from "./voiceTime.js";

describe("voiceTenthsBetween", () => {
  it("charges a call's seconds pro rata, rounding the running total up so per-turn rounding never drifts", () => {
    // Five tenths a minute: a tenth every twelve seconds.
    expect(voiceTenthsBetween(0, 60, 5)).toBe(5);
    expect(voiceTenthsBetween(60, 90, 5)).toBe(3);
    expect(voiceTenthsBetween(0, 7, 5)).toBe(1);
    // The next seven seconds stay inside the tenth the first seven already paid for.
    expect(voiceTenthsBetween(7, 12, 5)).toBe(0);
    const turns = [7, 5, 31, 2, 15];
    let total = 0;
    let charged = 0;
    for (const seconds of turns) {
      charged += voiceTenthsBetween(total, total + seconds, 5);
      total += seconds;
    }
    expect(charged).toBe(Math.ceil((total * 5) / 60));
  });

  it("charges nothing for no time", () => {
    expect(voiceTenthsBetween(42, 42, 5)).toBe(0);
  });
});
