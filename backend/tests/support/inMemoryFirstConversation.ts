import type { FirstConversationFacts, FirstConversationSource } from "../../src/modules/onboarding/contracts/firstConversation.js";

/** The first conversation as a test sets it: the conversation a finder returns, and the facts of each one. */
export class FakeFirstConversations implements FirstConversationSource {
  readonly byId = new Map<string, FirstConversationFacts>();
  found: { conversationId: string } | null = null;
  readonly lookups: Array<{ workspaceId: string; agentId: string; since: Date }> = [];

  async findFirst(input: { workspaceId: string; agentId: string; since: Date }) {
    this.lookups.push(input);
    return this.found;
  }

  async facts(input: { workspaceId: string; agentId: string; conversationId: string }) {
    return this.byId.get(input.conversationId) ?? null;
  }
}
