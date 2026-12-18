import { z } from "zod";

import type { AgentTraceEvent } from "../../shared/agent-runtime/index.js";
import { isStructuredAppError } from "../../shared/domain/errors.js";

/**
 * A Ray tool's typed refusal: the call ran and the tool declined it, so Ray reads the code and the
 * reason as the call's result and carries on. A thrown error would instead count against the turn,
 * and the runtime ends a turn that repeats a failing call. The code is a stable snake_case value
 * the turn audits; the reason is the tool's own sentence, for the model only.
 */
export const copilotToolRefusalSchema = z.object({
  refused: z.object({ code: z.string().regex(/^[a-z][a-z0-9_]*$/u), reason: z.string().min(1) }).strict(),
});
export type CopilotToolRefusal = z.infer<typeof copilotToolRefusalSchema>;

export const copilotToolRefusal = (code: string, reason: string): CopilotToolRefusal => ({ refused: { code, reason } });

/** The refusal's code when a tool's output is a refusal, ignoring what the catalog adds beside it; null for any other output. */
export const copilotToolRefusalOf = (output: unknown): CopilotToolRefusal["refused"] | null => {
  const parsed = copilotToolRefusalSchema.safeParse(output);
  return parsed.success ? parsed.data.refused : null;
};

/** What a thrown error stands for in an audit: an application error's own code, otherwise its class. Never its message. */
export const thrownErrorCode = (error: unknown): string => {
  if (isStructuredAppError(error)) return error.code;
  return error instanceof Error ? error.constructor.name : "non_error";
};

/**
 * The audit entry for a call that did not do its work, as `tool:code`: a rejected call's reason, a
 * failed call's error code (`thrown` holds the codes of the errors this turn's tools threw, in
 * order per call id), or a refusal's code. Null for every other trace.
 */
export const copilotToolFailureCode = (trace: AgentTraceEvent, thrown: Map<string, string[]>): string | null => {
  if (trace.kind === "tool_call_rejected") return `${trace.toolName}:${trace.reason}`;
  if (trace.kind === "tool_call_failed") return `${trace.toolName}:${thrown.get(trace.callId)?.shift() ?? "error"}`;
  if (trace.kind !== "tool_call_completed") return null;
  const refusal = copilotToolRefusalOf(trace.output);
  return refusal ? `${trace.toolName}:${refusal.code}` : null;
};
