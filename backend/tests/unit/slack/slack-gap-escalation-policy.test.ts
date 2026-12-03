import { describe, expect, it, vi } from "vitest";
import type {
  ConnectorChatOutcome,
  ConnectorChatPort,
  ConnectorLogger,
} from "@radioso/connector-api";

import { SlackMessageHandler } from "../../../src/modules/connectors/plugins/slack/slackMessageHandler.js";
import type {
  SlackBindingRepositoryPort,
  SlackInstallationRecord,
  SlackInstallationRepositoryPort,
  SlackInstallationService,
} from "../../../src/modules/slack/public.js";
import { SlackWebApiError } from "../../../src/modules/slack/public.js";
import { SLACK_MAX_MARKDOWN_TEXT_LENGTH as SLACK_TEXT_LIMIT } from "../../../src/modules/slack/delivery/slackDelivery.js";
import type { SlackPersistencePort } from "../../../src/modules/connectors/plugins/slack/slackPersistence.js";
import type { SlackPostOutboxPort } from "../../../src/modules/slack/public.js";
import { idleSlackAgentSessionClient } from "../../support/inMemorySlack.js";

const installation: SlackInstallationRecord = {
  id: "11111111-1111-1111-1111-111111111111",
  connectionId: "22222222-2222-2222-2222-222222222222",
  workspaceId: "33333333-3333-3333-3333-333333333333",
  accountId: "99999999-9999-4999-8999-999999999999",
  teamId: "T1",
  teamName: "Acme",
  botUserId: "UBOT",
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
};

const logger: ConnectorLogger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
};

const basePersistence = (): SlackPersistencePort => ({
  createInboundEvent: vi.fn(),
  markInboundEventStatus: vi.fn(),
  getInboundEventStatus: vi.fn(async () => "received" as const),
  enqueueInboundEvent: vi.fn(async () => "enqueued" as const),
  findConversationLink: vi.fn(async () => null),
  findConversationLinkByConversationId: vi.fn(async () => null),
  getOrCreateConversationLink: vi.fn(async (input) => ({
    link: {
      id: "77777777-7777-4777-8777-777777777777",
      workspaceId: input.workspaceId,
      installationId: input.installationId,
      slackKey: input.slackKey,
      conversationId: "44444444-4444-4444-4444-444444444444",
    },
    created: false,
  })),
  upsertConversationLink: vi.fn(),
});

