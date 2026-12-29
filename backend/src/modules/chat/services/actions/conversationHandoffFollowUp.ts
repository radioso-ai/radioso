import type { HandoffFollowUp } from "../../../../shared/services/handoffWaitingMessageGenerator.js";
import { noticeReplyToFromPayload } from "../../../operatorNotifications/public.js";
import type { HandoffFollowUpReader } from "../handoffWaitingLine.js";
import { HANDOFF_NOTIFY_ACTION_TYPE } from "../routines/contactRoutine.js";
import type { ContactRouteRequest, RoutedContactDeliveryTarget } from "./contactSendActionHandler.js";

/** The notice a hand-off queued, as queued: what it asked for, never how its delivery went. */
interface HandoffNoticeRequests {
  findLatestForConversation(input: {
    workspaceId: string;
    conversationId: string;
    type: string;
  }): Promise<{ payload: Record<string, unknown>; skillName: string | null } | null>;
}

/** The resolver delivery uses, so the visitor is told about the route the notice takes. */
interface HandoffRouteResolver {
  resolve(request: ContactRouteRequest): Promise<Pick<RoutedContactDeliveryTarget, "emails" | "webhook">>;
}

/**
 * What a handed-off conversation's visitor can expect, from the route its agent hands off through.
 * An email or webhook route means the team answers later; with neither, the Inbox is where the
 * hand-off shows and a teammate joins from there. Whether a notice was sent, confirmed or capped
 * plays no part: the line describes the set-up, and delivery problems are the operator's to see.
 */
export class ConversationHandoffFollowUpReader implements HandoffFollowUpReader {
  constructor(
    private readonly requests: HandoffNoticeRequests,
    private readonly routes: HandoffRouteResolver,
  ) {}

  async read(input: { workspaceId: string; conversationId: string }): Promise<HandoffFollowUp> {
    const request = await this.requests.findLatestForConversation({ ...input, type: HANDOFF_NOTIFY_ACTION_TYPE });
    const route = await this.routes.resolve({ ...input, skillName: request?.skillName ?? null });
    if (route.emails.length === 0 && !route.webhook) {
      return "joining";
    }
    return request && noticeReplyToFromPayload(request.payload) ? "team_reply_by_email" : "team_reply";
  }
}
