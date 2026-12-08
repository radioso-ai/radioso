import { z } from "zod";

import {
  AGENT_CONFIG_FULL_TEXT_FIELD_PATHS,
  serializeAgentConfig,
  type AgentConfig,
  type ConversationAgent,
} from "../../agents/public.js";
import { builtInAnswerDirectiveViews, type BuiltInDirectiveView } from "../../directives/public.js";
import { exactContentItemSchema, type ExactContentItem } from "../../../shared/domain/exactContent.js";
import type { VoiceVendorAccount } from "../../../shared/domain/voiceVendor.js";
import { errorClassOf } from "../../../shared/observability/errorClass.js";
import type {
  CopilotMcpProposalRecoveryPort,
  CopilotToolDescriptor,
} from "../contracts.js";
import { requireCurrentCopilotPermissions } from "../authorization.js";
import { boundPayload, type FullStringPaths } from "../payloadCompaction.js";
import type { CopilotTriageLogPort } from "./escalationSources.js";
import {
  describeNamedAgent,
  entity,
  recordProposalCreated,
  copilotProposalOrigin,
  requiredPageAgent,
  type CopilotAgentListItem,
  type CopilotAgentLookupPort,
  citedEvidenceSchema,
  citedProposalEvidence,
  proposalEvidenceOutput,
  proposalOutputSchema,
  type CopilotProposalEvidenceDependencies,
  proposalAdapterFor,
  agentSettingReachNote,
  agentSettingWholeBlockNote,
  scopedAgentDraftPublicationNote,
  type CopilotProposalToolDependencies,
} from "./shared.js";

const idSchema = z.string().uuid();
const entityNameSchema = z.string().trim().min(1).max(160);
const unknownRecord = z.record(z.string(), z.unknown());
const agentConfigurationInputSchema = z.object({
  mode: z.enum(["auto", "list", "detail"]).optional(),
  agentId: idSchema.optional(),
  agentName: entityNameSchema.optional(),
  directiveId: idSchema.optional(),
}).strict();
const agentConfigurationOutputSchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("list"),
    agentCount: z.number().int().nonnegative(),
    agentsTruncated: z.boolean(),
    agents: z.array(unknownRecord),
    agent: z.null(),
  }),
  z.object({
    mode: z.literal("detail"),
    agentCount: z.null(),
    agentsTruncated: z.null(),
    agents: z.array(unknownRecord).max(0),
    agent: unknownRecord,
  }),
]);

const copilotAgentListLimit = 40;
const copilotDirectiveListLimit = 40;
const copilotBuiltInDirectiveListLimit = 20;
const copilotBuiltInDirectiveActionCharLimit = 8_000;
const copilotBuiltInDirectiveTotalActionCharBudget = 20_000;
const copilotDirectiveDetailCollectionLimit = 10;
const copilotDirectiveMetadataCharLimit = 4_000;
const copilotDirectiveDetailCharBudget = 24_000;

/**
 * Compactor paths (`boundPayload`'s `fullStringPaths`) for the fields `AGENT_CONFIG_FULL_TEXT_FIELD_PATHS`
 * names, rooted at the `boundPayload(portableAgent)` call below rather than at `agentConfiguration`'s
 * own `$`. The agents module states which of its fields qualify and why (write-bounded above the
 * generic cap, replaced whole); this tool only translates that list into the compactor's own path
 * syntax.
 */
const AGENT_CONFIGURATION_FULL_STRING_PATHS: FullStringPaths = new Set(
  AGENT_CONFIG_FULL_TEXT_FIELD_PATHS.map((field) => `$.${field}`),
);

export interface CopilotAgentConfigurationPort extends CopilotAgentLookupPort {
  resolve(workspaceId: string, agentId: string): Promise<ConversationAgent>;
}

/** The vendor account an agent's calls run on, by its bound runtime; read-only. */
export interface CopilotVoiceAccountPort {
  /** Null when no runtime is bound. */
  vendorAccountOf(agent: { workspaceId: string; agentId: string }): Promise<VoiceVendorAccount | null>;
}

