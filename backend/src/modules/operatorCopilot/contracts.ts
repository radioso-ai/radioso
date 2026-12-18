import { z, type ZodType } from "zod";
import type { OperatorMcpScope } from "@radioso/operator-mcp-contract";

import type { AccountPermission } from "../account/public.js";
import type { CopilotCardView } from "./messageCards.js";
import type { AgentTool } from "../../shared/agent-runtime/index.js";
import type { OperatorMcpBudgetKind, OperatorMcpInvocationRecord } from "./mcpContracts.js";
import type { OwnerCommitHook } from "../../shared/infra/kysely/types.js";
import type { ReviewedChangeEffect } from "../../shared/domain/reviewedChangeEffect.js";
import type { ReviewedConfirmationRequirement } from "./reviewedOperation.js";

/**
 * The single runtime list of page-context entity types a dashboard surface may report to the
 * copilot. The client's mirror of this list lives in frontend/lib/api-copilot.ts's
 * COPILOT_PAGE_ENTITY_TYPES; there is no shared package between the two runtimes, so
 * backend/tests/unit/operatorCopilot/copilot-contracts.test.ts parses that file's source to keep
 * the two declarations from drifting apart again (the client type once allowed "agent_skill",
 * a value this schema had never accepted). The OpenAPI turn schema also derives from this array
 * rather than repeating its own literal enum, the same discipline copilotProposalTargetTypes below
 * already follows.
 */
export const copilotPageEntityTypes = ["agent", "conversation", "routine", "directive", "document", "evalCase"] as const;

export const copilotPageContextSchema = z.object({
  view: z.enum(["activity", "history", "agent", "documents", "workbench", "quality", "evals", "copilot", "other"]).nullable(),
  agentId: z.string().uuid().nullable(),
  conversationId: z.string().uuid().nullable(),
  selection: z.string().nullable().optional().transform((value) => value === undefined || value === null ? null : value.slice(0, 2_000)),
  entities: z.array(z.object({
    type: z.enum(copilotPageEntityTypes),
    id: z.string().min(1),
    label: z.string().max(120),
    focused: z.boolean(),
  }).strict()).max(30).optional().default([]),
}).strict().superRefine((context, issueContext) => {
  if (context.entities.filter((entity) => entity.focused).length > 3) {
    issueContext.addIssue({ code: z.ZodIssueCode.custom, message: "At most three page-context entities may be focused", path: ["entities"] });
  }
});

/**
 * A click on a card in the thread. The answer is checked against the card type's own schema and
 * settled before the model runs, so a click is never left to the model to interpret; `message` is
 * the label the operator clicked, which the thread shows as the card's receipt.
 */
const copilotCardAnswerSchema = z.object({
  cardId: z.string().uuid(),
  answer: z.record(z.string(), z.unknown()),
}).strict();

export const copilotTurnRequestSchema = z.object({
  conversationId: z.string().uuid().nullable(),
  message: z.string().min(1).max(8000),
  pageContext: copilotPageContextSchema,
  cardAnswer: copilotCardAnswerSchema.optional(),
}).strict().refine((request) => request.cardAnswer === undefined || request.conversationId !== null, {
  message: "A card answer belongs to the conversation that shows the card",
  path: ["conversationId"],
});

export type CopilotPageContext = z.infer<typeof copilotPageContextSchema>;
export interface CopilotToolInvocationContext {
  readonly workspaceId: string;
  readonly accountId: string;
  readonly operatorUserId: string;
  /**
   * Where the turn running this tool came in. Carried on the context because a tool audits its own
   * effects — a drafted proposal is recorded by the tool that drafted it, not by the service — so
   * without it the one act Ray actually performs is the one act nobody can attribute.
   */
  readonly surface: CopilotSurface;
  /** Present for transport-facing catalog calls so entity lookup cannot bypass tool permissions. */
  readonly permissions?: ReadonlySet<string>;
  /**
   * Resolves the operator's entitlement at the instant a descriptor is about to
   * read or act. The turn-start permission set remains useful for catalog
   * discovery, but is never sufficient for a protected descriptor hook.
   */
  readonly currentAuthorization: CopilotCurrentAuthorizationPort;
  /** Internal copilot thread identity; distinct from pageContext.conversationId. */
  readonly copilotConversationId?: string;
  /** This turn's operator message within the copilot thread above; set alongside it. */
  readonly copilotMessageId?: string;
  /** Durable origin for a direct Operator MCP invocation; mutually exclusive with a copilot thread. */
  readonly operatorMcpInvocationId?: string;
  /** Receipt bindings carried only by the authenticated Operator MCP transport. */
  readonly operatorMcpGrantId?: string;
  readonly operatorMcpClientId?: string;
  /**
   * Set only for an accepted 2026-07-28 MRTR retry of the `radioso_approval` URL-mode elicitation
   * (design §6 flow B). A reviewed-execution descriptor may poll for this many milliseconds before
   * answering, so "open URL -> approve" usually resolves without a second elicitation round trip.
   * Absent on every other call, including one from an edge that predates this field.
   */
  readonly awaitApprovalMs?: number;
  readonly pageContext: CopilotPageContext;
}

/** Narrow authorization port: it answers entitlement only and returns no role or customer data. */
export interface CopilotCurrentAuthorizationPort {
  hasAllPermissions(input: {
    readonly workspaceId: string;
    readonly accountId: string;
    readonly operatorUserId: string;
    readonly requiredPermissions: readonly AccountPermission[];
  }): Promise<boolean>;
}

