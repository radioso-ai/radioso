import { badRequest } from "../../../shared/domain/errors.js";
import type { ChatBootstrapService } from "./chatBootstrapService.js";
import type { ChatService } from "./chatService.js";
import type {
  AssistantChatRequest,
  AssistantChatResponse,
  AssistantChatStreamEvent,
  UserMessageStoredListener,
} from "../types/assistantApi.js";
import { AssistantRouteService } from "./assistantRouteService.js";
import { renderRoutineInvocation } from "../../routines/public.js";
import type { VisitorImageTurnInput } from "../../visitorImages/public.js";
import { claimVisitorImageTurn } from "./visitorImageTurn.js";
import type { ItemSelectionTurn, ItemSelectionTurns } from "./replyBlocks/itemSelectionTurn.js";
import {
  runAsyncIterableWithModelCallGovernance,
  runWithModelCallGovernance,
  type ModelCallGovernanceScope,
  type ModelCallGovernor,
} from "../../../shared/infra/llm/modelCallGovernance.js";

/**
 * The text a turn runs on: the message, or a tool call rendered as the text a
 * person would have typed so the LLM-visible history matches chat.
 */
/** The door's own listener (a pick's or the photos'), then the caller's: photos are bound before a connector hears of the message. */
const inOrder = (...listeners: ReadonlyArray<UserMessageStoredListener | undefined>): UserMessageStoredListener | undefined => {
  const present = listeners.filter((listener): listener is UserMessageStoredListener => listener !== undefined);
  if (present.length <= 1) return present[0];
  return async (message) => {
    for (const listener of present) await listener(message);
  };
};

const queryFor = (input: Pick<AssistantChatRequest, "message" | "routineInvocation">): string | undefined =>
  input.routineInvocation ? renderRoutineInvocation(input.routineInvocation) : input.message?.trim();

export class AssistantChatService {
  private readonly assistantRouteService = new AssistantRouteService();
  private readonly visitorImages: VisitorImageTurnInput | null;
  private readonly itemSelections: Pick<ItemSelectionTurns, "claim"> | null;
  private readonly modelCallGovernor: ModelCallGovernor | null;

  constructor(
    private readonly chatService: ChatService,
    private readonly chatBootstrapService: ChatBootstrapService,
    /**
     * Where a send's photos are claimed, bound and let go, and where a picked card is read from its
     * stored block; absent, a request with photos or a pick is refused. `modelCallGovernor` bounds
     * the model calls every turn through this service makes on this instance; absent, they run
     * ungoverned.
     */
    options: {
      visitorImages?: VisitorImageTurnInput | null;
      itemSelections?: Pick<ItemSelectionTurns, "claim"> | null;
      modelCallGovernor?: ModelCallGovernor | null;
    } = {},
  ) {
    this.visitorImages = options.visitorImages ?? null;
    this.itemSelections = options.itemSelections ?? null;
    this.modelCallGovernor = options.modelCallGovernor ?? null;
  }

  /** The turn lane, abandoned once the caller's client disconnects; `null` when ungoverned. */
  private governanceScope(input: AssistantChatRequest): ModelCallGovernanceScope | null {
    return this.modelCallGovernor
      ? { governor: this.modelCallGovernor, lane: "turn", ...(input.clientDisconnected ? { abandoned: input.clientDisconnected } : {}) }
      : null;
  }

  private governed<T>(input: AssistantChatRequest, run: () => T): T {
    const scope = this.governanceScope(input);
    return scope ? runWithModelCallGovernance(scope, run) : run();
  }

  /** A pick's turn, or null for a message sent any other way. Claimed before photos, so a refused pick claims none. */
  private async claimItemSelection(input: AssistantChatRequest): Promise<ItemSelectionTurn | null> {
    if (input.inputMetadata?.method !== "item_select") {
      return null;
    }
    if (!this.itemSelections) {
      throw badRequest("Selections are not accepted on this request");
    }
    return this.itemSelections.claim(input);
  }