export interface AgentConfigurationCopilotToolDependencies {
  readonly agentService: CopilotAgentConfigurationPort;
  /** Absent where the deployment reads no voice connections: every agent then reads `voiceVendorAccount: null`. */
  readonly voiceAccounts?: CopilotVoiceAccountPort;
  /** Where a vendor account that could not be read is noted; the detail then reads `voiceVendorAccount: null`. */
  readonly logger?: CopilotTriageLogPort;
}

/** The agent's vendor account, or null when the deployment reads none or it cannot be read now. */
const voiceVendorAccountOf = async (deps: AgentConfigurationCopilotToolDependencies, agent: { workspaceId: string; agentId: string }): Promise<VoiceVendorAccount | null> => {
  if (!deps.voiceAccounts) return null;
  try {
    return await deps.voiceAccounts.vendorAccountOf(agent);
  } catch (error) {
    deps.logger?.warn({ tool: "agent_configuration", agentId: agent.agentId, errorClass: errorClassOf(error) }, "Ray could not read the vendor account of the agent's calls");
    return null;
  }
};

const AGENT_CONFIGURATION_DESCRIPTION = "List workspace agents or read one agent's redacted portable configuration plus its live voice settings and the vendor account its calls run on (voiceVendorAccount: workspace, the workspace's own; platform, Radioso's; null when no runtime is bound). Use mode list to override page context. A directive id returns that directive in full.";

export const createAgentConfigurationCopilotTools = (deps: AgentConfigurationCopilotToolDependencies): ReadonlyArray<CopilotToolDescriptor> => [
  {
    name: "agent_configuration", shape: "read", verificationCost: () => 0, uiLabel: "Reading agent configuration", contributingModule: "agents", dashboardSubject: { type: "agent" }, requiredPermissions: ["workspace.agents.read"],
    description: AGENT_CONFIGURATION_DESCRIPTION,
    inputSchema: agentConfigurationInputSchema, outputSchema: agentConfigurationOutputSchema,
    createTool: (context) => ({
      name: "agent_configuration",
      description: AGENT_CONFIGURATION_DESCRIPTION,
      inputSchema: agentConfigurationInputSchema,
      outputSchema: agentConfigurationOutputSchema,
      invoke: async ({ mode = "auto", agentId, directiveId }) => {
        if (mode === "list") {
          if (agentId || directiveId) throw new Error("Agent discovery does not accept an agent or directive id");
          const agents = await deps.agentService.listExisting(context.workspaceId);
          return {
            mode: "list" as const,
            agentCount: agents.length,
            agentsTruncated: agents.length > copilotAgentListLimit,
            agents: projectAgentSummaries(agents),
            agent: null,
          };
        }

        const resolvedAgentId = agentId ?? (mode === "detail" || directiveId
          ? requiredPageAgent(context.pageContext.agentId)
          : context.pageContext.agentId);
        if (!resolvedAgentId) {
          const agents = await deps.agentService.listExisting(context.workspaceId);
          return {
            mode: "list" as const,
            agentCount: agents.length,
            agentsTruncated: agents.length > copilotAgentListLimit,
            agents: projectAgentSummaries(agents),
            agent: null,
          };
        }

        const selectedAgent = await deps.agentService.resolve(context.workspaceId, resolvedAgentId);
        const voiceVendorAccount = await voiceVendorAccountOf(deps, { workspaceId: context.workspaceId, agentId: selectedAgent.id });
        return {
          mode: "detail" as const,
          agentCount: null,
          agentsTruncated: null,
          agents: [],
          agent: { ...projectAgentConfiguration(selectedAgent, directiveId), voiceVendorAccount },
        };
      },
    }),
    describeEntity: (input, context) => {
      const parsed = input as z.infer<typeof agentConfigurationInputSchema>;
      return parsed.mode === "list"
      ? null
        : parsed.agentName
          ? describeNamedAgent(parsed, context, deps.agentService)
          : entity("agent", parsed.agentId ?? context?.pageContext.agentId);
    },
  },

];

const projectAgentSummaries = (
  agents: ReadonlyArray<CopilotAgentListItem>,
) => agents.slice(0, copilotAgentListLimit).map((agent) => ({
  id: agent.id,
  name: agent.name,
  isDefault: agent.isDefault,
  assistantBootstrapActive: agent.assistantBootstrapActive,
}));

