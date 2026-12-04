import type { MessageSource } from "@radioso/conversation-contract";
import { z } from "zod";

import type { UserMessageInputMetadata } from "./chatInputMetadata.js";
import type { GroundingDiagnosticSnapshot } from "./groundingDiagnostic.js";

export type MessageRole = "user" | "assistant" | "system";

/**
 * How much of a stored assistant reply the caller heard before speaking over it, counted in the
 * characters the channel spoke (the reply as speech text), not in the stored content. `partial`:
 * the caller cut the reply off while it was still being spoken, so only the sentences they heard
 * whole are stored, and `spokenCharacterCount` counts what reached the channel's runtime;
 * otherwise the reply finished and is stored whole.
 */
export const replyInterruptionSchema = z.object({
  heardCharacterCount: z.number().int().nonnegative(),
  spokenCharacterCount: z.number().int().nonnegative(),
  partial: z.boolean(),
});
export type ReplyInterruption = z.infer<typeof replyInterruptionSchema>;

/**
 * Where a teammate's reply stands on a conversation whose caller hears replies rather than reads
 * them, as readers see it: `pending` from the moment it is stored, `spoken` once a turn of the call
 * spoke it and the caller heard it to its end (`spokenAt`: when that turn ended), `skipped` when
 * it has no words a call can speak. A call speaks only when its caller does, so a reply waits for
 * the caller's next turn.
 */
export const operatorReplySpeechSchema = z.object({
  state: z.enum(["pending", "spoken", "skipped"]),
  spokenAt: z.string().datetime().optional(),
});
export type OperatorReplySpeech = z.infer<typeof operatorReplySpeechSchema>;

export interface MessageRecord {
  id: string;
  conversationId: string;
  workspaceId: string;
  role: MessageRole;
  content: string;
  source?: MessageSource;
  metadata?: Record<string, unknown>;
  inputMetadata?: UserMessageInputMetadata;
  skillName?: string;
  skillOutcome?: string;
  skillStatus?: string;
  /** Visitor-perceived time from request receipt through the final assistant answer, in milliseconds. */
  totalLatencyMs?: number;
  grounding?: GroundingDiagnosticSnapshot;
  /** On an assistant reply the caller spoke over: how much of it they heard. */
  interruption?: ReplyInterruption;
  /** On a teammate's reply to a caller: whether the call has spoken it yet. */
  speech?: OperatorReplySpeech;
  createdAt: Date;
}

export const deriveMessageSourceFromRole = (role: MessageRole): MessageSource => {
  switch (role) {
    case "user":
      return "customer";
    case "assistant":
      return "ai_agent";
    case "system":
      return "system";
  }
};
