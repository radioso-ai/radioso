/** What claiming a probe turn came to: `claimed` spent one, `already_claimed` is a retry of the same turn (free), `turn_cap` refused it. */
export const probeTurnClaims = ["claimed", "already_claimed", "turn_cap"] as const;
export type ProbeTurnClaim = (typeof probeTurnClaims)[number];

/**
 * The room a probe turn takes from the workspace's onboarding turn cap, the one Ray's own turns
 * spend. A claim is keyed, so a retry of the same probe costs nothing, and a refusal spends nothing.
 */
export interface OnboardingTurnRoom {
  claim(input: { workspaceId: string; briefId: string; key: string }): Promise<ProbeTurnClaim>;
}