const projectAgentConfiguration = (
  agent: ConversationAgent,
  directiveId: string | undefined,
): Record<string, unknown> => {
  const serialized = serializeAgentConfig(agent);
  const { authoredDirectives: portableDirectives, ...portableAgent } = serialized;
  const directives = agent.authoredDirectives ?? [];
  const selectedIndex = directiveId
    ? directives.findIndex((directive) => directive.id === directiveId)
    : -1;
  if (directiveId && selectedIndex < 0) throw new Error("Directive not found");

  const visibleIndexes = Array.from(
    { length: Math.min(directives.length, copilotDirectiveListLimit) },
    (_, index) => index,
  );
  if (selectedIndex >= copilotDirectiveListLimit) {
    visibleIndexes[visibleIndexes.length - 1] = selectedIndex;
  }

  return {
    id: agent.id,
    ...boundPayload(portableAgent as unknown as Record<string, unknown>, AGENT_CONFIGURATION_FULL_STRING_PATHS),
    // Not part of the portable config, but propose_agent_setting replaces it whole, so Ray reads
    // the stored block before it drafts one.
    voice: boundPayload(agent.voice),
    authoredDirectives: visibleIndexes.map((index) => ({
      id: directives[index].id,
      name: directives[index].name,
      priority: directives[index].priority,
      enabled: directives[index].enabled,
      actionChars: directives[index].action.length,
    })),
    directiveCount: directives.length,
    directivesTruncated: directives.length > copilotDirectiveListLimit,
    directiveRefs: visibleIndexes.map((index) => ({
      id: directives[index].id,
      name: directives[index].name,
    })),
    builtInDirectiveCount: builtInAnswerDirectiveViews.length,
    builtInsTruncated: builtInAnswerDirectiveViews.length > copilotBuiltInDirectiveListLimit,
    builtIns: projectBuiltInDirectives(builtInAnswerDirectiveViews),
    directive: selectedIndex >= 0
      ? projectDirectiveDetail(directives[selectedIndex].id, portableDirectives[selectedIndex])
      : null,
  };
};
const projectBuiltInDirectives = (
  directives: ReadonlyArray<BuiltInDirectiveView>,
): ReadonlyArray<Record<string, unknown>> => {
  let remainingActionChars = copilotBuiltInDirectiveTotalActionCharBudget;
  return directives.slice(0, copilotBuiltInDirectiveListLimit).map((directive) => {
    const actionTooLarge = directive.action.length > copilotBuiltInDirectiveActionCharLimit;
    const exceedsTotalBudget = directive.action.length > remainingActionChars;
    const omittedReason = actionTooLarge
      ? "content_too_large"
      : exceedsTotalBudget ? "total_budget" : null;
    if (!omittedReason) remainingActionChars -= directive.action.length;
    const boundedIdentity = boundPayload({
      name: directive.name,
      title: directive.title,
      condition: directive.condition,
      priority: directive.priority,
      description: directive.description,
    });
    return {
      ...boundedIdentity,
      action: omittedReason ? null : directive.action,
      actionChars: directive.action.length,
      omittedReason,
    };
  });
};

const directiveCollectionKeys = [
  "requiredCapabilities",
  "dependsOn",
  "excludes",
  "routes",
  "tags",
] as const satisfies ReadonlyArray<keyof AgentConfig["authoredDirectives"][number]>;

