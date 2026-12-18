import { AppError, notFound } from "../../shared/domain/errors.js";
import type { TelemetryService } from "../../shared/observability/telemetry/telemetryService.js";
import type { BriefRecord, BriefStore } from "./contracts/briefs.js";
import type { AgentLiveSurface, FirstConversationAudit, FirstConversationSource } from "./contracts/firstConversation.js";
import { assistantNameOf, guestsGetOf, launchCardRefSchemas, type LaunchCardAnswer } from "./domain/launchCards.js";
import { handOffResultOf } from "./domain/handOffDelivery.js";

export interface LaunchCardsDependencies {
  readonly briefs: Pick<BriefStore, "find" | "listSlots" | "markFirstConversation">;
  readonly live: AgentLiveSurface;
  readonly conversations: Pick<FirstConversationSource, "facts">;
  readonly audit: FirstConversationAudit;
  readonly telemetry?: Pick<TelemetryService, "emit"> | null;
  readonly logger?: { warn(payload: Record<string, unknown>, message: string): void } | null;
}

const cardStale = (message: string): AppError => new AppError(409, "card_stale", message);
const goLiveNotPublished = (): AppError => new AppError(409, "go_live_not_published", "The assistant is not published yet, so going live is not done.");
const goLiveLinkOff = (): AppError => new AppError(409, "go_live_link_off", "The link is not switched on, so it cannot be reported as on.");

/**
 * The two cards that close the interview. Going live is the operator's own click, made through the
 * agent's publish routes; the card only checks what it was told against the agent's real state.
 * The first conversation's card reports what the rows say about a visitor's first conversation
 * and takes the operator's answer to "was that you?", which ends setup. No visitor text is read.
 */
export class LaunchCards {
  constructor(private readonly deps: LaunchCardsDependencies) {}

  /** Whether the brief's agent is published: the plan asks for going live until it is. */
  async published(brief: Pick<BriefRecord, "workspaceId" | "agentId">): Promise<boolean> {
    return (await this.deps.live.read({ workspaceId: brief.workspaceId, agentId: brief.agentId })).published;
  }

  async presentGoLive(input: { workspaceId: string; cardRef: unknown }): Promise<Readonly<Record<string, unknown>> | null> {
    const ref = launchCardRefSchemas.go_live.safeParse(input.cardRef);
    const brief = ref.success ? await this.deps.briefs.find({ workspaceId: input.workspaceId, briefId: ref.data.briefId }) : null;
    if (!brief) return null;
    const [slots, live] = await Promise.all([this.deps.briefs.listSlots(brief.id), this.deps.live.read({ workspaceId: brief.workspaceId, agentId: brief.agentId })]);
    return {
      agentId: brief.agentId,
      assistantName: assistantNameOf(slots),
      published: live.published,
      publicDoor: live.hasPublicDoor,
      linkSwitchDefault: true,
      guestsGet: guestsGetOf(slots),
    };
  }

  /** Accepts the click only against the real state: the assistant published and, when the link is reported on, a public door. */
  async answerGoLive(input: { workspaceId: string; cardRef: unknown; answer: LaunchCardAnswer<"go_live"> }): Promise<"recorded"> {
    const brief = await this.requireBrief(launchCardRefSchemas.go_live.safeParse(input.cardRef), input.workspaceId);
    if (brief.signedAt === null || brief.setupCompletedAt !== null) throw cardStale("This brief's job description is not waiting to go live.");
    const live = await this.deps.live.read({ workspaceId: brief.workspaceId, agentId: brief.agentId });
    if (!live.published) throw goLiveNotPublished();
    if (input.answer.linkEnabled && !live.hasPublicDoor) throw goLiveLinkOff();
    void this.deps.telemetry?.emit({
      eventType: "onboarding.card_answered",
      correlation: { workspaceId: brief.workspaceId },
      metadata: { briefId: brief.id, agentId: brief.agentId, cardType: "go_live", answerKind: "chip" },
    }).catch(() => undefined);
    return "recorded";
  }

  async presentFirstConversation(input: { workspaceId: string; cardRef: unknown }): Promise<Readonly<Record<string, unknown>> | null> {
    const ref = launchCardRefSchemas.first_conversation.safeParse(input.cardRef);
    const brief = ref.success ? await this.deps.briefs.find({ workspaceId: input.workspaceId, briefId: ref.data.briefId }) : null;
    if (!ref.success || !brief) return null;
    const facts = await this.deps.conversations.facts({ workspaceId: brief.workspaceId, agentId: brief.agentId, conversationId: ref.data.conversationId });
    if (!facts) return null;
    return {
      conversationId: facts.conversationId,
      startedAt: facts.startedAt.toISOString(),
      channel: facts.channel,
      routine: facts.routine,
      // Read from the delivery row on every presentation, so a queued notice shows as sent once dispatch records it.
      result: handOffResultOf({ delivery: facts.latestDelivery, routineHandedOff: facts.routineHandedOff }),
      answeredBy: brief.firstConversationId === facts.conversationId ? brief.firstConversationBy : null,
    };
  }

  /**
   * Records whose the first conversation was, which completes setup, once: the same answer again
   * is recorded again and another is `already_answered`. An answer about a conversation the brief
   * does not hold as its first is stale. The audit and the count follow the write; one that fails
   * is logged and never undoes the answer.
   */
  async answerFirstConversation(input: { workspaceId: string; operatorUserId: string; cardRef: unknown; answer: LaunchCardAnswer<"first_conversation"> }): Promise<"recorded" | "already_answered"> {
    const parsed = launchCardRefSchemas.first_conversation.safeParse(input.cardRef);
    const brief = await this.requireBrief(parsed, input.workspaceId);
    if (!parsed.success) throw notFound("Onboarding brief not found");
    const { conversationId } = parsed.data;
    const marked = await this.deps.briefs.markFirstConversation({ briefId: brief.id, conversationId, by: input.answer.by });
    if (marked === "stale") throw cardStale("This is not the conversation the brief holds as its first.");
    if (marked === "different") return "already_answered";
    if (marked === "same") return "recorded";
    await this.afterMarked(brief, { conversationId, operatorUserId: input.operatorUserId, by: input.answer.by });
    return "recorded";
  }

  private async afterMarked(brief: BriefRecord, marked: { conversationId: string; operatorUserId: string; by: "operator" | "visitor" }): Promise<void> {
    try {
      await this.deps.audit.record({ workspaceId: brief.workspaceId, briefId: brief.id, conversationId: marked.conversationId, operatorUserId: marked.operatorUserId, by: marked.by });
    } catch (error) {
      this.deps.logger?.warn(
        { workspaceId: brief.workspaceId, briefId: brief.id, errorClass: error instanceof Error ? error.name : typeof error },
        "onboarding_first_conversation_audit_failed",
      );
    }
    void this.deps.telemetry?.emit({
      eventType: "onboarding.first_conversation_marked",
      correlation: { workspaceId: brief.workspaceId },
      metadata: { briefId: brief.id, agentId: brief.agentId, conversationId: marked.conversationId, by: marked.by },
    }).catch(() => undefined);
  }

  private async requireBrief(ref: { success: boolean; data?: { briefId: string } }, workspaceId: string): Promise<BriefRecord> {
    const brief = ref.success && ref.data ? await this.deps.briefs.find({ workspaceId, briefId: ref.data.briefId }) : null;
    if (!brief) throw notFound("Onboarding brief not found");
    return brief;
  }
}

