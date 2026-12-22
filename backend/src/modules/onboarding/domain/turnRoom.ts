import type { ProbeTurnClaim } from "../contracts/turnRoom.js";

/**
 * Whether a probe turn may take room: a key already claimed is free, a missing limit never
 * refuses, and a workspace whose turns (Ray's and the probes') have reached the limit is refused.
 */
export const decideProbeTurnClaim = (input: { readonly alreadyClaimed: boolean; readonly used: number; readonly limit: number | null }): ProbeTurnClaim => {
  if (input.alreadyClaimed) return "already_claimed";
  if (input.limit !== null && input.used >= input.limit) return "turn_cap";
  return "claimed";
};