const projectDirectiveDetail = (
  id: string,
  directive: AgentConfig["authoredDirectives"][number],
): Record<string, unknown> => {
  const metadataChars = JSON.stringify(directive.metadata).length;
  const metadataOmitted = metadataChars > copilotDirectiveMetadataCharLimit;
  const truncatedCollections = directiveCollectionKeys.filter(
    (key) => directive[key].length > copilotDirectiveDetailCollectionLimit,
  );
  const boundedCollections = Object.fromEntries(directiveCollectionKeys.map((key) => [
    key,
    directive[key].slice(0, copilotDirectiveDetailCollectionLimit),
  ]));
  const projected = {
    id,
    ...directive,
    ...boundedCollections,
    metadata: metadataOmitted ? null : directive.metadata,
    detailBounds: {
      metadataOmittedReason: metadataOmitted ? "content_too_large" : null,
      truncatedCollections,
    },
  };
  const projectedChars = JSON.stringify(projected).length;
  if (projectedChars <= copilotDirectiveDetailCharBudget) return projected;

  const allPopulatedCollections = directiveCollectionKeys.filter((key) => directive[key].length > 0);
  const withoutCollections = {
    ...projected,
    ...Object.fromEntries(directiveCollectionKeys.map((key) => [key, []])),
    metadata: null,
    detailBounds: {
      metadataOmittedReason: "total_budget",
      truncatedCollections: allPopulatedCollections,
      charBudget: copilotDirectiveDetailCharBudget,
      originalChars: projectedChars,
    },
  };
  if (JSON.stringify(withoutCollections).length <= copilotDirectiveDetailCharBudget) return withoutCollections;

  return {
    id,
    name: directive.name,
    priority: directive.priority,
    action: null,
    detailBounds: {
      detailOmittedReason: "content_too_large",
      charBudget: copilotDirectiveDetailCharBudget,
      originalChars: projectedChars,
    },
  };
};



export interface AgentSettingProposalCopilotToolDependencies extends CopilotProposalEvidenceDependencies, CopilotProposalToolDependencies {
  readonly agentLookup?: CopilotAgentLookupPort;
  readonly proposalRecovery: CopilotMcpProposalRecoveryPort;
}

/** Mirrors the payload propose_agent_setting persists (see createAgentSettingCopilotProposalAdapter.validatePayload in proposalAdapters.ts). */
const agentSettingProposalPayloadSchema = z.object({ value: z.unknown().optional(), rationale: z.string().optional() }).passthrough();
/** `targetLabel` on this tool's output is the setting key, which lives on the target ref rather than the payload. */
const agentSettingProposalTargetRefSchema = z.object({ settingKey: z.string() }).passthrough();

