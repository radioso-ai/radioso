import { describe, expect, it } from "vitest";

import { assertInteractiveAssistantWorkflow } from "../../src/modules/chat/services/chatExecutionPolicy.js";
import { turnFailureAuditEvent } from "../../src/modules/chat/services/turnFailureReporting.js";
import { ProviderRequestTimeoutError } from "../../src/shared/infra/llm/providerTimeouts.js";
import type { TurnExecutionMode } from "../../src/shared/domain/turnExecutionMode.js";

const auditFor = (error: unknown, executionMode?: TurnExecutionMode) =>
  turnFailureAuditEvent({
    workspaceId: "workspace-1",
    conversationId: "conversation-1",
    stream: false,
    executionMode,
    session: null,
    existingAssistantMessageId: undefined,
    error,
    workflowPolicy: assertInteractiveAssistantWorkflow("chat.turn"),
    route: undefined,
  });

describe("turnFailureAuditEvent failure cause", () => {
  it("records the typed cause of a wrapped planner timeout, never its message", () => {
    const wrapped = new Error("Routine selection failed", { cause: new ProviderRequestTimeoutError("turn_planning", 12_000) });
    const { metadata } = auditFor(wrapped);
    expect(metadata).toMatchObject({
      errorMessage: "Routine selection failed",
      errorCauseReason: "timeout",
      errorCauseClass: "ProviderRequestTimeoutError",
    });
  });

  it("records an unwrapped timeout too", () => {
    const { metadata } = auditFor(new ProviderRequestTimeoutError("turn_planning", 12_000));
    expect(metadata).toMatchObject({ errorCauseReason: "timeout", errorCauseClass: "ProviderRequestTimeoutError" });
  });

  it("keeps the cause fields in a review turn's content-free audit", () => {
    const wrapped = new Error("Routine selection failed", { cause: new ProviderRequestTimeoutError("turn_planning", 12_000) });
    const { metadata } = auditFor(wrapped, "review");
    expect(metadata).toMatchObject({ errorCauseReason: "timeout", errorCauseClass: "ProviderRequestTimeoutError" });
    expect(metadata).not.toHaveProperty("errorMessage");
  });
});
