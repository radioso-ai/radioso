import { describe, expect, it } from "vitest";

import { decideProbeTurnClaim } from "../../../src/modules/onboarding/domain/turnRoom.js";

describe("decideProbeTurnClaim", () => {
  it("claims while the turns used are below the limit, and refuses at it", () => {
    expect(decideProbeTurnClaim({ alreadyClaimed: false, used: 79, limit: 80 })).toBe("claimed");
    expect(decideProbeTurnClaim({ alreadyClaimed: false, used: 80, limit: 80 })).toBe("turn_cap");
    expect(decideProbeTurnClaim({ alreadyClaimed: false, used: 200, limit: 80 })).toBe("turn_cap");
  });

  it("charges a key already claimed nothing, even at the limit", () => {
    expect(decideProbeTurnClaim({ alreadyClaimed: true, used: 80, limit: 80 })).toBe("already_claimed");
  });

  it("never refuses a plan without a limit", () => {
    expect(decideProbeTurnClaim({ alreadyClaimed: false, used: 10_000, limit: null })).toBe("claimed");
  });

  it("counts a limit of zero as no room", () => {
    expect(decideProbeTurnClaim({ alreadyClaimed: false, used: 0, limit: 0 })).toBe("turn_cap");
  });
});