export const createAgentSettingProposalCopilotTools = (
  deps: AgentSettingProposalCopilotToolDependencies,
): ReadonlyArray<CopilotToolDescriptor> => {
  const settingAdapter = proposalAdapterFor(deps.proposalAdapters, "agent_setting");
  return [
    {
      name: "propose_agent_setting", shape: "propose", verificationCost: () => 0, uiLabel: "Drafting a setting change", contributingModule: "agents", dashboardSubject: { type: "proposal" }, requiredPermissions: ["workspace.agents.manage"],
      description: `Draft an agent setting change for the operator to review and apply. This does not change configuration. ${agentSettingReachNote} ${agentSettingWholeBlockNote} ${scopedAgentDraftPublicationNote}`,
      inputSchema: z.object({ agentId: idSchema.optional(), agentName: entityNameSchema.optional(), settingKey: z.string().trim().min(1).max(200), value: z.unknown().optional(), rationale: z.string().trim().min(1).max(1_000).optional(), evidenceIds: citedEvidenceSchema }).strict(),
      outputSchema: proposalOutputSchema,
      reconcileMcpInvocation: async ({ invocation, context, staleBefore, now }) => {
        if (!invocation.operationId) return { status: "conflict" };
        const recovery = await deps.proposalRecovery.recoverOperatorMcpProposal({
          invocationId: invocation.id,
          grantId: invocation.grantId,
          workspaceId: context.workspaceId,
          operatorUserId: context.operatorUserId,
          operationId: invocation.operationId,
          descriptorName: "propose_agent_setting",
          inputDigest: invocation.inputDigest,
          staleBefore,
          now,
        });
        if (recovery.status !== "recovered") return recovery;
        if (recovery.proposal.targetType !== "agent_setting") return { status: "conflict" };
        const targetRef = agentSettingProposalTargetRefSchema.safeParse(recovery.proposal.targetRef);
        const payload = agentSettingProposalPayloadSchema.safeParse(recovery.proposal.payload);
        if (!targetRef.success || !payload.success) return { status: "conflict" };
        return {
          status: "recovered",
          output: {
            proposalId: recovery.proposal.id,
            targetType: "agent_setting" as const,
            targetLabel: targetRef.data.settingKey,
            summary: payload.data.rationale ?? targetRef.data.settingKey,
            ...proposalEvidenceOutput(recovery.proposal.evidence),
          },
        };
      },
      createTool: (context) => ({
        name: "propose_agent_setting",
      description: `Draft an agent setting change for the operator to review and apply. This does not change configuration. ${agentSettingReachNote} ${agentSettingWholeBlockNote} ${scopedAgentDraftPublicationNote}`,
        inputSchema: z.object({ agentId: idSchema.optional(), agentName: entityNameSchema.optional(), settingKey: z.string().trim().min(1).max(200), value: z.unknown().optional(), rationale: z.string().trim().min(1).max(1_000).optional(), evidenceIds: citedEvidenceSchema }).strict(),
        outputSchema: proposalOutputSchema,
        invoke: async ({ agentId, settingKey, value, rationale, evidenceIds }) => {
          const targetRef = { agentId: agentId ?? requiredPageAgent(context.pageContext.agentId), settingKey };
          await requireCurrentCopilotPermissions(context, ["workspace.agents.manage"]);
          const validated = await settingAdapter.validatePayload(context.workspaceId, targetRef, { value, ...(rationale ? { rationale } : {}) });
          await requireCurrentCopilotPermissions(context, ["workspace.agents.manage"]);
          // validatePayload is the version-token source (see its doc comment): the persisted
          // proposal below still uses validated.versionToken, not this read's return value, or a
          // later read could pair a payload expansion built from this state with a fresher token
          // and let a concurrent edit slip past the apply-time version check undetected. The call
          // stays only as a revocation-recheck boundary matching every other proposal tool's shape.
          await settingAdapter.readVersionToken(context.workspaceId, validated.targetRef);
          await requireCurrentCopilotPermissions(context, ["workspace.agents.manage"]);
          const evidence = await citedProposalEvidence(deps, context, targetRef.agentId, evidenceIds, { targetType: "agent_setting", settingKey, value: validated.payload && typeof validated.payload === "object" ? (validated.payload as { value?: unknown }).value : value });
          await requireCurrentCopilotPermissions(context, ["workspace.agents.manage"]);
          const proposal = await deps.proposalRepository.createProposal({
            workspaceId: context.workspaceId,
            operatorUserId: context.operatorUserId,
            origin: copilotProposalOrigin(context),
            targetType: "agent_setting",
            targetRef: validated.targetRef,
            payload: validated.payload,
            versionToken: validated.versionToken,
            evidence,
          });
          await recordProposalCreated(deps.auditService, context, proposal);
          return { proposalId: proposal.id, targetType: "agent_setting" as const, targetLabel: settingKey, summary: rationale ?? settingKey, ...proposalEvidenceOutput(evidence) };
        },
      }),
      describeEntity: (input, context) => {
        const parsed = input as { agentId?: string; agentName?: string };
        return parsed.agentName
          ? describeNamedAgent(parsed, context, deps.agentLookup)
          : entity("agent", parsed.agentId ?? context?.pageContext.agentId);
      },
    },
  ];
};

export interface GreetingProposalCopilotToolDependencies extends CopilotProposalToolDependencies {
  readonly agentLookup?: CopilotAgentLookupPort;
  readonly proposalRecovery: CopilotMcpProposalRecoveryPort;
}

/** Mirrors the payload propose_greeting persists (see createAgentGreetingCopilotProposalAdapter in proposalAdapters.ts). */
const greetingProposalPayloadSchema = z.object({
  exactWordsEnabled: z.boolean(),
  exactContent: exactContentItemSchema.nullable(),
  rationale: z.string().optional(),
  summary: z.string().optional(),
}).passthrough();

const summarizeGreeting = (input: { exactWordsEnabled: boolean; exactContent: ExactContentItem | null; rationale?: string }): string => {
  const base = input.exactWordsEnabled
    ? `Turn on Exact words for the greeting${input.exactContent ? ` with ${input.exactContent.chips.length} chip${input.exactContent.chips.length === 1 ? "" : "s"}` : ""}.`
    : "Save greeting content without turning on Exact words.";
  return input.rationale ? `${base} ${input.rationale}` : base;
};

