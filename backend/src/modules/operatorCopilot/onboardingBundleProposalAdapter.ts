import { z } from "zod";

import type { CopilotAuditPort, CopilotOnboardingBundleProposalAdapter, CopilotProposal, CopilotSurface } from "./contracts.js";
import type { CopilotJobDescriptionDraft, CopilotOnboardingBundlePort } from "./contracts/onboardingAuthoring.js";
import type { CopilotPendingProposalLookup, CopilotRepositoryPort } from "./service.js";
import { boundedSummary, recordProposalCreated } from "./tools/shared.js";

const targetRefSchema = z.object({ briefId: z.string().uuid() });
const payloadSchema = z.object({
  name: z.string(),
  items: z.array(z.object({ itemKey: z.string(), excludable: z.boolean() })),
});

const briefOf = (targetRef: unknown): string => targetRefSchema.parse(targetRef).briefId;

/**
 * The job description proposal. Its token is the brief's own, read again on every card load, so a
 * slot edit or an agent change turns the card stale; applying it signs the brief with the items the
 * operator unticked, which become declined.
 */
export const createOnboardingBundleProposalAdapter = (deps: { readonly bundle: CopilotOnboardingBundlePort }): CopilotOnboardingBundleProposalAdapter => ({
  targetType: "onboarding_bundle",
  readVersionToken: (workspaceId, targetRef) => deps.bundle.versionToken({ workspaceId, briefId: briefOf(targetRef) }),
  proposalDetailTargetRef: (targetRef) => ({ briefId: briefOf(targetRef) }),
  preview: async (_workspaceId, _targetRef, payload) => ({ targetLabel: payloadSchema.parse(payload).name, current: null, proposed: payload }),
  acceptsSelection: (payload, selection) => {
    const parsed = payloadSchema.safeParse(payload);
    if (!parsed.success) return false;
    const excludable = new Set(parsed.data.items.filter((item) => item.excludable).map((item) => item.itemKey));
    return selection.excludedItemKeys.every((itemKey) => excludable.has(itemKey));
  },
  applyIfVersionMatches: async (workspaceId, targetRef, _payload, versionToken, context) => {
    // Ray's service hands every apply the proposal and the operator; signing records both.
    if (!context?.proposalId || !context.operatorUserId) throw new Error("A job description applies only with its proposal and operator");
    const signed = await deps.bundle.apply({
      workspaceId,
      briefId: briefOf(targetRef),
      versionToken,
      excludedItemKeys: context.selection?.excludedItemKeys ?? [],
      proposalId: context.proposalId,
      accountId: context.accountId,
      operatorUserId: context.operatorUserId,
    });
    if (signed.outcome === "applied") return { outcome: "applied", appliedRef: signed.appliedRef, ...(signed.followUp ? { reason: signed.followUp } : {}) };
    if (signed.outcome === "stale") return { outcome: "stale", reason: signed.reason };
    return { outcome: "failed", reason: signed.reason };
  },
  // Signing moves the brief's version under the agent's lock, so a retry after a signing that took effect comes back stale.
  canRetryAfterInterruptedApply: () => true,
});

type BundleProposals = Pick<CopilotRepositoryPort, "createProposal"> & CopilotPendingProposalLookup;

/** The brief's job description pending in its thread at this version, if Ray proposed it there already. */
export const findPendingOnboardingBundleProposal = (
  proposals: CopilotPendingProposalLookup,
  input: { readonly workspaceId: string; readonly operatorUserId: string; readonly conversationId: string; readonly briefId: string; readonly versionToken: string },
): Promise<CopilotProposal | null> => {
  const { briefId, ...scope } = input;
  return proposals.findPendingProposal({ ...scope, targetType: "onboarding_bundle", targetRef: { briefId } });
};

/**
 * Stores a drafted job description as a proposal on the brief's thread and audits it, for the
 * propose tool and for the post that offers it once the brief stops waiting. A proposal pending
 * there at the same version is handed back instead, so asking again, or a retried offer, drafts no
 * second card. The card's name and sentence are the payload's own, so the card a turn streams is
 * the one a reload shows.
 */
export const createOnboardingBundleProposal = async (
  deps: { readonly proposalRepository: BundleProposals; readonly auditService: CopilotAuditPort },
  scope: { readonly workspaceId: string; readonly accountId: string; readonly operatorUserId: string; readonly conversationId: string; readonly surface: CopilotSurface },
  draft: Extract<CopilotJobDescriptionDraft, { state: "ready" }>,
): Promise<{ readonly proposalId: string; readonly targetType: "onboarding_bundle"; readonly targetLabel: string; readonly summary: string }> => {
  const summary = boundedSummary(draft.payload.summary);
  const proposed = { targetType: "onboarding_bundle", targetLabel: draft.payload.name, summary } as const;
  const pending = await findPendingOnboardingBundleProposal(deps.proposalRepository, { ...scope, briefId: draft.briefId, versionToken: draft.versionToken });
  if (pending) return { proposalId: pending.id, ...proposed };
  const proposal = await deps.proposalRepository.createProposal({
    workspaceId: scope.workspaceId,
    operatorUserId: scope.operatorUserId,
    conversationId: scope.conversationId,
    targetType: "onboarding_bundle",
    targetRef: { briefId: draft.briefId },
    payload: { ...draft.payload, summary },
    versionToken: draft.versionToken,
    evidence: null,
  });
  await recordProposalCreated(deps.auditService, scope, proposal);
  return { proposalId: proposal.id, ...proposed };
};