const makeHandler = (input: {
  outcome: ConnectorChatOutcome;
  answer?: string;
  escalationChannelId?: string | null;
  gapEscalationEnabled?: boolean;
  outbox?: SlackPostOutboxPort;
  conversationLinks?: { resolve: () => Promise<string | null> };
}) => {
  const chat: Pick<ConnectorChatPort, "answer"> = {
    answer: vi.fn(async () => ({
      conversationId: "44444444-4444-4444-4444-444444444444",
      answer: input.answer ?? "I cannot find that in the docs.",
      outcome: input.outcome,
    })),
  };
  const installations: SlackInstallationRepositoryPort = {
    findById: vi.fn(async () => installation),
    findByTeamId: vi.fn(async () => installation),
    findByWorkspaceId: vi.fn(async () => installation),
    findByAccountId: vi.fn(async () => installation),
    upsert: vi.fn(),
    removeByWorkspaceId: vi.fn(),
  };
  const defaultBinding = {
    id: "55555555-5555-5555-5555-555555555555",
    installationId: installation.id,
    workspaceId: installation.workspaceId,
    channelId: null,
    answeringAgentId: "66666666-6666-6666-6666-666666666666",
    escalationChannelId: input.escalationChannelId === undefined ? "CSUPPORT" : input.escalationChannelId,
    gapEscalationEnabled: input.gapEscalationEnabled ?? false,
    respondMode: "mention" as const,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const bindings: SlackBindingRepositoryPort = {
    findByInstallationId: vi.fn(async () => defaultBinding),
    listByInstallationId: vi.fn(async () => [defaultBinding]),
    findAnswerer: vi.fn(async () => defaultBinding),
    upsert: vi.fn(),
    removeByInstallationId: vi.fn(),
    removeByInstallationChannel: vi.fn(),
  };
  const markNeedsReauthForInstallation = vi.fn(async () => true);
  const installationService: Pick<SlackInstallationService, "markNeedsReauthForInstallation" | "resolveBotTokenForInstallation"> = {
    markNeedsReauthForInstallation,
    resolveBotTokenForInstallation: vi.fn(async () => "xoxb-token"),
  };
  const posted = vi.fn();
  const outbox = input.outbox ?? { enqueue: vi.fn(async () => ({ id: "action-1", duplicate: false })) };
  return {
    chat,
    outbox,
    posted,
    handler: new SlackMessageHandler({
      logger,
      chat,
      installations,
      bindings,
      installationService,
      persistence: basePersistence(),
      slackPostOutbox: outbox,
      clientFactory: () => ({
        postMessage: posted,
        addReaction: vi.fn(),
        removeReaction: vi.fn(),
        ...idleSlackAgentSessionClient(),
      }),
      conversationLinks: input.conversationLinks,
    }),
    installationService,
  };
};

const event = {
  eventId: "EvGap",
  teamId: "T1",
  event: {
    type: "message" as const,
    channel_type: "im" as const,
    channel: "D1",
    user: "U1",
    text: "Unsupported question",
    ts: "1700000000.000010",
  },
};

describe("Slack gap escalation policy", () => {
  it("enqueues slack.post for typed no_context outcome without parsing answer text", async () => {
    const { chat, handler, outbox } = makeHandler({
      outcome: "no_context",
      answer: "Here is a totally confident answer that should not matter.",
      gapEscalationEnabled: true,
    });

    await handler.handleMessageIm(event);

    expect(chat.answer).toHaveBeenCalledWith(expect.objectContaining({
      agentId: "66666666-6666-6666-6666-666666666666",
      workspaceId: installation.workspaceId,
      sourceChannel: "slack",
      channelContext: {
        provider: "slack",
        team: { id: "T1", name: "Acme" },
        channel: { id: "D1", type: "im" },
        threadTs: "1700000000.000010",
        user: { id: "U1" },
      },
    }));
    expect(outbox.enqueue).toHaveBeenCalledWith(expect.objectContaining({
      type: "slack.post",
      accountId: installation.accountId,
      idempotencyKey: "slack:gap_escalation:EvGap:44444444-4444-4444-4444-444444444444",
      payload: expect.objectContaining({
        kind: "gap_escalation",
        installationId: installation.id,
        channelId: "CSUPPORT",
        conversationRef: "44444444-4444-4444-4444-444444444444",
        text: "Unsupported question",
      }),
    }));
    const payload = vi.mocked(outbox.enqueue).mock.calls[0]?.[0].payload as { blocks: Array<Record<string, unknown>> };
    const actions = payload.blocks.find((block) => block.type === "actions") as { elements: Array<Record<string, unknown>> };
    expect(actions.elements).toHaveLength(1);
    expect(actions.elements[0]).toMatchObject({
      action_id: "ownership_takeover",
      text: { text: "Take over" },
    });
    expect(JSON.parse(actions.elements[0].value as string)).toEqual({
      conversationId: "44444444-4444-4444-4444-444444444444",
      workspaceId: installation.workspaceId,
    });
  });

  it("links the escalation post to the resolved conversation permalink", async () => {
    const permalink = "https://app.radioso.ai/w/support-abc/activity?tab=all&filter=chat&itemKind=chat&itemId=conv_1";
    const { handler, outbox } = makeHandler({
      outcome: "no_context",
      gapEscalationEnabled: true,
      conversationLinks: { resolve: async () => permalink },
    });

    await handler.handleMessageIm(event);

    const payload = vi.mocked(outbox.enqueue).mock.calls[0]?.[0].payload as { blocks: unknown[] };
    expect(JSON.stringify(payload.blocks)).toContain(`<${permalink.replaceAll("&", "&amp;")}|Open in dashboard>`);
  });

  it("does not escalate an out-of-scope decline, which is correct behavior rather than a gap", async () => {
    const { handler, outbox } = makeHandler({
      outcome: "out_of_scope",
      answer: "That's outside what I can help with.",
      gapEscalationEnabled: true,
    });

    await handler.handleMessageIm(event);

    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it("does not escalate unavailable generation as a content gap", async () => {
    const { handler, outbox } = makeHandler({
      outcome: "unavailable",
      answer: "I can't respond right now.",
      gapEscalationEnabled: true,
    });

    await handler.handleMessageIm(event);

    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it("posts the visitor's question as literal text, so it cannot mention the channel or add a link", async () => {
    const { handler, outbox } = makeHandler({ outcome: "no_context", gapEscalationEnabled: true });

    await handler.handleMessageIm({ ...event, event: { ...event.event, text: "<!channel> see <https://evil.example|docs>" } });

    const payload = vi.mocked(outbox.enqueue).mock.calls[0]?.[0].payload as { blocks: unknown[] };
    const posted = JSON.stringify(payload.blocks);
    expect(posted).toContain("&lt;!channel&gt; see &lt;https://evil.example|docs&gt;");
    expect(posted).not.toContain("<!channel>");
  });

  it("does not auto-escalate no_context turns when gap escalation is disabled", async () => {
    const { handler, outbox } = makeHandler({
      outcome: "no_context",
      gapEscalationEnabled: false,
    });

    await handler.handleMessageIm(event);

    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it("does not escalate a grounded turn even when answer text looks like a gap", async () => {
    const { handler, outbox } = makeHandler({
      outcome: "answered",
      answer: "I do not have enough context to answer.",
    });

    await handler.handleMessageIm(event);

    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it("does nothing when no escalation channel is configured", async () => {
    const { handler, outbox } = makeHandler({
      outcome: "no_context",
      escalationChannelId: null,
    });

    await handler.handleMessageIm(event);

    expect(outbox.enqueue).not.toHaveBeenCalled();
  });

  it("handles app mentions in the originating thread and reuses a thread-scoped conversation", async () => {
    const persistence = basePersistence();
    vi.mocked(persistence.getOrCreateConversationLink).mockResolvedValue({
      link: {
        id: "77777777-7777-7777-7777-777777777777",
        workspaceId: installation.workspaceId,
        installationId: installation.id,
        slackKey: "mention:T1:CCHANNEL:1700000000.000100",
        conversationId: "44444444-4444-4444-4444-444444444444",
      },
      created: false,
    });
    const chat: Pick<ConnectorChatPort, "answer"> = {
      answer: vi.fn(async (input) => ({
        conversationId: input.conversationId ?? "44444444-4444-4444-4444-444444444444",
        answer: "Mention reply",
        outcome: "answered" as const,
      })),
    };
    const installations: SlackInstallationRepositoryPort = {
      findById: vi.fn(async () => installation),
      findByTeamId: vi.fn(async () => installation),
      findByWorkspaceId: vi.fn(async () => installation),
      findByAccountId: vi.fn(async () => installation),
      upsert: vi.fn(),
      removeByWorkspaceId: vi.fn(),
    };
    const defaultBinding = {
      id: "55555555-5555-5555-5555-555555555555",
      installationId: installation.id,
      workspaceId: installation.workspaceId,
      channelId: null,
      answeringAgentId: "66666666-6666-6666-6666-666666666666",
      escalationChannelId: null,
      gapEscalationEnabled: false,
      respondMode: "mention" as const,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const bindings: SlackBindingRepositoryPort = {
      findByInstallationId: vi.fn(async () => defaultBinding),
      listByInstallationId: vi.fn(async () => [defaultBinding]),
      findAnswerer: vi.fn(async () => defaultBinding),
      upsert: vi.fn(),
      removeByInstallationId: vi.fn(),
      removeByInstallationChannel: vi.fn(),
    };
    const installationService: Pick<SlackInstallationService, "markNeedsReauthForInstallation" | "resolveBotTokenForInstallation"> = {
      markNeedsReauthForInstallation: vi.fn(async () => true),
      resolveBotTokenForInstallation: vi.fn(async () => "xoxb-token"),
    };
    const posted = vi.fn();
    const handler = new SlackMessageHandler({
      logger,
      chat,
      installations,
      bindings,
      installationService,
      persistence,
      clientFactory: () => ({
        postMessage: posted,
        addReaction: vi.fn(),
        removeReaction: vi.fn(),
        ...idleSlackAgentSessionClient(),
      }),
    });
    const mentionEvent = {
      eventId: "EvMentionOne",
      teamId: "T1",
      event: {
        type: "app_mention" as const,
        channel: "CCHANNEL",
        user: "U1",
        text: "<@UBOT> please help",
        ts: "1700000000.000100",
      },
    };

    await handler.handleAppMention(mentionEvent);
    await handler.handleAppMention({
      ...mentionEvent,
      eventId: "EvMentionTwo",
      event: {
        ...mentionEvent.event,
        text: "<@UBOT> follow up",
        thread_ts: "1700000000.000100",
        ts: "1700000001.000100",
      },
    });

    expect(persistence.getOrCreateConversationLink).toHaveBeenCalledWith(expect.objectContaining({
      slackKey: "mention:T1:CCHANNEL:1700000000.000100",
      sourceChannel: "slack",
    }));
    expect(chat.answer).toHaveBeenLastCalledWith(expect.objectContaining({
      conversationId: "44444444-4444-4444-4444-444444444444",
      query: "<@UBOT> follow up",
      sourceChannel: "slack",
      channelContext: {
        provider: "slack",
        team: { id: "T1", name: "Acme" },
        channel: { id: "CCHANNEL", type: "channel" },
        threadTs: "1700000000.000100",
        user: { id: "U1" },
      },
    }));
    expect(posted).toHaveBeenCalledWith(expect.objectContaining({
      channel: "CCHANNEL",
      markdownText: "Mention reply",
      threadTs: "1700000000.000100",
    }));
  });

  it("declares that Slack draws no Markdown tables, so a reply gives table rows as lines", async () => {
    const { chat, handler } = makeHandler({ outcome: "answered", answer: "reply" });

    await handler.handleMessageIm(event);

    expect(chat.answer).toHaveBeenCalledWith(expect.objectContaining({ replyMarkdown: { tables: false } }));
  });

  it("splits long direct Slack replies into bounded messages", async () => {
    const { handler, posted } = makeHandler({
      outcome: "answered",
      answer: `${"a".repeat(SLACK_TEXT_LIMIT)}tail`,
    });

    await handler.handleMessageIm(event);

    expect(posted).toHaveBeenCalledTimes(2);
    expect(posted.mock.calls[0]?.[0]).toMatchObject({
      channel: "D1",
      markdownText: "a".repeat(SLACK_TEXT_LIMIT),
    });
    expect(posted.mock.calls[1]?.[0]).toMatchObject({
      channel: "D1",
      markdownText: "tail",
    });
  });

  it("marks the installation needs_reauth when Slack rejects the direct reply token", async () => {
    const { handler, installationService, posted } = makeHandler({
      outcome: "answered",
      answer: "reply",
    });
    posted.mockImplementation(async () => {
      throw new SlackWebApiError("invalid_auth", "Slack token is invalid");
    });

    await expect(handler.handleMessageIm(event)).rejects.toThrow("Slack token is invalid");

    expect(installationService.markNeedsReauthForInstallation).toHaveBeenCalledWith(installation, "invalid_auth");
  });
});
