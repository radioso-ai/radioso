import { describe, expect, it } from "vitest";

import type { ChatGateway, ChatGatewayInput } from "../../../src/modules/chat/contracts/chatGateway.js";
import { LinkGuardedChatGateway } from "../../../src/modules/chat/services/linkGuardedChatGateway.js";

const input = {
  query: "q",
  history: [],
  prompt: "Book at https://retreats.example/book",
  usageContext: {},
  visitorTextField: "message",
} as unknown as ChatGatewayInput;

const guardedOver = (completion: string, size: number): LinkGuardedChatGateway => {
  const inner: ChatGateway = {
    answer: async () => completion,
    async *streamAnswer() {
      yield* completion.match(new RegExp(`[\\s\\S]{1,${size}}`, "gu")) ?? [];
    },
  };
  return new LinkGuardedChatGateway(inner, "visitor_reply");
};

const streamed = async (gateway: LinkGuardedChatGateway): Promise<string> => {
  let text = "";
  for await (const delta of gateway.streamAnswer(input)) {
    text += delta;
  }
  return text;
};

const envelope = (message: string): string => JSON.stringify({ lookupFor: "none", lookupQuery: "", message });

const written = envelope(
  'Say "yes" 🎉\nand book at [our page](https://retreats.example/book), not [this one](https://invented.example/x).',
);
const allowed = envelope('Say "yes" 🎉\nand book at [our page](https://retreats.example/book), not this one.');

describe("LinkGuardedChatGateway on a structured completion's visitor property", () => {
  for (const size of [1, 3, 17, 1000]) {
    it(`guards the property alone, whole and in ${size}-character deltas`, async () => {
      const gateway = guardedOver(written, size);

      expect(JSON.parse(await gateway.answer(input))).toEqual(JSON.parse(allowed));
      expect(JSON.parse(await streamed(gateway))).toEqual(JSON.parse(allowed));
    });
  }

  it("passes a completion without the property through, since nothing of it is shown", async () => {
    const gateway = guardedOver("I cannot say.", 4);

    expect(await gateway.answer(input)).toBe("I cannot say.");
    expect(await streamed(gateway)).toBe("I cannot say.");
  });
});
