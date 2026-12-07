import type { ChatStreamEvent } from "../contracts/streamEvents.js";
import type { ChatBootstrapResponse, ChatResponse } from "./chatResponses.js";
import type { ConversationChannelContext, ConversationRequestContext } from "@radioso/conversation-contract";
import type { PageReadCapability } from "../services/pageRead/pageReadDecision.js";
import type { ReplyBlocksCapability } from "../contracts/replyBlocks.js";
import type { RoutineInvocation } from "../contracts/routineInvocation.js";
import type { ConversationTurnSupersession, DeliveredReplyReader } from "../contracts/interruption.js";
import type { VisitorImageOwner } from "../../visitorImages/public.js";
import type { ChannelPersonKey } from "../../../shared/domain/channelPersonKey.js";
import type { AnswerUsageKind } from "../../../shared/domain/usageLimitPolicy.js";

/** An answer price a channel may declare in place of its own: a voice call whose minutes pay for its answers. */
export type ChatDeclaredAnswerUsage = Extract<AnswerUsageKind, "voice_call_turn">;

export type AssistantRouteType = "direct" | "retrieval";
export type AssistantRouteReason =
  | "assistant_identity"
  | "conversation_start"
  | "evidence_required"
  | "social_only";

export interface AssistantRoute {
  type: AssistantRouteType;
  reason: AssistantRouteReason;
}

export interface AssistantRouteDiagnostics {
  generator: string;
  routeType: AssistantRouteType;
  routeReason: AssistantRouteReason;
  retrievalInvoked: boolean;
}

export interface AssistantSourceContext {
  surface?: "authenticated_chat" | "public_chat" | "website_embed" | "mcp";
  sourceOrigin?: string | null;
  channelContext?: ConversationChannelContext | null;
}

export interface AssistantPageContext {
  pageUrl?: string | null;
  pageTitle?: string | null;
  pageLocale?: string | null;
  browserLocale?: string | null;
  content?: string | null;
  /** FR-013 (spec 1277): document.referrer of the host page; client-claimed, capped and http(s)-only. */
  referrer?: string | null;
}

/**
 * Told the moment a turn has stored the customer message it runs on, before the rest of the turn
 * runs, with the ids that message got. A rejection fails the turn.
 */
export type UserMessageStoredListener = (message: { conversationId: string; messageId: string }) => Promise<void>;

/**
 * `reply.markdown`: the Markdown the client draws in a reply's text. `tables: false` where it shows
 * a table's pipes as text, so a grounded answer gives the rows a table would hold as lines. Only a
 * connector declares it (no request schema accepts it); a client that declares nothing gets tables.
 */
export interface ReplyMarkdownCapability {
  tables: boolean;
}

export interface AssistantClientContextCapabilities {
  "page.read"?: PageReadCapability;
  "reply.blocks"?: ReplyBlocksCapability;
  "reply.markdown"?: ReplyMarkdownCapability;
}

export interface AssistantChatRequest {
  workspaceId: string;
  agentId?: string | null;
  accountId?: string;
  conversationId?: string;
  message?: string;
  bootstrapGreetingId?: string;
  startConversation?: boolean;
  stream: boolean;
  userExpectedLocale?: string | null;
  /** The IANA zone the visitor's client reports, for reading "today" in; an invalid one is ignored. */
  visitorTimeZone?: string | null;
  inputMetadata?: import("../../../shared/domain/chatInputMetadata.js").UserMessageInputMetadata;
  sourceContext?: AssistantSourceContext;
  metadataFilter?: Record<string, unknown>;
  sourceChannel?: string | null;
  channelContext?: ConversationChannelContext | null;
  chatSessionId?: string | null;
  /** @deprecated Use chatSessionId. Kept for older public-chat callers during the rename. */
  anonymousSessionId?: string | null;
  sourceOrigin?: string | null;
  pageContext?: AssistantPageContext | null;
  clientContextCapabilities?: AssistantClientContextCapabilities;
  verifiedCustomerId?: string | null;
  /**
   * The person a channel attests the turn is with (#1884), in the form its channel stores it: the
   * WhatsApp sender's number. Set only by a connector from a signed webhook, never from a body. It
   * keys the turn's person values when there is no verified customer, and is never stored on the
   * conversation.
   */
  channelPersonKey?: ChannelPersonKey | null;
  /** Told the moment the turn stores the customer message, after the door's own listeners; set by a connector. */
  onUserMessageStored?: UserMessageStoredListener;
  verifiedIdentity?: Record<string, unknown> | null;
  /** Edge-observed facts for this turn's first message (spec 1277); ignored for a resumed conversation. */
  requestContext?: ConversationRequestContext | null;
  /** FR-013 (spec 1277): client-claimed referrer of the host page, from pageContext.referrer; persisted once alongside entry_page_url. */
  entryReferrer?: string | null;
  /** The privacy notice version the client showed before this first message (#1545); ignored for a resumed conversation. */
  privacyNoticeVersion?: string | null;
  /** Unauthenticated visitor-grouping id from the verified public chat session payload (spec 1277 decision 6); never a credential. */
  visitorKey?: string | null;
  /**
   * Operator-only workbench test override: routine definition ids (drafts included)
   * to make eligible for this turn. Set only by the authenticated workbench chat so an
   * author can test-run an unpublished routine; never present on public-chat requests.
   */
  previewRoutineIds?: string[];
  /**
   * A calling agent's tool call, already resolved and validated against the
   * release's catalog (`resolveAgentTurnInput`). When present, `message` is
   * derived from it and the turn admits the named routine directly.
   */
  routineInvocation?: RoutineInvocation;
  /**
   * Photos the caller uploaded for this message, at most three, in the order they were attached.
   * Each is claimed for `imageOwner` and rendered into the turn after `message`, which may then be
   * absent. Requires `agentId` and `imageOwner`.
   */
  imageIds?: readonly string[];
  /** Who uploaded `imageIds`: set by the route from the caller's public session or credential, never from the body. */
  imageOwner?: VisitorImageOwner;
  /** How a newer turn on the conversation cuts this one off, used only by `streamAnswer`; `until_emission` when absent. */
  supersession?: ConversationTurnSupersession;
  /**
   * Used only by `streamAnswer`, with `latest_input_wins`: what reached the listener of a reply a
   * newer input cuts off mid-stream, which the turn keeps as its reply. Absent: it keeps none.
   */
  deliveredReply?: DeliveredReplyReader;
  /**
   * Used only by `streamAnswer`: the stream reports the language the turn answers in (`language`),
   * for a channel that acts on it before the answer. Absent: the stream carries no such event.
   */
  reportResponseLanguage?: boolean;
  /**
   * Set by an in-process channel, never from a request body: how the turn's answer is priced when
   * the channel's own metering pays for it (`voice_call_turn`). Absent: the channel's usual price.
   */
  answerUsage?: ChatDeclaredAnswerUsage;
  /**
   * Caller-owned abort signal (#885), used only by `streamAnswer`. The HTTP
   * presenter fires this once the client has disconnected and the turn has
   * not settled within its post-disconnect ceiling, so provider generation
   * stops instead of running to completion against a gone client.
   */
  signal?: AbortSignal;
  /**
   * Fires the moment the caller's client disconnects. The turn keeps running so its answer
   * is stored, but once this instance's model-call lane is full it stops starting model
   * calls instead of queueing them ahead of a visitor who is still waiting.
   */
  clientDisconnected?: AbortSignal;
}

export type AssistantChatResponse = ChatResponse | ChatBootstrapResponse;

export type AssistantChatStreamEvent = ChatStreamEvent;
