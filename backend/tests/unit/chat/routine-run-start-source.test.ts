import type { ConversationRoutineActivator } from "@radioso/conversation-contract";
import { describe, expect, it } from "vitest";

import {
  coveragePassRunStartSource,
  routinePassActivation,
} from "../../../src/modules/chat/services/routines/routineRunStartSource.js";

const providerActivator: ConversationRoutineActivator = { activate: async () => null };
const pickedActivator: ConversationRoutineActivator = { activate: async () => ({ kind: "activate", routineId: "booking" }) };
const invocation = { toolName: "book_a_class", input: {} };

describe("routine run start source (#2031)", () => {
  it("starts a run the visitor's message matched as a visitor request", () => {
    expect(routinePassActivation({}, undefined, providerActivator)).toEqual({
      activator: providerActivator,
      runStartSource: "visitor_request",
    });
  });

  it("starts a run the caller named as a direct invocation", () => {
    expect(routinePassActivation({ routineInvocation: invocation }, undefined, providerActivator)).toEqual({
      activator: providerActivator,
      runStartSource: "direct_invocation",
    });
  });

  it("starts the routine a visitor picked from a clarification with the pick's activator", () => {
    const resolution = { kind: "routine_activation", resolvedPending: true, suppressNewClarification: true, activator: pickedActivator } as const;

    expect(routinePassActivation({}, resolution, providerActivator)).toEqual({
      activator: pickedActivator,
      runStartSource: "clarification_pick",
    });
  });

  it("keeps the provider's activator for a clarification that resolved to anything else", () => {
    const resolution = { kind: "normal", resolvedPending: true } as const;

    expect(routinePassActivation({}, resolution, providerActivator)).toEqual({
      activator: providerActivator,
      runStartSource: "visitor_request",
    });
  });

  it("starts a run the coverage pass started after a no-answer", () => {
    expect(coveragePassRunStartSource({})).toBe("no_answer");
    expect(coveragePassRunStartSource({ executionMode: "live" })).toBe("no_answer");
  });

  it("records no run a safe-test probe starts", () => {
    expect(routinePassActivation({ executionMode: "safe_test" }, undefined, providerActivator)).toEqual({ activator: providerActivator });
    expect(coveragePassRunStartSource({ executionMode: "safe_test" })).toBeUndefined();
  });
});
