import { describe, expect, it, vi } from "vitest";

import type { ChatStreamEvent } from "../../src/modules/chat/contracts/index.js";
import { defaultAgentVoiceSettings, type AgentVoiceSettings } from "../../src/modules/agents/public.js";
import { VoiceCallNotStartedRefusal } from "../../src/modules/voiceChannel/callMeterDomain.js";
import type { VoiceCallCharge, VoiceTurnEvent, VoiceTurnInput } from "../../src/modules/voiceChannel/domain.js";
import { VoiceTurnService, type VoiceChatTurnRequest } from "../../src/modules/voiceChannel/services/voiceTurnService.js";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const agentId = "22222222-2222-4222-8222-222222222222";
const conversationId = "55555555-5555-4555-8555-555555555555";
const fallbackLine = "Sorry, could you ask me again?";

const input = (overrides: Partial<VoiceTurnInput> = {}): VoiceTurnInput => ({
  session: { workspaceId, agentId, vendor: "elevenlabs", sessionKey: "conv_abc" },
  transport: "web",
  utterance: "When do you open?",
  streamsSpeech: true,
  ...overrides,
});

const done = (): ChatStreamEvent => ({
  type: "done",
  conversationId,
  assistantMessageId: "66666666-6666-4666-8666-666666666666",
  answer: "We open at nine.",
  activitySummary: { stages: [] },
  activityTrace: { events: [] },
  route: { type: "direct", reason: "social_only" },
} as unknown as ChatStreamEvent);

const answered: ChatStreamEvent[] = [{ type: "conversation", conversationId }, { type: "chunk", text: "We open at nine." }, done()];

/** What an EE usage policy throws when the account may not spend a turn: recognised by its code alone. */
const usageRefusal = (resource: string) => Object.assign(new Error("Usage limit exceeded"), {
  code: "usage_limit_exceeded",
  statusCode: 429,
  details: { resource },
});

const voiceOn: AgentVoiceSettings = { ...defaultAgentVoiceSettings(), enabled: true, fallbackLine: { en: fallbackLine } };

const chatOf = (events: ChatStreamEvent[] | (() => never), order: string[] = []) => {
  const requests: VoiceChatTurnRequest[] = [];
  return {
    requests,
    streamTurn: (request: VoiceChatTurnRequest) => {
      order.push("chat");
      requests.push(request);
      return (async function* () {
        if (typeof events === "function") events();
        else yield* events;
      })();
    },
  };
};

const meterOf = (charge: VoiceCallCharge | null | Error, order: string[] = []) => ({
  chargeTurn: vi.fn(async () => {
    order.push("meter");
    if (charge instanceof Error) throw charge;
    return charge;
  }),
});

const metricsSink = () => ({ observeHistogram: vi.fn(), incrementCounter: vi.fn() });
const fakeLogger = () => ({ info: vi.fn(), warn: vi.fn() });
type FakeLogger = ReturnType<typeof fakeLogger>;

const service = (deps: {
  chat: ReturnType<typeof chatOf>;
  meter?: ReturnType<typeof meterOf>;
  voice?: AgentVoiceSettings;
  existing?: string | null;
  humanOwned?: boolean;
  logger?: FakeLogger;
  metrics?: ReturnType<typeof metricsSink>;
  /** Holds the agent's voice profile read until it settles. */
  profileRead?: Promise<void>;
}) => new VoiceTurnService({
  sessions: {
    findConversationId: vi.fn().mockResolvedValue(deps.existing === undefined ? conversationId : deps.existing),
    bind: vi.fn().mockImplementation(async (_ref, id: string) => id),
  },
  chat: deps.chat,
  agents: {
    findVoiceProfile: vi.fn(async () => {
      await deps.profileRead;
      return { voice: deps.voice ?? voiceOn, defaultLocale: null };
    }),
  },
  routines: { isRoutineActive: vi.fn().mockResolvedValue(false) },
  ownership: { isHumanOwned: vi.fn().mockResolvedValue(deps.humanOwned ?? false) },
  operatorReplies: {
    claims: {
      claimPendingOperatorReplies: vi.fn(async () => []),
      markOperatorRepliesSpoken: vi.fn(async () => []),
      skipOperatorReplies: vi.fn(async () => []),
      releaseOperatorReplies: vi.fn(async () => []),
    },
    newClaimTurnId: () => "turn-0",
  },
  logger: deps.logger ?? fakeLogger(),
  ...(deps.metrics ? { metrics: deps.metrics } : {}),
  ...(deps.meter ? { meter: deps.meter } : {}),
});

const collect = async (events: AsyncIterable<VoiceTurnEvent>): Promise<VoiceTurnEvent[]> => {
  const collected: VoiceTurnEvent[] = [];
  for await (const event of events) collected.push(event);
  return collected;
};

const run = (turns: VoiceTurnService, turn: VoiceTurnInput = input()) => collect(turns.runTurn(turn, new AbortController().signal));

/** The turn's one `voice.turn` line, once its report has been written. */
const turnLine = async (logger: FakeLogger) => {
  await vi.waitFor(() => expect([...logger.info.mock.calls, ...logger.warn.mock.calls].some(([fields]) => (fields as { event?: string }).event === "voice.turn")).toBe(true));
  return [...logger.info.mock.calls, ...logger.warn.mock.calls]
    .map(([fields, message]) => ({ fields: fields as Record<string, unknown>, message: message as string }))
    .find(({ fields }) => fields.event === "voice.turn")!;
};

