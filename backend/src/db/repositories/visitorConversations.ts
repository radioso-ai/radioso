import { VISITOR_SOURCE_CHANNELS } from "../../modules/onboarding/contracts/firstConversation.js";
import { HUMAN_AUTHORED_MESSAGE_SOURCES } from "../../shared/domain/messageAuthorship.js";
import type { Db } from "../../shared/infra/kysely/types.js";

/**
 * The conversations the first-conversation rule counts (spec 3.3): production conversations of one
 * agent on the hosted link or the website embed that the agent itself answered. The channel filter
 * leaves out Test Chat, Ray's probe turns and every API channel; the message filter leaves out a
 * teammate's takeover reply, which is stored as an assistant message too. The setup outcome and the
 * brief's detection read this one definition, so they never disagree about what counts.
 */
export const visitorConversationsOf = (db: Db, workspaceId: string, agentId: string) =>
  db
    .selectFrom("conversations as c")
    .where("c.workspace_id", "=", workspaceId)
    .where("c.agent_id", "=", agentId)
    .where("c.purpose", "=", "production")
    .where("c.source_channel", "in", [...VISITOR_SOURCE_CHANNELS])
    .where((eb) => eb.exists(eb
      .selectFrom("messages as m")
      .select("m.id")
      .where("m.workspace_id", "=", workspaceId)
      .whereRef("m.conversation_id", "=", "c.id")
      .where("m.role", "=", "assistant")
      .where((inner) => inner.or([
        inner("m.source", "is", null),
        inner("m.source", "not in", [...HUMAN_AUTHORED_MESSAGE_SOURCES]),
      ]))));
