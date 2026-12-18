/**
 * How a drafted routine came to be, as the starter pack reports it and a brief stores it: the
 * model's first draft validates, the drafter's own retry with the validation diagnostics produced
 * the valid one, or neither did and the fixed message-taking routine stands in.
 */
export const routineOrigins = ["drafted", "repaired", "fallback"] as const;
export type RoutineOrigin = (typeof routineOrigins)[number];