describe("VoiceTurnService call metering", () => {
  it("charges the call's time before its chat turn runs", async () => {
    const order: string[] = [];
    const meter = meterOf({ seconds: 14, vendorCredential: "workspace" }, order);
    const chat = chatOf(answered, order);
    const logger = fakeLogger();

    await run(service({ chat, meter, logger }));

    expect(order).toEqual(["meter", "chat"]);
    expect(meter.chargeTurn).toHaveBeenCalledWith({ session: input().session });
    // A call on the workspace's own vendor key leaves the answer's price to chat.
    expect(chat.requests[0]).not.toHaveProperty("answerUsage");
    const { fields } = await turnLine(logger);
    expect(fields).toMatchObject({ workspaceId, meteredSeconds: 14, vendorCredential: "workspace", usageRefused: false, result: "completed" });
  });

  it("charges a session's first turn before chat starts its conversation", async () => {
    const meter = meterOf({ seconds: 6, vendorCredential: "workspace" });

    await run(service({ chat: chatOf(answered), meter, existing: null }));

    expect(meter.chargeTurn).toHaveBeenCalledWith({ session: input().session });
  });

  it("charges the call's time beside the turn's other reads, not after them", async () => {
    let charged!: () => void;
    const chargeStarted = new Promise<void>((resolve) => { charged = resolve; });
    const meter = { chargeTurn: vi.fn(async () => { charged(); return { seconds: 3, vendorCredential: "workspace" as const }; }) };
    const chat = chatOf(answered);

    // The agent's voice profile read finishes only once the charge has started: run one after the
    // other, the turn would never get past it.
    await run(service({ chat, meter, profileRead: chargeStarted }));

    expect(chat.requests).toHaveLength(1);
  });

  it("tells chat a platform call's answer is priced by the call's minutes", async () => {
    const chat = chatOf(answered);

    await run(service({ chat, meter: meterOf({ seconds: 9, vendorCredential: "platform", answerUsage: "voice_call_turn" }) }));

    expect(chat.requests[0]).toMatchObject({ answerUsage: "voice_call_turn" });
  });

  it("runs the turn unmetered when the meter cannot be read", async () => {
    const chat = chatOf(answered);
    const logger = fakeLogger();

    const events = await run(service({ chat, meter: meterOf(null), logger }));

    expect(events.at(-1)).toEqual({ type: "outcome", outcome: { kind: "continue" } });
    expect(chat.requests).toHaveLength(1);
    expect((await turnLine(logger)).fields).not.toHaveProperty("meteredSeconds");
  });

  describe("when the account may not spend the turn", () => {
    it("speaks the agent's fallback line for a refused call minute, runs no chat turn, and keeps the call going", async () => {
      const chat = chatOf(answered);
      const logger = fakeLogger();
      const metrics = metricsSink();

      const events = await run(service({ chat, meter: meterOf(usageRefusal("monthly_voice_minutes")), logger, metrics }));

      expect(events).toEqual([
        { type: "conversation", conversationId },
        { type: "speech", text: fallbackLine, last: true },
        { type: "outcome", outcome: { kind: "continue" } },
      ]);
      expect(chat.requests).toHaveLength(0);
      const { fields, message } = await turnLine(logger);
      expect(fields).toMatchObject({ result: "refused", usageRefused: true, fallbackSpoken: true });
      expect(message).toContain("usage");
      expect(metrics.incrementCounter).toHaveBeenCalledWith("voice_turn_usage_refused_total", expect.objectContaining({
        labels: { resource: "monthly_voice_minutes" },
      }));
    });

    it("speaks the fallback line for a turn on Radioso's account whose session Radioso did not start, and runs no chat turn", async () => {
      const chat = chatOf(answered);

      const events = await run(service({ chat, meter: meterOf(new VoiceCallNotStartedRefusal()) }));

      expect(events).toContainEqual({ type: "speech", text: fallbackLine, last: true });
      expect(chat.requests).toHaveLength(0);
    });

    it("speaks the fallback line when chat's own reservation refuses the answer", async () => {
      const refusal = usageRefusal("monthly_conversations");
      const logger = fakeLogger();

      const events = await run(service({
        chat: chatOf(() => { throw refusal; }),
        meter: meterOf({ seconds: 20, vendorCredential: "workspace" }),
        logger,
      }));

      expect(events.slice(-2)).toEqual([
        { type: "speech", text: fallbackLine, last: true },
        { type: "outcome", outcome: { kind: "continue" } },
      ]);
      expect((await turnLine(logger)).fields).toMatchObject({ result: "refused", usageRefused: true, meteredSeconds: 20 });
    });

    it("fails as before when the agent has no fallback line for the call's language", async () => {
      const refusal = usageRefusal("monthly_conversations");
      const logger = fakeLogger();

      const turn = run(service({ chat: chatOf(() => { throw refusal; }), voice: { ...voiceOn, fallbackLine: {} }, logger }));

      await expect(turn).rejects.toBe(refusal);
      expect((await turnLine(logger)).fields).toMatchObject({ result: "failed", usageRefused: true, fallbackSpoken: false });
    });

    it("speaks nothing over a person who owns the conversation", async () => {
      const refusal = usageRefusal("monthly_conversations");

      await expect(run(service({ chat: chatOf(() => { throw refusal; }), humanOwned: true }))).rejects.toBe(refusal);
    });

    it("fails as before for an agent with voice turned off", async () => {
      const refusal = usageRefusal("monthly_voice_minutes");
      const logger = fakeLogger();

      await expect(run(service({ chat: chatOf(answered), meter: meterOf(refusal), voice: defaultAgentVoiceSettings(), logger })))
        .rejects.toBe(refusal);
      expect((await turnLine(logger)).fields).toMatchObject({ result: "failed", usageRefused: true });
    });
  });
});
