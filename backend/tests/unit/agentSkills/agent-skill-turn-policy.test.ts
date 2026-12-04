import { describe, expect, it, vi } from "vitest";

import { agentSkillKindRuntimes } from "../../../src/app/composition/agentSkillKindRuntimes.js";
import { AgentSkillTurnPolicy, type AgentSkillSpine } from "../../../src/modules/agentSkills/public.js";
import { EXTERNAL_SKILLS_ADAPTER } from "../../../src/modules/externalSkills/public.js";
import {
  capabilityNames,
  type CapabilityCheckInput,
  type CapabilityPolicy,
} from "../../../src/shared/domain/capabilityPolicy.js";

const workspaceId = "workspace-1";

const agentSkill = (overrides: Partial<AgentSkillSpine> = {}): AgentSkillSpine => ({
  id: "skill-1",
  workspaceId,
  agentId: "agent-1",
  skillName: "order_lookup",
  kind: "external_mcp",
  invocationMode: "agent_selectable",
  enabled: true,
  targetType: null,
  targetId: null,
  config: {},
  createdAt: new Date("2026-06-01T00:00:00.000Z"),
  updatedAt: new Date("2026-06-01T00:00:00.000Z"),
  ...overrides,
});

const policyWith = (can: CapabilityPolicy["can"]) =>
  new AgentSkillTurnPolicy({ kinds: agentSkillKindRuntimes, capabilityPolicy: { can } });

const allowAll = async () => ({ allowed: true });

describe("AgentSkillTurnPolicy", () => {
  it("counts a capability check that throws as a denial, so the turn does not offer the skill", async () => {
    const policy = policyWith(vi.fn(async () => {
      throw new Error("capability store unavailable");
    }));

    await expect(policy.offerFor(workspaceId, agentSkill())).resolves.toEqual({
      turnCapable: true,
      stagingCapable: false,
      capabilityDenied: true,
      claimsTurn: false,
      stagesTool: false,
    });
  });

  it("does not stage a retrieve skill when the workspace denies retrieval.answer, and still offers other kinds", async () => {
    const can = vi.fn(async ({ capability }: CapabilityCheckInput) => ({
      allowed: capability !== capabilityNames.retrieval.answer,
    }));
    const policy = policyWith(can);

    await expect(policy.offerFor(workspaceId, agentSkill({ kind: "retrieve", skillName: "grounded_search" }))).resolves.toEqual({
      turnCapable: false,
      stagingCapable: true,
      capabilityDenied: true,
      claimsTurn: false,
      stagesTool: false,
    });
    expect(can).toHaveBeenCalledWith({ capability: capabilityNames.retrieval.answer, workspaceId });
    await expect(policy.offerFor(workspaceId, agentSkill())).resolves.toMatchObject({ claimsTurn: true });
  });

  it("denies a run that needs a durable conversation in an ephemeral one, reporting suppression first", () => {
    const policy = policyWith(allowAll);
    const definition = policy.skillDefinition(agentSkill({ kind: "notify", skillName: "notify_team" }));
    expect(definition?.requiresDurableConversation).toBe(true);
    const run = {
      kind: "notify" as const,
      definition: { execution: definition!.execution!, requiresDurableConversation: definition!.requiresDurableConversation },
      skillEffects: "allowed" as const,
      conversationDurability: "ephemeral" as const,
    };

    expect(policy.runDenial(run)).toBe("requires_durable_conversation");
    expect(policy.runDenial({ ...run, conversationDurability: "durable" })).toBeNull();
    expect(policy.runDenial({ ...run, skillEffects: "suppressed" })).toBe("suppressed");
  });

  it("gives a skill whose kind declares no runtime no definition and no offer, even when its config names an execution", async () => {
    const can = vi.fn(allowAll);
    const policy = policyWith(can);
    const unknownKind = agentSkill({
      kind: "legacy_kind" as AgentSkillSpine["kind"],
      config: { execution: { kind: "internal", adapter: EXTERNAL_SKILLS_ADAPTER } },
    });

    expect(policy.skillDefinition(unknownKind)).toBeNull();
    await expect(policy.offerFor(workspaceId, unknownKind)).resolves.toMatchObject({ claimsTurn: false, stagesTool: false });
  });
});
