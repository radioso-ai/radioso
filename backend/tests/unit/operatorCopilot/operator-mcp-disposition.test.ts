import { describe, expect, it, vi } from "vitest";

import { copilotCapabilityProvenance } from "../../../src/modules/operatorCopilot/capabilityProvenance.js";
import {
  assertOperatorMcpDispositionRegistry,
  operatorMcpDispositions,
  refusalMayPinKey,
  replayKeyFor,
} from "../../../src/modules/operatorCopilot/operatorMcpDisposition.js";
import type { CopilotMcpDisposition } from "../../../src/modules/operatorCopilot/contracts.js";

describe("operator MCP descriptor disposition", () => {
  it("is an exhaustive bijection with the production descriptor registry", () => {
    expect(() => assertOperatorMcpDispositionRegistry(Object.keys(copilotCapabilityProvenance))).not.toThrow();
    expect(Object.keys(operatorMcpDispositions).sort()).toEqual(Object.keys(copilotCapabilityProvenance).sort());
  });

  it("admits the limited read, probe, act, and proposal catalog only", () => {
    const eligible = Object.entries(operatorMcpDispositions)
      .filter(([, disposition]) => disposition.status === "eligible")
      .map(([name]) => name)
      .sort();
    expect(eligible).toEqual([
      "agent_configuration",
      "agent_publication_candidate",
      "agent_publication_candidate_change",
      "agent_publication_state",
      "agent_skills",
      "cancel_reviewed_proposal",
      "context_variables",
      "conversation_history_search",
      "conversation_transcript",
      "document_chunks",
      "document_search",
      "document_status",
      "email_channel_configuration",
      "email_channel_events",
      "email_conversation_facts",
      "eval_results",
      "execute_reviewed_proposal",
      "held_replies",
      "list_documents",
      "list_event_subscriptions",
      "list_notification_deliveries",
      "operator_notice_destinations",
      "prepare_agent_publication",
      "prepare_agent_settings",
      "prepare_context_variable",
      "prepare_directive",
      "prepare_document_import",
      "prepare_document_removal",
      "prepare_document_reprocess",
      "prepare_ingestion_settings",
      "prepare_retrieval_settings",
      "prepare_routine_structure",
      "proposal_detail",
      "propose_agent_setting",
      "propose_context_variable",
      "propose_directive",
      "propose_directive_enablement",
      "propose_directive_removal",
      "propose_document",
      "propose_document_retrieval",
      "propose_greeting",
      "propose_ingestion_settings",
      "propose_privacy_setting",
      "propose_routine",
      "propose_routine_edit",
      "propose_routine_exposure",
      "propose_skill_config",
      "propose_time_zone_setting",
      "propose_workspace_setting",
      "quality_signals",
      "reset_conversation_attribute",
      "retrieval_probe",
      "retrieval_settings",
      "reviewed_proposal_outcome",
      "routine_definition",
      "send_test_chat_message",
      "send_test_notice",
      "set_conversation_attribute",
      "set_triage_state",
      "test_chat_sessions",
      "test_chat_transcript",
      "test_chat_turn_trace",
      "turn_trace",
      "validate_routine",
      "workspace_settings",
      "workspace_setup_state",
      "workspace_triage",
    ]);
  });

  it("requires safe metadata for eligibility and a reason for exclusion", () => {
    for (const disposition of Object.values(operatorMcpDispositions)) {
      if (disposition.status === "excluded") {
        expect(disposition.reason.trim().length).toBeGreaterThan(0);
      } else {
        expect(disposition.inputStrategy).toBe("explicit");
        expect(disposition.retry.effect).toMatch(/^(none|proposal|act)$/);
      }
    }
  });

  it("rejects missing, stale, and blank registry entries", () => {
    expect(() => assertOperatorMcpDispositionRegistry(["workspace_settings"], {})).toThrow(/missing/i);
    expect(() => assertOperatorMcpDispositionRegistry([], { stale: { status: "excluded", reason: "old" } })).toThrow(/stale/i);
    expect(() => assertOperatorMcpDispositionRegistry(["x"], { x: { status: "excluded", reason: " " } })).toThrow(/reason/i);
  });
});