/** Resolves the public workspace key required for dashboard-safe copilot handoffs. */
export interface CopilotWorkspaceRouteKeyResolver {
  resolveWorkspaceKey(workspaceId: string): Promise<string>;
}

export interface CopilotEntityReference {
  readonly type: string;
  readonly id?: string;
  readonly label?: string;
  readonly agentId?: string;
}

export type CopilotEntityDescription<TInput> =
  | CopilotEntityReference
  | {
      readonly kind: "resolved";
      readonly entity: CopilotEntityReference;
      /** The entity-owning descriptor may replace a human name with its stable id. */
      readonly input: TInput;
    }
  | {
      readonly kind: "ambiguous";
      readonly candidates: ReadonlyArray<CopilotEntityReference>;
    }
  | {
      readonly kind: "not_found";
    };

/**
 * Where a copilot call entered the product. Required with no default on every entry point that
 * audits, so a transport added later cannot inherit `dashboard` by omission: "who changed this,
 * and from where" is the first question asked when a configuration change is a surprise, and an
 * event written without the answer can never be reconstructed.
 */
export type CopilotSurface = "dashboard" | "mcp";

/**
 * What a Ray conversation is for. `onboarding` is a thread bound to an open onboarding brief, where
 * Ray interviews the operator about a new assistant with its own prompt section and a narrow tool
 * set; every other conversation is `default`.
 */
export type CopilotMode = "default" | "onboarding";

/** The principal a copilot audit event is attributed to, and the surface it acted through. */
export interface CopilotActor {
  readonly operatorUserId: string;
  readonly surface: CopilotSurface;
}

/** Narrow audit port owned by the copilot consumer. */
export interface CopilotAuditPort {
  record(input: { accountId: string; workspaceId: string; eventType: string; eventStatus: "success" | "failure"; metadata: Record<string, unknown> }): Promise<void>;
}

/**
 * Stamps the actor onto an event's metadata.
 *
 * Deliberately not extra fields on {@link CopilotAuditPort}: the audit service it binds to accepts
 * a wider input type, so extra properties would typecheck at the boundary and then be dropped
 * before the row is written — attribution that compiles and does not exist. Folding into metadata
 * here keeps the one shape the table actually persists.
 */
export const withCopilotActor = (
  actor: CopilotActor,
  metadata: Record<string, unknown>,
): Record<string, unknown> => ({ ...metadata, operatorUserId: actor.operatorUserId, surface: actor.surface });

/**
 * The first-party proposal target types. Every completeness guard over target types derives from
 * this array rather than repeating its own OR-chain or literal enum, so adding a target type cannot
 * silently miss one of those sites again. The guards that read stored or streamed proposals (the
 * repository's row narrowing, the service's tool-output narrowing, `proposal_detail`, the
 * applyable-target list) read the composition-assembled `CopilotProposalTargetTypeSet` instead,
 * whose first-party half is this array and whose rest application modules contribute (see
 * `proposalContribution.ts`). The published OpenAPI enum stays this array: the contract this
 * repository publishes describes this repository's surfaces.
 */
export const copilotProposalTargetTypes = ["directive", "agent", "agent_setting", "routine", "agent_skill", "context_variable", "document", "document_operation", "ingestion_settings", "website_crawl", "workspace_setting", "agent_publication", "agent_greeting", "privacy_setting", "time_zone_setting", "onboarding_bundle"] as const;
export type CopilotProposalTargetType = (typeof copilotProposalTargetTypes)[number];
/**
 * A stored or streamed proposal's target type: a first-party {@link CopilotProposalTargetType}, or
 * one an application module contributed. Which ones a deployment knows is decided at composition,
 * so the type is open here and every reader narrows against the assembled set.
 */
export type CopilotStoredProposalTargetType = string;
/**
 * The permission an operator needs to apply a proposal, by what it changes. Applying is a write to
 * the owning domain, so it has to ask for that domain's permission rather than one permission for
 * everything: gating a document deletion on agent management both blocks the document managers who
 * should be able to apply it and lets an agent manager delete documents they cannot otherwise touch.
 * Every target type appears here, so a new one cannot inherit an unrelated domain's authority by
 * omission.
 */
export const copilotProposalPermissions = {
  directive: { read: ["workspace.agents.read"], manage: ["workspace.agents.manage"] },
  agent: { read: ["workspace.agents.read"], manage: ["workspace.agents.manage"] },
  agent_setting: { read: ["workspace.agents.read"], manage: ["workspace.agents.manage"] },
  routine: { read: ["workspace.agents.read"], manage: ["workspace.agents.manage"] },
  agent_skill: { read: ["workspace.agents.read"], manage: ["workspace.agents.manage"] },
  context_variable: { read: ["workspace.agents.read"], manage: ["workspace.agents.manage"] },
  document: { read: ["workspace.documents.read"], manage: ["workspace.documents.manage"] },
  document_operation: { read: ["workspace.documents.read"], manage: ["workspace.documents.manage"] },
  ingestion_settings: { read: ["workspace.settings.read"], manage: ["workspace.settings.manage"] },
  website_crawl: { read: ["workspace.documents.read"], manage: ["workspace.documents.manage"] },
  workspace_setting: { read: ["workspace.settings.read"], manage: ["workspace.settings.manage"] },
  agent_publication: { read: ["workspace.agents.read"], manage: ["workspace.agents.manage"] },
  agent_greeting: { read: ["workspace.agents.read"], manage: ["workspace.agents.manage"] },
  // A shorter retention window erases conversations, so applying one takes what deleting one takes.
  privacy_setting: { read: ["workspace.settings.read"], manage: ["workspace.settings.manage", "workspace.history.delete"] },
  time_zone_setting: { read: ["workspace.settings.read"], manage: ["workspace.settings.manage"] },
  // Signing writes the agent's drafts and turns the operator's notes into a document, so it takes what both take.
  onboarding_bundle: { read: ["workspace.agents.read"], manage: ["workspace.agents.manage", "workspace.documents.manage"] },
} as const satisfies Record<CopilotProposalTargetType, {
  readonly read: readonly [AccountPermission, ...AccountPermission[]];
  readonly manage: readonly [AccountPermission, ...AccountPermission[]];
}>;

