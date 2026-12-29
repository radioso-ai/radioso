import { describe, expect, it, vi } from "vitest";

import { EarlierActionResults } from "../../../src/modules/chat/services/actionResults/earlierActionResults.js";
import type { PreparedSession } from "../../../src/modules/chat/services/chatSessionPreparer.js";
import {
  RECORDED_ACTION_RESULT_LIMITS,
  RECORDED_ACTION_RESULTS_METADATA_KEY,
  type RecordedActionResult,
} from "../../../src/shared/domain/recordedActionResult.js";

const result = (value: string): RecordedActionResult => ({ skillName: "request_room", output: "reference", value });

const session = (input: { durability?: "durable" | "ephemeral"; history: Array<{ role: string; metadata?: Record<string, unknown> }> }) => ({
  agent: { workspaceId: "workspace-1" },
  conversation: { id: "conversation-1" },
  userMessage: { id: "message-9" },
  history: input.history.map((message) => ({ content: "text", ...message })),
  ...(input.durability ? { conversationDurability: input.durability } : {}),
}) as unknown as PreparedSession;

const told = (...values: string[]) => ({
  role: "assistant", metadata: { [RECORDED_ACTION_RESULTS_METADATA_KEY]: values.map(result) },
});

describe("the action results a turn's answer may repeat", () => {
  it("are the stored conversation's newest ones before the message being answered", async () => {
    const store = { listBefore: vi.fn(async () => [result("VLM-4821")]) };

    expect(await new EarlierActionResults(store).forTurn(session({ history: [{ role: "user" }] }))).toEqual([result("VLM-4821")]);
    expect(store.listBefore).toHaveBeenCalledWith({
      workspaceId: "workspace-1", conversationId: "conversation-1", beforeMessageId: "message-9", limit: RECORDED_ACTION_RESULT_LIMITS.perAnswer,
    });
  });

  it("are not looked for on a conversation's first message", async () => {
    const store = { listBefore: vi.fn(async () => [result("VLM-4821")]) };

    expect(await new EarlierActionResults(store).forTurn(session({ history: [] }))).toEqual([]);
    expect(store.listBefore).not.toHaveBeenCalled();
  });

  it("are none when the read fails, which is logged and never fails the answer", async () => {
    const warn = vi.fn();
    const store = { listBefore: vi.fn(async () => { throw new Error("connection lost"); }) };

    expect(await new EarlierActionResults(store, { warn }).forTurn(session({ history: [{ role: "user" }] }))).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ event: "chat.earlier_action_results.read_failed" }), expect.any(String));
  });

  it("come from the messages themselves in a conversation that is not stored, newest reply first and capped", async () => {
    const store = { listBefore: vi.fn(async () => [result("OTHER-1")]) };
    const history = [told("VLM-0001", "VLM-0002"), { role: "user", metadata: told("VLM-9999").metadata }, told("VLM-0003")];

    expect(await new EarlierActionResults(store).forTurn(session({ durability: "ephemeral", history })))
      .toEqual([result("VLM-0003"), result("VLM-0001"), result("VLM-0002")]);
    expect(store.listBefore).not.toHaveBeenCalled();

    const many = Array.from({ length: RECORDED_ACTION_RESULT_LIMITS.perAnswer + 3 }, (_, index) => told(`VLM-10${index}`));
    expect(await new EarlierActionResults(undefined).forTurn(session({ durability: "ephemeral", history: many })))
      .toHaveLength(RECORDED_ACTION_RESULT_LIMITS.perAnswer);
  });
});