const inputKeyedAct: CopilotMcpDisposition = {
  status: "eligible", inputStrategy: "explicit", scope: "operator:write",
  retry: { effect: "act", idempotent: true, operationIdentity: "input" },
};
const clientKeyedActWithHook: CopilotMcpDisposition = {
  status: "eligible", inputStrategy: "explicit", scope: "operator:write",
  retry: { effect: "act", idempotent: true, operationIdentity: "client" },
};
const idempotentReadNoHook: CopilotMcpDisposition = {
  status: "eligible", inputStrategy: "explicit", scope: "operator:read",
  retry: { effect: "none", idempotent: true, operationIdentity: "client" },
};
const nonIdempotentProbeNoHook: CopilotMcpDisposition = {
  status: "eligible", inputStrategy: "explicit", scope: "operator:probe",
  retry: { effect: "none", idempotent: false, operationIdentity: "client" },
};

describe("replayKeyFor", () => {
  it("keys an input-identity tool by its input digest, ignoring a client-sent operation id", () => {
    expect(replayKeyFor({ mcpDisposition: inputKeyedAct }, "client-op", "digest-1")).toBe("digest-1");
  });

  it("keys an input-identity tool by its input digest when the client sends none at all", () => {
    expect(replayKeyFor({ mcpDisposition: inputKeyedAct }, null, "digest-1")).toBe("digest-1");
  });

  it("never keys an idempotent tool with no recovery hook, even when the client sends an operation id", () => {
    expect(replayKeyFor({ mcpDisposition: idempotentReadNoHook }, "client-op", "digest-1")).toBeNull();
  });

  it("never keys an idempotent tool with no recovery hook when the client sends none either", () => {
    expect(replayKeyFor({ mcpDisposition: idempotentReadNoHook }, null, "digest-1")).toBeNull();
  });

  it("keys a client-identity tool with a recovery hook by the client's operation id when one is present", () => {
    expect(replayKeyFor({ mcpDisposition: clientKeyedActWithHook, reconcileMcpInvocation: vi.fn() }, "client-op", "digest-1")).toBe("client-op");
  });

  it("runs a client-identity tool with a recovery hook unkeyed when the client sends no operation id", () => {
    expect(replayKeyFor({ mcpDisposition: clientKeyedActWithHook, reconcileMcpInvocation: vi.fn() }, null, "digest-1")).toBeNull();
  });

  it("keys a non-idempotent probe by the client's operation id, since it never reconciles a replay from a hook", () => {
    expect(replayKeyFor({ mcpDisposition: nonIdempotentProbeNoHook }, "client-op", "digest-1")).toBe("client-op");
  });

  it("runs a non-idempotent probe unkeyed when the client sends no operation id", () => {
    expect(replayKeyFor({ mcpDisposition: nonIdempotentProbeNoHook }, null, "digest-1")).toBeNull();
  });
});

describe("refusalMayPinKey", () => {
  it("refuses to let an input-derived key stay pinned by a pre-effect refusal", () => {
    expect(refusalMayPinKey({ mcpDisposition: inputKeyedAct })).toBe(false);
  });

  it("lets a client-derived key stay pinned, since the caller can send a fresh id", () => {
    expect(refusalMayPinKey({ mcpDisposition: clientKeyedActWithHook })).toBe(true);
  });

  it("lets an unkeyed-capable tool's key stay pinned", () => {
    expect(refusalMayPinKey({ mcpDisposition: idempotentReadNoHook })).toBe(true);
    expect(refusalMayPinKey({ mcpDisposition: nonIdempotentProbeNoHook })).toBe(true);
  });

  it("defaults to letting the key stay pinned when there is no eligible disposition to consult", () => {
    expect(refusalMayPinKey({})).toBe(true);
  });
});
