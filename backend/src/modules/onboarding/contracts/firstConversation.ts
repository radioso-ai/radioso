/**
 * The first conversation a visitor has with the agent a brief sets up: how it is found, what the
 * card reports about it, and the audit of the operator's "was that you?" answer. Composition
 * implements the ports over Postgres and the audit log.
 */

/** The channels a visitor reaches a published agent on: the hosted link and the website embed. */
export const VISITOR_SOURCE_CHANNELS = ["anonymous", "website_embed"] as const;
export type VisitorSourceChannel = (typeof VISITOR_SOURCE_CHANNELS)[number];

/** How a routine run ended, as `routine_runs.outcome` stores it. */
export const routineRunOutcomes = ["complete", "handoff", "action", "stuck", "consent_declined", "abandoned"] as const;
export type RoutineRunOutcome = (typeof routineRunOutcomes)[number];

/**
 * What the conversation's rows say, never its words: when and where it began, the routine that
 * ran, and the notice its hand-off produced. `latestDelivery` is the stored outcome of the latest
 * hand-off or contact-request delivery for this conversation.
 */
export interface FirstConversationFacts {
  readonly conversationId: string;
  readonly startedAt: Date;
  readonly channel: VisitorSourceChannel;
  /** The routine run that started last; null when none ran. */
  readonly routine: { readonly routineId: string; readonly outcome: RoutineRunOutcome | null } | null;
  /** Some routine run of the conversation ended in a hand-off. */
  readonly routineHandedOff: boolean;
  readonly latestDelivery: string | null;
}

export interface FirstConversationSource {
  /**
   * The earliest production conversation on the hosted link or the website embed, since `since`,
   * that the agent itself answered: not a probe, a Test Chat run, an API channel or a teammate's
   * takeover reply. Null when there is none yet.
   */
  findFirst(input: { workspaceId: string; agentId: string; since: Date }): Promise<{ readonly conversationId: string } | null>;
  /** The conversation's facts; null when it is gone or is no longer a conversation of this agent. */
  facts(input: { workspaceId: string; agentId: string; conversationId: string }): Promise<FirstConversationFacts | null>;
}

/** Whether an agent is published and has a public door: the hosted link or the website embed switched on. */
export interface AgentLiveSurface {
  read(input: { workspaceId: string; agentId: string }): Promise<{ readonly published: boolean; readonly hasPublicDoor: boolean }>;
}

/** Who said whose conversation the first one was, kept content-free. */
export interface FirstConversationAudit {
  record(input: {
    readonly workspaceId: string;
    readonly briefId: string;
    readonly conversationId: string;
    readonly operatorUserId: string;
    readonly by: "operator" | "visitor";
  }): Promise<void>;
}
