import type { AgentRecord } from "../../agents/public.js";
import type { RetrievalPipelineRequest } from "../../retrieval/public.js";
import type { MessageRecord } from "../../../shared/domain/messageRecord.js";
import type { ModelCallUsageAttribution } from "../../../shared/domain/modelCallUsageContext.js";
import type { ResponseIdentity } from "../../../shared/domain/responseIdentity.js";
import { repliesAreSpoken } from "../contracts/operatorReplySpeech.js";
import type { SearchingLookup } from "../contracts/routineStepLookup.js";
import type { ConversationRecord } from "../../../db/repositories/conversationRepository.js";
import type { AssistantClientContextCapabilities } from "../types/assistantApi.js";

/** A request's own limits on what a search of its turn reads and how the answer is laid out. */
export type RetrievalBounds = Pick<
  RetrievalPipelineRequest,
  "metadataFilter" | "documentScope" | "agenticToolFactories" | "retrievalSettingsOverride"
> & { clientContextCapabilities?: AssistantClientContextCapabilities };

type TurnRetrievalInput = RetrievalBounds &
  Pick<RetrievalPipelineRequest, "workspaceId" | "query" | "precomputedRewriteProposal"> & {
    usageAttribution?: ModelCallUsageAttribution;
  };

export const retrievalBoundsOf = (input: RetrievalBounds): RetrievalBounds => ({
  clientContextCapabilities: input.clientContextCapabilities,
  metadataFilter: input.metadataFilter,
  documentScope: input.documentScope,
  agenticToolFactories: input.agenticToolFactories,
  retrievalSettingsOverride: input.retrievalSettingsOverride,
});

const resolveResponseIdentity = (agent: AgentRecord): ResponseIdentity | null => {
  const name = agent.name.trim();
  return name ? { name } : null;
};

/** What the chat's retrieval path is asked for one turn: the agent's scope and settings, and the request's limits. */
export const turnRetrievalRequest = (
  input: TurnRetrievalInput,
  agent: AgentRecord,
  history: MessageRecord[],
  conversation?: ConversationRecord,
  userMessage?: MessageRecord,
  turn: Pick<RetrievalPipelineRequest, "responseLanguage" | "referenceTimeZone"> = {},
): RetrievalPipelineRequest => ({
  workspaceId: input.workspaceId,
  query: input.query,
  history,
  responseIdentity: resolveResponseIdentity(agent),
  responseBehavior: {
    customInstruction: agent.customInstruction,
    citationDisplayEnabled: agent.citationDisplayEnabled,
  },
  responseLanguage: turn.responseLanguage,
  referenceTimeZone: turn.referenceTimeZone,
  spokenReply: conversation ? repliesAreSpoken(conversation) : false,
  markdownTables: input.clientContextCapabilities?.["reply.markdown"]?.tables ?? true,
  responseBehaviorEnabled: true,
  agentSkillSettings: agent.skillSettings,
  agenticToolFactories: input.agenticToolFactories,
  metadataFilter: input.metadataFilter,
  documentScope: input.documentScope,
  precomputedRewriteProposal: input.precomputedRewriteProposal,
  sourceScope: agent.sourceScope,
  retrievalSettingsOverride: input.retrievalSettingsOverride,
  usageContext: {
    workspaceId: input.workspaceId,
    conversationId: conversation?.id ?? null,
    messageId: userMessage?.id ?? null,
    surface: "assistant",
    attemptKey: userMessage?.id ?? conversation?.id ?? "chat_turn",
    ...input.usageAttribution,
  },
});

/** The turn a routine step's lookup searches for. */
interface LookingUpSession extends Pick<TurnRetrievalInput, "usageAttribution">, Pick<RetrievalPipelineRequest, "referenceTimeZone"> {
  agent: AgentRecord;
  conversation: ConversationRecord;
  history: MessageRecord[];
  userMessage: MessageRecord;
  retrievalBounds?: RetrievalBounds;
}

/**
 * The search for a fact a routine step's reply asked for. The query already stands alone, so it
 * is not rewritten against the conversation: a rewrite costs a model call, and could put
 * something the visitor said earlier back into the query. The answer still reads the visitor's
 * message, which can say more than the query asks.
 */
export const routineStepLookupRequest = (
  session: LookingUpSession,
  { query, askedBy }: SearchingLookup,
  responseLanguage: string | undefined,
): RetrievalPipelineRequest => {
  const { agent, conversation, history, userMessage, usageAttribution, referenceTimeZone } = session;
  const input = { ...session.retrievalBounds, workspaceId: conversation.workspaceId, query, usageAttribution };
  const request = turnRetrievalRequest(input, agent, history, conversation, userMessage, { responseLanguage, referenceTimeZone });
  return {
    ...request,
    latestMessage: userMessage.content,
    retrievalSettingsOverride: { ...request.retrievalSettingsOverride, queryRewriteEnabled: false },
    // A reply can search once for each who asks, and each search is metered.
    usageContext: request.usageContext && { ...request.usageContext, attemptKey: `${userMessage.id}:routine_step_lookup:${askedBy}` },
  };
};