/**
 * How long the sentence a proposal card states may be. Enforced on the composed sentence rather than
 * argued from its parts: a summary is built from a title, a URL, a rationale and whatever else the
 * target needs, and proving every combination of those fits is arithmetic that goes stale the moment
 * one of them changes. Composing then clamping cannot go stale.
 */
export const MAX_COPILOT_PROPOSAL_SUMMARY = 2_000;

export type CopilotProposalStatus = "pending" | "applied" | "dismissed" | "failed" | "stale";

export type CopilotProposalOrigin =
  | { readonly type: "conversation"; readonly conversationId: string }
  | { readonly type: "operator_mcp_invocation"; readonly invocationId: string };

export interface CopilotProposal {
  readonly id: string;
  readonly workspaceId: string;
  readonly operatorUserId: string;
  readonly origin: CopilotProposalOrigin;
  readonly conversationId: string | null;
  readonly operatorMcpInvocationId: string | null;
  readonly messageId: string | null;
  readonly targetType: CopilotStoredProposalTargetType;
  readonly targetRef: unknown;
  readonly payload: unknown;
  readonly versionToken: string;
  /** Replays measured before the draft, or null when the change was proposed unmeasured. */
  readonly evidence: CopilotProposalEvidence | null;
  readonly reviewDigest: string | null;
  readonly reviewSnapshot: unknown;
  readonly expiresAt: Date | null;
  readonly confirmationRequirement?: ReviewedConfirmationRequirement | null;
  readonly changeEffect?: ReviewedChangeEffect | null;
  readonly approvedAt?: Date | null;
  readonly approvedByUserId?: string | null;
  readonly approvalDigest?: string | null;
  readonly executionInvocationId: string | null;
  readonly status: CopilotProposalStatus;
  readonly reason?: string | null;
  readonly appliedRef: unknown;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

type CopilotProposalDraftFields = Omit<
  CopilotProposal,
  "id" | "origin" | "conversationId" | "operatorMcpInvocationId" | "executionInvocationId" | "messageId" | "reviewDigest" | "reviewSnapshot" | "expiresAt" | "confirmationRequirement" | "changeEffect" | "approvedAt" | "approvedByUserId" | "approvalDigest" | "status" | "appliedRef" | "createdAt" | "updatedAt"
>;

type CopilotProposalOriginDraft = (
  | { readonly origin: CopilotProposalOrigin; readonly conversationId?: never }
  | { readonly origin?: never; readonly conversationId: string }
);

export type CopilotProposalDraft = CopilotProposalDraftFields & CopilotProposalOriginDraft & (
  | {
      readonly reviewDigest: string;
      readonly reviewSnapshot: unknown;
      readonly expiresAt: Date;
      readonly confirmationRequirement: ReviewedConfirmationRequirement;
      readonly changeEffect: ReviewedChangeEffect;
    }
  | {
      readonly reviewDigest?: never;
      readonly reviewSnapshot?: never;
      readonly expiresAt?: never;
      readonly confirmationRequirement?: never;
      readonly changeEffect?: never;
    }
);

/**
 * Where an applied proposal's card links to, for a target type the dashboard has no route of its
 * own for. Stored on the proposal payload by the tool that drafted it, so the live card and the
 * reloaded card read the same value.
 */
export interface CopilotProposalPresentation {
  /** What the link names, as in "Open usage alerts". */
  readonly label: string;
  /** A path inside the workspace's dashboard, relative to its root: `/settings?settingsTab=usage`. */
  readonly dashboardPath: string;
}

export interface CopilotProposalCard {
  readonly id: string;
  readonly targetType: CopilotStoredProposalTargetType;
  readonly targetLabel: string;
  readonly summary: string;
  readonly status: CopilotProposalStatus;
  readonly reason?: string | null;
  /** Absent when nothing was measured; the card must not imply a verified change either way. */
  readonly evidence?: CopilotProposalEvidenceSummary;
  /**
   * True only for a proposal that permanently deletes its target (currently
   * propose_directive_removal) rather than updating it. A structural signal the frontend can act
   * on directly - e.g. to state plainly in an Apply confirmation that the change cannot be
   * undone - rather than inferring irreversibility from `summary`'s prose (Finding 1, issue
   * triage next-ray-epic-issue). Absent, not false, when the proposal is an ordinary update.
   */
  readonly removal?: boolean;
  /**
   * True only for a proposal that changes who can reach the agent — enabling the anonymous chat
   * link, enabling the website embed, or widening its allowed origins — rather than what the agent
   * says. The same structural signal as `removal`, for the same reason: reach and wording are
   * different decisions, and an operator must not have to parse `summary`'s prose to tell a
   * launcher-label edit from opening the agent to the public web. Absent, not false, when the
   * proposal changes wording only.
   */
  readonly reach?: boolean;
  /** Present only for a contributed target type; the dashboard links first-party types itself. */
  readonly presentation?: CopilotProposalPresentation;
}

export interface CopilotProposalAdapter {
  readonly targetType: CopilotStoredProposalTargetType;
  /**
   * `payload` is the proposal's stored payload where the caller has one (getProposal always
   * does; a tool minting the very first token for a fresh create does too, once it has drafted
   * one). A create target ref names no row of its own to read a version from, so a create
   * adapter's own implementation uses this to check the one thing that actually determines
   * whether Apply would still succeed — whether the resource it would create already exists —
   * instead of falling back to an unrelated row's timestamp. Adapters whose target always
   * addresses an existing row ignore it.
   */
  readVersionToken(workspaceId: string, targetRef: unknown, payload?: unknown): Promise<string>;
  /** A target-owned, safe identifier projection for external proposal read-back. */
  proposalDetailTargetRef?(targetRef: unknown): Record<string, string | boolean | null>;
  preview(workspaceId: string, targetRef: unknown, payload: unknown): Promise<{ targetLabel: string; current: unknown; proposed: unknown }>;
  applyIfVersionMatches(workspaceId: string, targetRef: unknown, payload: unknown, versionToken: string, context?: CopilotProposalApplyContext): Promise<
    /**
     * `reason` on an applied outcome states what an operator still has to finish. It exists because
     * an apply can succeed at the thing the proposal is named for and still not complete: creating
     * an agent writes the agent, then its settings, then queues its website, and reporting a clean
     * "applied" when one of the later steps failed trades one wrong card for another.
     */
    | { outcome: "applied"; appliedRef: unknown; reason?: string }
    /** `reason` identifies the target field that moved, never its (potentially long) value. */
    | { outcome: "stale"; reason?: string }
    | { outcome: "failed"; reason: string }
  >;
  /**
   * Whether applying this proposal again is safe after an earlier attempt was interrupted — a
   * process that died between the effect and recording it leaves a claim nothing ever resolves,
   * and the claim's TTL exists so an operator is not stuck with a card they can neither apply nor
   * dismiss.
   *
   * Answered by whether this target's version token can tell the two crash windows apart. A token
   * read from the world can: after a successful first attempt the target has moved, so the retry
   * comes back `stale`. A token that is a constant cannot, because a create addresses no stored
   * row — retrying it would ingest a second document or start a second crawl. Absent means
   * retryable, which is right for every adapter whose target always addresses an existing row.
   */
  canRetryAfterInterruptedApply?(targetRef: unknown, payload: unknown): boolean;
  /**
   * Whether the proposal takes these unticked items, asked of its stored payload before it is
   * claimed, so a key the payload does not hold or cannot leave out is refused while the card can
   * still be applied. An adapter without it takes none: the service refuses any non-empty selection
   * for it, so a card that offers no unticking never applies less than it showed.
   */
  acceptsSelection?(payload: unknown, selection: CopilotProposalSelection): boolean;
  /** Required by the reviewed MCP executor before it can retry an expired apply claim. */
  reconcileMcpInterruptedApply?(input: {
    readonly workspaceId: string;
    /** The authenticated actor from the new, still-authorized retry; never inferred from a receipt. */
    readonly accountId: string;
    readonly targetRef: unknown;
    readonly payload: unknown;
    readonly versionToken: string;
    readonly executionInvocationId: string;
    readonly previousAttemptStartedAt: Date;
  }): Promise<CopilotMcpInterruptedApplyReconciliation>;
}

/**
 * Transport facts an owner needs while applying a reviewed proposal. Dashboard applies have no
 * invocation receipt; an MCP apply supplies its execution receipt so an owner can use it as the
 * idempotency key for the mutation it owns. This stays at the adapter boundary: proposal storage
 * never learns domain-specific idempotency rules.
 */
export interface CopilotProposalApplyContext {
  readonly surface: CopilotSurface;
  /** The acting account is part of the owner mutation audit trail, never inferred from a receipt. */
  readonly accountId: string;
  /** Present only while the reviewed MCP executor settles this proposal. */
  readonly executionInvocationId?: string;
  /** The proposal being applied, which an owner may key its mutation by. */
  readonly proposalId?: string;
  /** Exact claim fence; only the reviewed MCP executor that acquired it may settle the receipt. */
  readonly applyClaimedAt?: Date;
  /** The operator applying it. */
  readonly operatorUserId?: string;
  /** The items the operator unticked; only an adapter that accepts a selection is ever handed one. */
  readonly selection?: CopilotProposalSelection;
}

/** The items an operator unticked on a proposal card before applying it, by the keys its payload names. */
export interface CopilotProposalSelection {
  readonly excludedItemKeys: readonly string[];
}

/** The most items one apply can untick. */
export const MAX_COPILOT_PROPOSAL_EXCLUDED_ITEMS = 20;

/** Composition supplies receipt settlement; owners receive only its transaction callback. */
export interface CopilotReviewedReceiptPort {
  commitHook<TCommitted>(input: {
    readonly proposalId: string;
    readonly executionInvocationId: string;
    readonly workspaceId: string;
    readonly operatorUserId: string;
    readonly claimedAt: Date;
    readonly toAppliedRef: (committed: TCommitted) => unknown;
  }): OwnerCommitHook<TCommitted>;
}

/**
 * An owner answers an interrupted MCP apply from its own durable effect record. `unknown` is
 * deliberately terminal: reapplying after a lost response is only safe when the owner can prove
 * the first effect did not happen.
 */
export type CopilotMcpInterruptedApplyReconciliation =
  | { readonly outcome: "applied"; readonly appliedRef: unknown; readonly reason?: string }
  | { readonly outcome: "not_applied" }
  | { readonly outcome: "unknown"; readonly reason: string };

export interface CopilotDirectiveProposalAdapter extends CopilotProposalAdapter {
  readonly targetType: "directive";
  draft(workspaceId: string, targetRef: unknown, input: unknown): Promise<{ payload: unknown; targetLabel: string; summary: string; versionToken: string }>;
}

/** One routine diagnostic or advisory as a copilot surface reports it. */
interface CopilotRoutineFinding { readonly code: string; readonly location: string; readonly message: string }

export interface CopilotRoutineProposalDraft {
  readonly payload: unknown;
  readonly targetLabel: string;
  readonly summary: string;
  /** Structural problems the proposed routine still carries. Empty when it validates cleanly. */
  readonly diagnostics: ReadonlyArray<CopilotRoutineFinding>;
  /** Non-blocking findings, such as a notifying ending with no reply-to. Never affect validity. */
  readonly advisories: ReadonlyArray<CopilotRoutineFinding>;
}

export interface CopilotRoutineProposalAdapter extends CopilotProposalAdapter {
  readonly targetType: "routine";
  draft(workspaceId: string, targetRef: unknown, intent: string): Promise<CopilotRoutineProposalDraft>;
  /**
   * Field edits addressed by stable id. Rejects an edit the routine cannot take — an id it does
   * not have, or a change that would introduce a validation diagnostic it does not already carry
   * — so an unusable draft never reaches an operator.
   */
  draftEdit(workspaceId: string, targetRef: unknown, changes: unknown, rationale?: string): Promise<CopilotRoutineProposalDraft>;
}

export interface CopilotAgentSettingProposalAdapter extends CopilotProposalAdapter {
  readonly targetType: "agent_setting";
  /**
   * The version token is returned from the same read that normalizes the payload (not a
   * follow-up `readVersionToken` call): a partial patch is expanded against current state here,
   * so a second, later read could pair an expansion built from stale state with a fresher token
   * and let a concurrent edit slip past the apply-time version check undetected.
   */
  validatePayload(workspaceId: string, targetRef: unknown, payload: unknown): Promise<{ targetRef: unknown; payload: unknown; versionToken: string }>;
}

/** A skill config is supplied by Ray from settings it read, not drafted from prose. */
export interface CopilotAgentSkillProposalAdapter extends CopilotProposalAdapter {
  readonly targetType: "agent_skill";
  /** See {@link CopilotAgentSettingProposalAdapter.validatePayload} for why the token travels with the payload. */
  validatePayload(workspaceId: string, targetRef: unknown, payload: unknown): Promise<{ targetRef: unknown; payload: unknown; versionToken: string }>;
}

/**
 * A context variable proposal is supplied by Ray from a definition and/or an agent enablement it
 * already read, not drafted from prose — the same reason agent_skill validates rather than drafts.
 */
export interface CopilotContextVariableProposalAdapter extends CopilotProposalAdapter {
  readonly targetType: "context_variable";
  /** See {@link CopilotAgentSettingProposalAdapter.validatePayload} for why the token travels with the payload. */
  validatePayload(workspaceId: string, targetRef: unknown, payload: unknown): Promise<{ targetRef: unknown; payload: unknown; versionToken: string }>;
}

/**
 * A document change is supplied by Ray from a document it read the status and metadata of, never
 * drafted from prose, so validation happens entirely in `validatePayload`.
 */
export interface CopilotDocumentProposalAdapter extends CopilotProposalAdapter {
  readonly targetType: "document";
  /** See {@link CopilotAgentSettingProposalAdapter.validatePayload} for why the token travels with the payload. */
  validatePayload(workspaceId: string, targetRef: unknown, payload: unknown): Promise<{ targetRef: unknown; payload: unknown; versionToken: string }>;
}

/**
 * An ingestion settings change is supplied by Ray from settings it read, and the write replaces
 * every field at once, so `validatePayload` merges it against the stored row.
 */
export interface CopilotIngestionSettingsProposalAdapter extends CopilotProposalAdapter {
  readonly targetType: "ingestion_settings";
  /** See {@link CopilotAgentSettingProposalAdapter.validatePayload} for why the token travels with the payload. */
  validatePayload(workspaceId: string, targetRef: unknown, payload: unknown): Promise<{ targetRef: unknown; payload: unknown; versionToken: string }>;
}

/**
 * A workspace settings change is supplied by Ray from settings it read, and the apply replaces the
 * assistant and channel sections together, so `validatePayload` merges it against the stored
 * surface and decides there whether the merge changes reach.
 */
export interface CopilotWorkspaceSettingProposalAdapter extends CopilotProposalAdapter {
  readonly targetType: "workspace_setting";
  /** See {@link CopilotAgentSettingProposalAdapter.validatePayload} for why the token travels with the payload. */
  validatePayload(workspaceId: string, targetRef: unknown, payload: unknown): Promise<{ targetRef: unknown; payload: unknown; versionToken: string }>;
}

/**
 * The workspace's time zone, supplied by Ray from settings it read. `validatePayload` checks the
 * zone against the runtime's IANA zone data and the stored zone it replaces.
 */
export interface CopilotTimeZoneSettingProposalAdapter extends CopilotProposalAdapter {
  readonly targetType: "time_zone_setting";
  /** See {@link CopilotAgentSettingProposalAdapter.validatePayload} for why the token travels with the payload. */
  validatePayload(workspaceId: string, targetRef: unknown, payload: unknown): Promise<{ targetRef: unknown; payload: unknown; versionToken: string }>;
}

/**
 * A privacy settings change, such as the conversation retention window, is supplied by Ray from
 * settings it read. `validatePayload` merges it against the stored settings and states whether the
 * change lets the retention sweep erase conversations sooner.
 */
export interface CopilotPrivacySettingProposalAdapter extends CopilotProposalAdapter {
  readonly targetType: "privacy_setting";
  /** See {@link CopilotAgentSettingProposalAdapter.validatePayload} for why the token travels with the payload. */
  validatePayload(workspaceId: string, targetRef: unknown, payload: unknown): Promise<{ targetRef: unknown; payload: unknown; versionToken: string }>;
}

/**
 * An agent proposal is supplied by Ray from a website it analyzed or an operator described. Applying
 * it creates an agent and queues its website, so like a crawl it addresses no stored row and cannot
 * go stale - and like a crawl it must never be retried after an interrupted apply.
 */
export interface CopilotAgentProposalAdapter extends CopilotProposalAdapter {
  readonly targetType: "agent";
  /** See {@link CopilotAgentSettingProposalAdapter.validatePayload} for why the token travels with the payload. */
  validatePayload(workspaceId: string, targetRef: unknown, payload: unknown): Promise<{ targetRef: unknown; payload: unknown; versionToken: string }>;
}

/**
 * A greeting proposal is supplied by Ray from exact content it composed, not drafted from prose.
 * Its target is the agent's draft snapshot, not a live setting: unlike `agent_setting`, applying
 * this never touches the live `agents` row (spec 1150 F3/F8 — Off stays a live kill switch; exact
 * content and its enabled flag live only in the draft/candidate/published snapshot until Review &
 * Publish). Reusing `agent_setting` would either break that boundary or make one generic adapter
 * carry a field it does not own; reusing `directive` would put a different domain's row shape
 * behind directive's target ref. Addresses no field `directive` or `agent_setting` already cover.
 */
export interface CopilotAgentGreetingProposalAdapter extends CopilotProposalAdapter {
  readonly targetType: "agent_greeting";
  /** See {@link CopilotAgentSettingProposalAdapter.validatePayload} for why the token travels with the payload. */
  validatePayload(workspaceId: string, targetRef: unknown, payload: unknown): Promise<{ targetRef: unknown; payload: unknown; versionToken: string }>;
}

/**
 * A crawl proposal is supplied by Ray from a URL an operator named or a source it read. Applying it
 * starts a job rather than changing a stored row, so nothing about it can go stale.
 */
export interface CopilotWebsiteCrawlProposalAdapter extends CopilotProposalAdapter {
  readonly targetType: "website_crawl";
  /** See {@link CopilotAgentSettingProposalAdapter.validatePayload} for why the token travels with the payload. */
  validatePayload(workspaceId: string, targetRef: unknown, payload: unknown): Promise<{ targetRef: unknown; payload: unknown; versionToken: string }>;
}

/** Publication is a reviewed candidate write with the same normalized-payload contract as other supplied proposals. */
export interface CopilotAgentPublicationProposalAdapter extends CopilotProposalAdapter {
  readonly targetType: "agent_publication";
  validatePayload(workspaceId: string, targetRef: unknown, payload: unknown): Promise<{ targetRef: unknown; payload: unknown; versionToken: string }>;
}

export interface CopilotDocumentOperationProposalAdapter extends CopilotProposalAdapter {
  readonly targetType: "document_operation";
}

/**
 * The job description of an onboarding brief, signed as one approval. The brief drafts it and
 * signs it; the adapter reads its token through the brief and takes the items the operator
 * unticked, each one an item the payload marks excludable.
 */
export interface CopilotOnboardingBundleProposalAdapter extends CopilotProposalAdapter {
  readonly targetType: "onboarding_bundle";
}

/**
 * Every adapter a tool factory may be handed, discriminated by `targetType`. One declaration so a
 * new target type reaches every proposal tool at once instead of being added to each one by hand.
 */
export type CopilotAnyProposalAdapter =
  | CopilotDirectiveProposalAdapter
  | CopilotAgentProposalAdapter
  | CopilotAgentSettingProposalAdapter
  | CopilotRoutineProposalAdapter
  | CopilotAgentSkillProposalAdapter
  | CopilotContextVariableProposalAdapter
  | CopilotDocumentProposalAdapter
  | CopilotDocumentOperationProposalAdapter
  | CopilotIngestionSettingsProposalAdapter
  | CopilotWebsiteCrawlProposalAdapter
  | CopilotWorkspaceSettingProposalAdapter
  | CopilotAgentPublicationProposalAdapter
  | CopilotAgentGreetingProposalAdapter
  | CopilotPrivacySettingProposalAdapter
  | CopilotTimeZoneSettingProposalAdapter
  | CopilotOnboardingBundleProposalAdapter;

export type CopilotProposalAdapterRegistry = ReadonlyArray<CopilotAnyProposalAdapter>;

export type CopilotMcpInvocationReconciliation<TOutput> =
  | { readonly status: "recovered" | "unconfirmed"; readonly output: TOutput }
  | { readonly status: "in_progress" | "retry_prepare" | "conflict" };

/** Narrow persistence boundary used only by descriptor-owned MCP proposal recovery. */
export interface CopilotMcpProposalRecoveryPort {
  recoverOperatorMcpProposal(input: {
    readonly invocationId: string;
    readonly grantId: string;
    readonly workspaceId: string;
    readonly operatorUserId: string;
    readonly operationId: string;
    readonly descriptorName: string;
    readonly inputDigest: string;
    readonly staleBefore: Date;
    readonly now: Date;
  }): Promise<
    | { readonly status: "recovered"; readonly proposal: CopilotProposal }
    | { readonly status: "in_progress" | "retry_prepare" | "conflict" }
  >;
}

/**
 * What a tool that records the operator's words returns on a turn that answers a card. A completed
 * result, not a refusal: the operator's answer did land, through the card, so the call reads as done.
 */
export const copilotAlreadyRecordedSchema = z.object({ alreadyRecorded: z.literal(true) }).strict();
export const COPILOT_ALREADY_RECORDED: z.infer<typeof copilotAlreadyRecordedSchema> = { alreadyRecorded: true };

export interface CopilotToolDescriptor<TInput = unknown, TOutput = unknown> {
  readonly name: string;
  readonly shape: CopilotToolShape;
  /**
   * How much of a turn's verification budget one call spends, counted in replayed turns. `0` for a
   * tool that commands no synchronous model work.
   *
   * Required rather than optional, and separate from {@link shape}, because those are the two ways
   * this has already gone wrong. Shape answers what a tool changes; it does not answer what a tool
   * costs, and inferring cost from it left `run_eval_suite` — an `act`, because it moves a case's
   * stored verdict — spending five replays a call against no budget at all. An optional field would
   * fail the same way by omission, so every descriptor states a number and a reviewer can see a
   * wrong one.
   *
   * Takes the arguments because cost can depend on them: `run_eval_suite` costs one per case asked
   * for, not one per call. Declared as a method rather than a function-typed property so a
   * descriptor narrowed to its own input type stays assignable to the catalog's, the same way
   * {@link describeEntity} does.
   */
  verificationCost(input: TInput): number;
  /**
   * Which operator MCP per-minute ceiling {@link verificationCost} is charged against. Omitted
   * means the shared `verification` budget every other probe or propose descriptor draws from.
   * Test Chat's `send_test_chat_message` is the one exception: its turns are private, suppress
   * skill effects, and are already metered as answers against the plan quota, so it draws from
   * its own, larger `test_chat` ceiling instead of stalling a normal multi-turn routine test
   * against the same six-per-minute budget every read/probe tool shares. Has no effect outside
   * the operator MCP surface -- Ray's own per-turn probe budget still meters every descriptor
   * the same way, by {@link verificationCost} alone.
   */
  readonly operatorMcpBudgetKind?: OperatorMcpBudgetKind;
  readonly uiLabel: string;
  readonly description: string;
  readonly inputSchema: ZodType<TInput>;
  readonly outputSchema: ZodType<TOutput>;
  /** Every permission is required; descriptors use all-of semantics. */
  /** Empty only for descriptors whose stored target determines the permission at invocation: proposal_detail and the generic reviewed-flow tools. */
  readonly requiredPermissions: readonly AccountPermission[];
  /**
   * Production catalog assembly attaches a reviewed declaration here. Factories
   * intentionally stay unaware of the HTTP registry and owner-port registry.
   */
  readonly capabilityProvenance?: CopilotCapabilityProvenance;
  readonly contributingModule: string;
  /** Reviewed transport disposition attached during production catalog assembly. */
  readonly mcpDisposition?: CopilotMcpDisposition;
  /** Omitted means every copilot surface; reviewed receipts are MCP-only. */
  readonly surfaces?: readonly CopilotSurface[];
  /**
   * The modes whose turns get this tool. Omitted means the default mode only, the opposite of
   * `surfaces`: a tool reaches an operator being onboarded only once someone has decided it should.
   */
  readonly modes?: readonly CopilotMode[];
  /**
   * The call is the turn's last tool use once it does its work: Ray's next step is offered no
   * tools, so it writes the reply. A refusal does not end it, so Ray can still recover.
   */
  readonly endsToolUse?: true;
  /**
   * The tool records what the operator's message says: an answer, a site, pasted text. On a turn
   * that answers a card a call records nothing and completes with {@link COPILOT_ALREADY_RECORDED},
   * so its output must admit that result: the card's answer is recorded before the model runs, and
   * the message is only the card's label. It stays offered, so the model calls it rather than
   * writing the call as text.
   */
  readonly recordsOperatorWords?: boolean;
  /** Default dashboard handoff for this tool's collection or owning subject. */
  readonly dashboardSubject: CopilotEntityReference;
  createTool(context: CopilotToolInvocationContext): AgentTool<TInput, TOutput>;
  describeEntity?(input: TInput, context?: CopilotToolInvocationContext): CopilotEntityDescription<TInput> | null | Promise<CopilotEntityDescription<TInput> | null>;
  /** Lets a result refine the declared dashboard handoff without coupling catalog enrichment to its shape. */
  describeOutputEntity?(output: TOutput): CopilotEntityReference | null;
  /** Optional last-mile sanitizer for the successful result after its dashboard link is attached. */
  finalizeEnrichedOutput?(output: Record<string, unknown>): Record<string, unknown>;
  /**
   * Answers a replay of an earlier invocation from the durable state that invocation left, such as
   * a committed proposal or a reviewed execution's receipt, or by repeating an owner call that is
   * safe to repeat. `recovered` settles the earlier invocation, so it carries only a durable
   * outcome. `unconfirmed` answers the retry with an outcome the owner could not confirm and leaves
   * the earlier invocation unsettled. `in_progress` defers the retry while the earlier attempt may
   * still be running.
   */
  reconcileMcpInvocation?(input: {
    readonly invocation: OperatorMcpInvocationRecord;
    /** The fresh request's schema-validated arguments. Their digest was matched to `invocation`. */
    readonly arguments: TInput;
    readonly context: CopilotToolInvocationContext;
    readonly staleBefore: Date;
    readonly now: Date;
    /** The retry's own execution deadline; a descriptor that waits on `context.awaitApprovalMs` bounds it by this too. */
    readonly signal?: AbortSignal;
  }): Promise<CopilotMcpInvocationReconciliation<TOutput>>;
}

export type CopilotMcpDisposition =
  | {
      readonly status: "eligible";
      readonly inputStrategy: "explicit";
      readonly scope: OperatorMcpScope;
      readonly retry: {
        readonly effect: "none" | "proposal" | "act";
        readonly idempotent: boolean;
        /**
         * Where a call's replay key comes from (see `replayKeyFor` in `operatorMcpDisposition.ts`,
         * the single place that turns this into the key `mcpApplicationService` prepares under).
         * `client`: only an operation id the MCP client sends keys the call; without one the call
         * runs unkeyed. `input`: the call is always keyed by its input digest, even when the client
         * also sends an operation id -- that id is ignored, never merged with or preferred over the
         * digest. Reserved for an act whose owner binds the first attempt's receipt and can only
         * recover through it, so one logical retry must never be allowed to split across two
         * receipts by arriving with and without a client id; a call its owner already answers
         * idempotently gains nothing from it.
         */
        readonly operationIdentity: "client" | "input";
      };
    }
  | {
      readonly status: "excluded";
      readonly reason: string;
    };

export interface CopilotRayOnlyDisposition {
  readonly reason: string;
}

/**
 * A descriptor represents ordinary public operations, a registered owning
 * application primitive, or reviewed Ray-only orchestration. Compositions may
 * name both their ordinary backing and the additional Ray-specific behavior.
 */
export interface CopilotCapabilityProvenance {
  readonly backingOperationIds?: readonly [string, ...string[]];
  readonly applicationPrimitiveIds?: readonly [string, ...string[]];
  readonly rayOnly?: CopilotRayOnlyDisposition;
  /**
   * The stored target determines the permission. The descriptor starts without a static
   * permission so a document-only reader is not incorrectly gated on agent read; its owner
   * checks the target's policy before projecting anything.
   */
  readonly targetAwareAuthorization?: true;
}

/**
 * The write and cost semantics of a catalog tool. This remains independent of
 * any transport so future MCP administration can consume the same taxonomy.
 */
export type CopilotToolShape =
  /** No state change and no meaningful compute cost. */
  | "read"
  /**
   * Changes no operator-managed configuration, but spends real compute budget and leaves a record
   * of the run. Neither safe to auto-run nor safe to retry.
   */
  | "probe"
  /** Persists a reversible, idempotent change that is not customer-visible. */
  | "act"
  /** Drafts an operator-confirmed change to live agent or workspace behavior. */
  | "propose";

export type CopilotSseEvent =
  | { readonly event: "conversation"; readonly data: { conversationId: string; turnId: string } }
  | { readonly event: "activity"; readonly data: { toolCallId: string; tool: string; stage: "started" | "completed" | "failed"; entity?: CopilotEntityReference } }
  | { readonly event: "chunk"; readonly data: { text: string } }
  | { readonly event: "proposal"; readonly data: { proposalId: string; targetType: CopilotStoredProposalTargetType; targetLabel: string; summary: string; evidence?: CopilotProposalEvidenceSummary; removal?: boolean; reach?: boolean; presentation?: CopilotProposalPresentation } }
  | { readonly event: "card"; readonly data: CopilotCardView }
  | { readonly event: "outcome"; readonly data: { status: CopilotTurnOutcome } }
  | { readonly event: "done"; readonly data: Record<string, never> };

export type CopilotTurnOutcome = "completed" | "budget_exhausted" | "failed";

/** One case a proposal was measured against, as the operator reviews it. */
export interface CopilotProposalEvidenceCase {
  readonly caseId: string;
  readonly caseName: string;
  readonly runId: string;
  /** The case's recorded verdict before the replay. */
  readonly before: "pending" | "passing" | "failing" | "error";
  /** What the proposed configuration produced. */
  readonly after: "pass" | "fail" | "error" | "recorded";
  /** True when the agent moved after this replay, so the measurement describes an older agent. */
  readonly stale: boolean;
}

export interface CopilotProposalEvidence {
  readonly cases: ReadonlyArray<CopilotProposalEvidenceCase>;
}

/**
 * What the card states without expanding. Regressions are counted, not hidden: a change that
 * fixes two cases and breaks one is the review the operator is equipped to make.
 */
export interface CopilotProposalEvidenceSummary {
  readonly total: number;
  readonly improved: number;
  readonly regressed: number;
  readonly unchanged: number;
  readonly stale: number;
}