export const createGreetingProposalCopilotTools = (
  deps: GreetingProposalCopilotToolDependencies,
): ReadonlyArray<CopilotToolDescriptor> => {
  const greetingAdapter = proposalAdapterFor(deps.proposalAdapters, "agent_greeting");
  const description = `Draft exact greeting content on the agent draft for the operator to review and apply. Exact words replaces the generated greeting with literal authored text and up to five suggestion chips; content must include a variant for the agent's default locale. This does not change configuration. ${scopedAgentDraftPublicationNote}`;
  const inputSchema = z.object({
    agentId: idSchema.optional(),
    agentName: entityNameSchema.optional(),
    exactWordsEnabled: z.boolean(),
    exactContent: exactContentItemSchema.nullable(),
    rationale: z.string().trim().min(1).max(1_000).optional(),
  }).strict();
  return [
    {
      name: "propose_greeting", shape: "propose", verificationCost: () => 0, uiLabel: "Drafting greeting content", contributingModule: "agents", dashboardSubject: { type: "proposal" }, requiredPermissions: ["workspace.agents.manage"],
      description,
      inputSchema,
      outputSchema: proposalOutputSchema,
      reconcileMcpInvocation: async ({ invocation, context, staleBefore, now }) => {
        if (!invocation.operationId) return { status: "conflict" };
        const recovery = await deps.proposalRecovery.recoverOperatorMcpProposal({
          invocationId: invocation.id,
          grantId: invocation.grantId,
          workspaceId: context.workspaceId,
          operatorUserId: context.operatorUserId,
          operationId: invocation.operationId,
          descriptorName: "propose_greeting",
          inputDigest: invocation.inputDigest,
          staleBefore,
          now,
        });
        if (recovery.status !== "recovered") return recovery;
        if (recovery.proposal.targetType !== "agent_greeting") return { status: "conflict" };
        const payload = greetingProposalPayloadSchema.safeParse(recovery.proposal.payload);
        if (!payload.success) return { status: "conflict" };
        return {
          status: "recovered",
          output: {
            proposalId: recovery.proposal.id,
            targetType: "agent_greeting" as const,
            targetLabel: "Greeting",
            summary: payload.data.summary ?? payload.data.rationale ?? summarizeGreeting(payload.data),
            ...proposalEvidenceOutput(recovery.proposal.evidence),
          },
        };
      },
      createTool: (context) => ({
        name: "propose_greeting",
        description,
        inputSchema,
        outputSchema: proposalOutputSchema,
        invoke: async ({ agentId, exactWordsEnabled, exactContent, rationale }) => {
          const targetRef = { agentId: agentId ?? requiredPageAgent(context.pageContext.agentId) };
          await requireCurrentCopilotPermissions(context, ["workspace.agents.manage"]);
          const summary = summarizeGreeting({ exactWordsEnabled, exactContent, rationale });
          // validatePayload runs the same validateExactContentItem rules the draft route enforces
          // and is the version-token source, for the reason documented on
          // propose_agent_setting's own validatePayload call above; it throws a tool error
          // carrying field-level issues when Exact words is on and content does not validate.
          const validated = await greetingAdapter.validatePayload(context.workspaceId, targetRef, {
            exactWordsEnabled, exactContent, rationale, summary,
          });
          await requireCurrentCopilotPermissions(context, ["workspace.agents.manage"]);
          const proposal = await deps.proposalRepository.createProposal({
            workspaceId: context.workspaceId,
            operatorUserId: context.operatorUserId,
            origin: copilotProposalOrigin(context),
            targetType: "agent_greeting",
            targetRef: validated.targetRef,
            payload: validated.payload,
            versionToken: validated.versionToken,
            evidence: null,
          });
          await recordProposalCreated(deps.auditService, context, proposal);
          return { proposalId: proposal.id, targetType: "agent_greeting" as const, targetLabel: "Greeting", summary };
        },
      }),
      describeEntity: (input, context) => {
        const parsed = input as { agentId?: string; agentName?: string };
        return parsed.agentName
          ? describeNamedAgent(parsed, context, deps.agentLookup)
          : entity("agent", parsed.agentId ?? context?.pageContext.agentId);
      },
    },
  ];
};