  async answer(input: AssistantChatRequest): Promise<AssistantChatResponse | null> {
    const chatSessionId = input.chatSessionId ?? input.anonymousSessionId;
    if (input.startConversation) {
      const response = await this.governed(input, () => this.chatBootstrapService.startConversation({
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        accountId: input.accountId,
        sourceChannel: input.sourceChannel ?? input.sourceContext?.surface ?? null,
        channelContext: input.channelContext ?? input.sourceContext?.channelContext ?? null,
        chatSessionId,
        sourceOrigin: input.sourceOrigin ?? input.sourceContext?.sourceOrigin ?? null,
        userExpectedLocale: input.userExpectedLocale,
        pageContext: input.pageContext,
      }));
      return response
        ? {
            ...response,
            route: this.assistantRouteService.conversationStartRoute(),
          }
        : null;
    }

    const selected = await this.claimItemSelection(input);
    const images = await claimVisitorImageTurn(this.visitorImages, input);
    const query = selected?.query ?? images?.query ?? queryFor(input);
    if (!query) {
      throw badRequest("message is required unless startConversation is true");
    }

    try {
      return await this.governed(input, () => this.chatService.answer({
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        accountId: input.accountId,
        conversationId: input.conversationId,
        bootstrapGreetingId: input.bootstrapGreetingId,
        query,
        stream: input.stream,
        userExpectedLocale: input.userExpectedLocale,
        visitorTimeZone: input.visitorTimeZone,
        inputMetadata: selected?.inputMetadata ?? images?.inputMetadata ?? input.inputMetadata,
        itemSelection: selected?.item,
        onUserMessageStored: inOrder(selected?.onUserMessageStored ?? images?.onUserMessageStored, input.onUserMessageStored),
        metadataFilter: input.metadataFilter,
        pageContext: input.pageContext,
        clientContextCapabilities: input.clientContextCapabilities,
        verifiedCustomerId: input.verifiedCustomerId,
        channelPersonKey: input.channelPersonKey,
        verifiedIdentity: input.verifiedIdentity,
        requestContext: input.requestContext,
        entryReferrer: input.entryReferrer,
        privacyNoticeVersion: input.privacyNoticeVersion,
        visitorKey: input.visitorKey,
        previewRoutineIds: input.previewRoutineIds,
        routineInvocation: input.routineInvocation,
        sourceChannel: input.sourceChannel ?? input.sourceContext?.surface ?? null,
        channelContext: input.channelContext ?? input.sourceContext?.channelContext ?? null,
        chatSessionId,
        sourceOrigin: input.sourceOrigin ?? input.sourceContext?.sourceOrigin ?? null,
      }));
    } finally {
      await images?.finish();
    }
  }

  async *streamAnswer(input: AssistantChatRequest): AsyncIterable<AssistantChatStreamEvent> {
    const chatSessionId = input.chatSessionId ?? input.anonymousSessionId;
    const selected = await this.claimItemSelection(input);
    const images = await claimVisitorImageTurn(this.visitorImages, input);
    const query = selected?.query ?? images?.query ?? queryFor(input);
    if (!query) {
      throw badRequest("message is required for streaming assistant chat");
    }

    const scope = this.governanceScope(input);
    try {
      const events = () => this.chatService.streamAnswer({
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        accountId: input.accountId,
        conversationId: input.conversationId,
        bootstrapGreetingId: input.bootstrapGreetingId,
        query,
        stream: input.stream,
        userExpectedLocale: input.userExpectedLocale,
        visitorTimeZone: input.visitorTimeZone,
        inputMetadata: selected?.inputMetadata ?? images?.inputMetadata ?? input.inputMetadata,
        itemSelection: selected?.item,
        onUserMessageStored: inOrder(selected?.onUserMessageStored ?? images?.onUserMessageStored, input.onUserMessageStored),
        metadataFilter: input.metadataFilter,
        pageContext: input.pageContext,
        clientContextCapabilities: input.clientContextCapabilities,
        verifiedCustomerId: input.verifiedCustomerId,
        channelPersonKey: input.channelPersonKey,
        verifiedIdentity: input.verifiedIdentity,
        requestContext: input.requestContext,
        entryReferrer: input.entryReferrer,
        privacyNoticeVersion: input.privacyNoticeVersion,
        visitorKey: input.visitorKey,
        previewRoutineIds: input.previewRoutineIds,
        routineInvocation: input.routineInvocation,
        sourceChannel: input.sourceChannel ?? input.sourceContext?.surface ?? null,
        channelContext: input.channelContext ?? input.sourceContext?.channelContext ?? null,
        chatSessionId,
        sourceOrigin: input.sourceOrigin ?? input.sourceContext?.sourceOrigin ?? null,
        supersession: input.supersession,
        deliveredReply: input.deliveredReply,
        ...(input.reportResponseLanguage ? { reportResponseLanguage: true } : {}),
        ...(input.answerUsage ? { answerUsage: input.answerUsage } : {}),
        signal: input.signal,
      });
      yield* scope ? runAsyncIterableWithModelCallGovernance(scope, events) : events();
    } finally {
      await images?.finish();
    }
  }
}
