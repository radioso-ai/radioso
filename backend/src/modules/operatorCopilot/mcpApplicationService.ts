import {
  describeOperatorMcpRejection,
  digestOperatorMcpCall,
  digestOperatorMcpInput,
  createOperatorMcpProof,
  OPERATOR_MCP_EXECUTION_TIMEOUT_MS,
  sha256Digest,
  verifyOperatorMcpProof,
  type OperatorAdmissionRequest,
  type OperatorAdmissionResponse,
  type OperatorCatalogResponse,
  type OperatorInvocationRequest,
  type OperatorInvocationResponse,
  type OperatorMcpProof,
  type OperatorMcpScope,
} from "@radioso/operator-mcp-contract";

import {
  OperatorMcpAccessError,
  type OperatorMcpCredentialValidationService,
  type OperatorMcpPrincipal,
} from "../operatorMcpAuthorization/public.js";
import type { AuditPort } from "../audit/contracts/index.js";
import type { CopilotCurrentAuthorizationPort, CopilotToolInvocationContext } from "./contracts.js";
import { OperatorMcpCatalogError, OperatorMcpCatalogService } from "./mcpCatalog.js";
import type { OperatorMcpBudgetKind, OperatorMcpBudgetRetry, OperatorMcpInvocationRecord, OperatorMcpInvocationRepositoryPort } from "./mcpContracts.js";
import { AppError } from "../../shared/domain/errors.js";
import { toolRejectionDetail, type OperatorMcpRejectionDetail } from "./invalidArgumentDetails.js";
import { REVIEWED_APPROVAL_ACCEPT_WAIT_MS } from "./reviewedOperation.js";
import { refusalMayPinKey, replayKeyFor } from "./operatorMcpDisposition.js";
import { OPERATOR_MCP_MAX_RESULT_BYTES } from "./payloadCompaction.js";

const PROOF_TTL_MS = 15_000;
const PROPOSAL_RECOVERY_LEASE_MS = 120_000;
const MAX_PREPARE_ATTEMPTS = 2;

type CredentialValidation = Pick<OperatorMcpCredentialValidationService, "validate" | "revalidateCredential">;

export class OperatorMcpApplicationError extends Error {
  constructor(readonly code:
    | "invalid_admission" | "insufficient_scope" | "invalid_proof" | "proof_replay"
    | "unknown_tool" | "invalid_arguments" | "missing_configuration" | "operation_conflict" | "budget_exhausted" | "result_too_large" | "invalid_result",
  readonly requiredScope?: OperatorMcpScope,
  /** Rejected argument paths, so a caller can correct the call instead of guessing. */
  readonly details?: readonly OperatorMcpRejectionDetail[],
  /** Set only for `budget_exhausted`, so the route can answer with `Retry-After` instead of leaving the caller to guess. */
  readonly retry?: OperatorMcpBudgetRetry) {
    super(code);
  }
}

const exactScopes = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

const authorityMatches = (expected: OperatorMcpPrincipal, current: OperatorMcpPrincipal): boolean =>
  expected.credentialId === current.credentialId
  && expected.credentialEpoch === current.credentialEpoch
  && expected.grantId === current.grantId
  && expected.grantVersion === current.grantVersion
  && expected.accountId === current.accountId
  && expected.workspaceId === current.workspaceId
  && expected.userId === current.userId
  && expected.clientId === current.clientId
  && expected.clientVersion === current.clientVersion
  && expected.clientMetadataSnapshotId === current.clientMetadataSnapshotId
  && expected.resource === current.resource
  && exactScopes(expected.currentToolScopes, current.currentToolScopes)
  && expected.currentOfflineAccess === current.currentOfflineAccess;

const proofMatchesPrincipal = (proof: OperatorMcpProof, principal: OperatorMcpPrincipal): boolean => authorityMatches({
  ...principal,
  credentialId: proof.credentialId,
  credentialEpoch: proof.credentialEpoch,
  grantId: proof.grantId,
  grantVersion: proof.grantVersion,
  accountId: proof.accountId,
  workspaceId: proof.workspaceId,
  userId: proof.userId,
  clientId: proof.clientId,
  clientVersion: proof.clientVersion,
  clientMetadataSnapshotId: proof.clientMetadataSnapshotId,
  resource: proof.resource,
  currentToolScopes: proof.issuedToolScopes,
  currentOfflineAccess: proof.issuedOfflineAccess,
}, principal);

const contextFor = (
  principal: OperatorMcpPrincipal,
  invocationId: string,
  currentAuthorization: CopilotCurrentAuthorizationPort,
  awaitApprovalMs?: number,
): CopilotToolInvocationContext => ({
  workspaceId: principal.workspaceId,
  accountId: principal.accountId,
  operatorUserId: principal.userId,
  surface: "mcp",
  permissions: undefined,
  currentAuthorization,
  operatorMcpInvocationId: invocationId,
  operatorMcpGrantId: principal.grantId,
  operatorMcpClientId: principal.clientRecordId,
  pageContext: { view: null, agentId: null, conversationId: null, selection: null, entities: [] },
  ...(awaitApprovalMs === undefined ? {} : { awaitApprovalMs }),
});

/**
 * Only an accepted retry ("the person agreed to open the URL") is worth a bounded wait; a decline
 * or cancel means the person did not even open the approval page, so waiting would only add
 * latency to an answer that is not going to change.
 */
const awaitApprovalMsFor = (approvalResponse: OperatorInvocationRequest["approvalResponse"]): number | undefined =>
  approvalResponse?.action === "accept" ? REVIEWED_APPROVAL_ACCEPT_WAIT_MS : undefined;

/**
 * A retry took this request's receipt over to reconcile it: the receipt now runs under that
 * retry's attempt, and the outcome this request just tried to record did not land.
 */
const takenOverFrom = (receipt: OperatorMcpInvocationRecord | null | undefined, invocationId: string): boolean =>
  Boolean(receipt?.attemptInvocationId) && receipt?.attemptInvocationId !== invocationId;

const resultReference = (output: unknown, preferProposalId: boolean): string | null => {
  if (!output || typeof output !== "object" || Array.isArray(output)) return null;
  const record = output as Record<string, unknown>;
  // Proposal preparation historically hands the dashboard link back to its caller. A reviewed
  // act instead needs the durable proposal id for a later receipt-bound reconciliation.
  const keys = preferProposalId ? ["proposalId", "dashboardUrl"] : ["dashboardUrl", "proposalId"] as const;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.length > 0 && value.length <= 256) return value;
  }
  return null;
};

/**
 * Protocol error text, not conversational assistant copy: it is the tool-error message a caller's
 * MCP client sees for a call it cannot yet act on, never an LLM-authored answer.
 */
const IN_PROGRESS_REPLAY_MESSAGE = "An earlier attempt at this call is still running. Retry the same call in a moment.";
const NOT_RETAINED_REPLAY_MESSAGE = "This call already ran and its result is not retained. Retry with a new operation id.";

/**
 * An in-progress replay must never look like a completed call with nothing in it: `isError` plus
 * this text is what lets a caller on either protocol version (the legacy translation forwards both
 * verbatim) tell "still running" apart from "done, no result."
 */
const inProgressReplayResponse = (): OperatorInvocationResponse => ({
  content: [{ type: "text", text: IN_PROGRESS_REPLAY_MESSAGE }],
  isError: true,
  safeOutcomeCode: "in_progress",
});

/**
 * A terminal replay this descriptor cannot reconstruct a result for -- a domain refusal, a
 * completed non-idempotent probe, or a completed/failed attempt with no recovery hook to answer
 * from. Answering with the stored outcome code and an actionable error, instead of a bare empty
 * `content: []`, is what lets a caller distinguish "already ran, nothing to show" from a silent
 * empty success.
 */
const notRetainedReplayResponse = (invocation: OperatorMcpInvocationRecord): OperatorInvocationResponse => ({
  content: [{ type: "text", text: NOT_RETAINED_REPLAY_MESSAGE }],
  isError: true,
  safeOutcomeCode: invocation.safeOutcomeCode ?? "failed",
  ...(invocation.resultReference ? { resultReference: invocation.resultReference } : {}),
});

// Statuses a tool's own domain rejection can carry that are the caller's mistake to correct:
// 400 bad input, 404 an id addressing nothing this credential can reach, 409 a collision with
// current workspace state (e.g. naming a context variable that already exists). A 422 is only
// caller-correctable when its stable domain code says so: other 422s can be authoring/model
// failures and must remain visible as outages rather than directing the caller to alter input.
const CALLER_REJECTION_STATUSES = new Set([400, 404, 409]);
const CALLER_REJECTION_422_CODES = new Set(["revision_invalid"]);
// A 409 that names one of these settles on its own once a concurrent operation finishes: the
// caller made no mistake, so an identical retry is the correct next call, not a rewritten one.
// invalid_arguments would tell it to change input that was never wrong; operation_conflict is the
// same retryable shape the MCP receipt/replay machinery below already answers with.
const RETRYABLE_CONFLICT_CODES = new Set(["test_turn_in_progress"]);

const toApplicationError = (rawError: unknown): unknown => {
  if (!(rawError instanceof AppError)) return rawError;
  if (rawError.code === "retrieval_not_configured") return new OperatorMcpApplicationError("missing_configuration");
  if (rawError.statusCode === 409 && RETRYABLE_CONFLICT_CODES.has(rawError.code)) {
    return new OperatorMcpApplicationError("operation_conflict", undefined, toolRejectionDetail(rawError.message));
  }
  if (CALLER_REJECTION_STATUSES.has(rawError.statusCode)
    || (rawError.statusCode === 422 && CALLER_REJECTION_422_CODES.has(rawError.code))) {
    // The tool's own rejection sentence is the only account of what was wrong with the call;
    // without it the caller reads the bare code and has to guess again.
    const diagnostics = rawError.details && typeof rawError.details === "object" && !Array.isArray(rawError.details)
      ? (rawError.details as { diagnostics?: unknown }).diagnostics
      : undefined;
    const legacyMessage = rawError.statusCode === 422 && rawError.code === "revision_invalid"
      ? "The requested revision cannot be served. Use the diagnostic code and location to correct it."
      : rawError.message;
    return new OperatorMcpApplicationError("invalid_arguments", undefined, toolRejectionDetail(legacyMessage, diagnostics));
  }
  return rawError;
};

export class OperatorMcpApplicationService {
  constructor(private readonly dependencies: {
    credentialValidation: CredentialValidation;
    invocations: OperatorMcpInvocationRepositoryPort;
    catalog: OperatorMcpCatalogService;
    currentAuthorization: CopilotCurrentAuthorizationPort;
    audit?: Pick<AuditPort, "record">;
    secret: string;
    receiptRetentionDays?: number;
    now?: () => Date;
  }) {}

  private now(): Date { return this.dependencies.now?.() ?? new Date(); }

  private currentAuthorizationFor(principal: OperatorMcpPrincipal): CopilotCurrentAuthorizationPort {
    return {
      hasAllPermissions: async (input) => {
        try {
          const current = await this.dependencies.credentialValidation.revalidateCredential({
            credentialId: principal.credentialId,
            resource: principal.resource,
            now: this.now(),
          });
          return authorityMatches(principal, current)
            && await this.dependencies.currentAuthorization.hasAllPermissions(input);
        } catch {
          return false;
        }
      },
    };
  }

  private async audit(input: {
    principal: OperatorMcpPrincipal;
    invocationId: string;
    method: OperatorMcpProof["method"];
    descriptorName: string | null;
    capabilityShape: "read" | "probe" | "act" | "propose" | null;
    eventStatus: "success" | "failure";
    outcome: string;
    reason: string;
    /** Only set on a `budget_exhausted` refusal, so a rejection is filterable by which ceiling it hit without decoding it from `descriptorName`. */
    budgetKind?: OperatorMcpBudgetKind;
  }): Promise<void> {
    await this.dependencies.audit?.record({
      accountId: input.principal.accountId,
      workspaceId: input.principal.workspaceId,
      eventType: "operator_mcp.invocation",
      eventStatus: input.eventStatus,
      metadata: {
        userId: input.principal.userId,
        clientId: input.principal.clientRecordId,
        grantId: input.principal.grantId,
        invocationId: input.invocationId,
        callingSurface: "operator_mcp",
        method: input.method,
        descriptorName: input.descriptorName,
        capabilityShape: input.capabilityShape,
        outcome: input.outcome,
        reason: input.reason,
        ...(input.budgetKind ? { budgetKind: input.budgetKind } : {}),
      },
    }).catch(() => undefined);
  }

  /** Closes the current receipt as a replay and reports the earlier attempt as still running. */
  private async recordInProgressReplay(input: {
    principal: OperatorMcpPrincipal;
    invocationId: string;
    descriptorName: string;
    capabilityShape: "read" | "probe" | "act" | "propose" | null;
  }): Promise<void> {
    await this.dependencies.invocations.recordOutcome({
      invocationId: input.invocationId, status: "completed", safeOutcomeCode: "replayed", now: this.now(),
    });
    await this.audit({
      principal: input.principal, invocationId: input.invocationId, method: "tools/call", descriptorName: input.descriptorName,
      capabilityShape: input.capabilityShape, eventStatus: "success", outcome: "replayed", reason: "operation_in_progress",
    });
  }

  /**
   * Closes the current receipt as a replay of a terminal attempt this descriptor cannot reconstruct
   * a result for. `operation_not_retained` is its own audit reason -- distinct from the ordinary
   * `operation_replay` a fully-reconstructed rejection replay still reports -- so a support reviewer
   * can tell "we told the caller their call already ran with nothing to show" apart from a plain
   * repeated answer.
   */
  private async recordNotRetainedReplay(input: {
    principal: OperatorMcpPrincipal;
    invocationId: string;
    descriptorName: string;
    capabilityShape: "read" | "probe" | "act" | "propose" | null;
    replayed: OperatorMcpInvocationRecord;
  }): Promise<void> {
    await this.dependencies.invocations.recordOutcome({
      invocationId: input.invocationId,
      status: "completed",
      safeOutcomeCode: "replayed",
      ...(input.replayed.resultReference ? { resultReference: input.replayed.resultReference } : {}),
      now: this.now(),
    });
    await this.audit({
      principal: input.principal, invocationId: input.invocationId, method: "tools/call", descriptorName: input.descriptorName,
      capabilityShape: input.capabilityShape, eventStatus: "success", outcome: "replayed", reason: "operation_not_retained",
    });
  }

  private async currentProofPrincipal(proof: OperatorMcpProof, expectedMethod: OperatorMcpProof["method"]): Promise<OperatorMcpPrincipal> {
    const now = this.now();
    if (proof.method !== expectedMethod || !verifyOperatorMcpProof({ proof, secret: this.dependencies.secret, now: now.getTime() })) {
      throw new OperatorMcpApplicationError("invalid_proof");
    }
    let principal: OperatorMcpPrincipal;
    try {
      principal = await this.dependencies.credentialValidation.revalidateCredential({
        credentialId: proof.credentialId, resource: proof.resource, now,
      });
    } catch (error) {
      if (error instanceof OperatorMcpAccessError) throw new OperatorMcpApplicationError("invalid_proof");
      throw error;
    }
    if (!proofMatchesPrincipal(proof, principal)) throw new OperatorMcpApplicationError("invalid_proof");
    const consumed = await this.dependencies.invocations.consumeProof(sha256Digest(proof.nonce), now);
    if (consumed !== "consumed") throw new OperatorMcpApplicationError(consumed === "replay" ? "proof_replay" : "invalid_proof");
    return principal;
  }

  async admit(request: OperatorAdmissionRequest): Promise<OperatorAdmissionResponse> {
    const now = this.now();
    let principal: OperatorMcpPrincipal;
    try {
      principal = await this.dependencies.credentialValidation.validate({ accessToken: request.accessToken, resource: request.resource, now });
    } catch (error) {
      if (error instanceof OperatorMcpAccessError) throw new OperatorMcpApplicationError("invalid_admission");
      throw error;
    }
    let requiredScope: OperatorMcpScope | undefined;
    let shape: "read" | "probe" | "act" | "propose" | null = null;
    if (request.method === "tools/call") {
      if (!request.descriptorName) throw new OperatorMcpApplicationError("unknown_tool");
      const descriptor = this.dependencies.catalog.descriptor(request.descriptorName);
      const disposition = descriptor?.mcpDisposition;
      if (!descriptor || !disposition || disposition.status !== "eligible") throw new OperatorMcpApplicationError("unknown_tool");
      requiredScope = disposition.scope;
      shape = descriptor.shape;
      if (!principal.currentToolScopes.includes(requiredScope)) throw new OperatorMcpApplicationError("insufficient_scope", requiredScope);
      const visible = await this.dependencies.catalog.list({
        context: contextFor(principal, request.invocationId, this.currentAuthorizationFor(principal)),
        scopes: new Set(principal.currentToolScopes),
      });
      if (!visible.some((tool) => tool.name === request.descriptorName)) throw new OperatorMcpApplicationError("unknown_tool");
    } else if (request.descriptorName) {
      throw new OperatorMcpApplicationError("invalid_admission");
    }

    const proofNonce = sha256Digest(`${request.nonce}\0${request.invocationId}\0${now.getTime()}\0${this.dependencies.secret}`);
    const admitted = await this.dependencies.invocations.admit({
      id: request.invocationId,
      credentialId: principal.credentialId,
      grantId: principal.grantId,
      grantVersion: principal.grantVersion,
      accountId: principal.accountId,
      workspaceId: principal.workspaceId,
      userId: principal.userId,
      clientId: principal.clientRecordId,
      method: request.method,
      descriptorName: request.descriptorName ?? null,
      shape,
      operationId: null,
      inputDigest: request.bodyDigest,
      verificationCost: 0,
      proofNonceDigest: sha256Digest(proofNonce),
      now,
      retainedUntil: new Date(now.getTime() + (this.dependencies.receiptRetentionDays ?? 90) * 86_400_000),
    });
    if (admitted.status !== "admitted") throw new OperatorMcpApplicationError("invalid_admission");
    if (request.method === "ping") {
      await this.dependencies.invocations.recordOutcome({ invocationId: request.invocationId, status: "completed", safeOutcomeCode: "completed", now });
    }
    const issuedAt = now.getTime();
    const proof = createOperatorMcpProof({
      version: 1,
      credentialId: principal.credentialId,
      credentialEpoch: principal.credentialEpoch,
      grantId: principal.grantId,
      grantVersion: principal.grantVersion,
      accountId: principal.accountId,
      workspaceId: principal.workspaceId,
      userId: principal.userId,
      clientId: principal.clientId,
      clientVersion: principal.clientVersion,
      clientMetadataSnapshotId: principal.clientMetadataSnapshotId,
      resource: principal.resource,
      method: request.method,
      ...(request.descriptorName ? { descriptorName: request.descriptorName } : {}),
      invocationId: request.invocationId,
      bodyDigest: request.bodyDigest,
      issuedToolScopes: [...principal.currentToolScopes],
      issuedOfflineAccess: principal.currentOfflineAccess,
      issuedAt,
      expiresAt: issuedAt + PROOF_TTL_MS,
      nonce: proofNonce,
      secret: this.dependencies.secret,
    });
    return { proof, ...(requiredScope ? { requiredScope } : {}) };
  }

  async list(input: { proof: OperatorMcpProof }): Promise<OperatorCatalogResponse> {
    const principal = await this.currentProofPrincipal(input.proof, "tools/list");
    try {
      const response = { tools: await this.dependencies.catalog.list({
        context: contextFor(principal, input.proof.invocationId, this.currentAuthorizationFor(principal)),
        scopes: new Set(principal.currentToolScopes),
      }) };
      await this.dependencies.invocations.recordOutcome({
        invocationId: input.proof.invocationId, status: "completed", safeOutcomeCode: "completed", now: this.now(),
      });
      await this.audit({
        principal, invocationId: input.proof.invocationId, method: "tools/list", descriptorName: null,
        capabilityShape: null, eventStatus: "success", outcome: "completed", reason: "completed",
      });
      return response;
    } catch (error) {
      await this.dependencies.invocations.recordOutcome({
        invocationId: input.proof.invocationId, status: "failed", safeOutcomeCode: "failed", now: this.now(),
      }).catch(() => undefined);
      await this.audit({
        principal, invocationId: input.proof.invocationId, method: "tools/list", descriptorName: null,
        capabilityShape: null, eventStatus: "failure", outcome: "failed", reason: "dependency_error",
      });
      throw error;
    }
  }

  async invoke(input: OperatorInvocationRequest): Promise<OperatorInvocationResponse> {
    const principal = await this.currentProofPrincipal(input.proof, "tools/call");
    let capabilityShape: "read" | "probe" | "act" | "propose" | null = null;
    // Set once the descriptor resolves, so a refusal's audit record can name which ceiling a
    // budget_exhausted outcome charged against without recomputing it from a descriptor lookup
    // the catch block would otherwise have to repeat.
    let budgetKind: OperatorMcpBudgetKind | null = null;
    try {
      const expectedBodyDigest = digestOperatorMcpCall({
        name: input.name,
        arguments: input.arguments,
        ...(input.operationId ? { operationId: input.operationId } : {}),
      });
      if (input.bodyDigest !== input.proof.bodyDigest || expectedBodyDigest !== input.bodyDigest) {
        throw new OperatorMcpApplicationError("invalid_proof");
      }
      if (input.proof.descriptorName !== input.name) throw new OperatorMcpApplicationError("unknown_tool");
      const descriptor = this.dependencies.catalog.descriptor(input.name);
      const disposition = descriptor?.mcpDisposition;
      if (!descriptor || !disposition || disposition.status !== "eligible") throw new OperatorMcpApplicationError("unknown_tool");
      capabilityShape = descriptor.shape;
      const parsed = descriptor.inputSchema.safeParse(input.arguments);
      if (!parsed.success) throw new OperatorMcpApplicationError("invalid_arguments", undefined, describeOperatorMcpRejection(parsed.error.issues));
      const verificationCost = descriptor.verificationCost(parsed.data);
      budgetKind = descriptor.operatorMcpBudgetKind ?? "verification";
      const inputDigest = digestOperatorMcpInput({
        secret: this.dependencies.secret,
        descriptorName: input.name,
        descriptorVersion: "1",
        value: parsed.data,
      });
      const operationId = replayKeyFor(descriptor, input.operationId ?? null, inputDigest);
      const awaitApprovalMs = awaitApprovalMsFor(input.approvalResponse);
      // Shared by the reconciled-retry and fresh-execution branches below so a wait triggered by
      // an accepted elicitation retry is bounded by the same deadline either path would already
      // enforce, rather than only the fresh-execution branch that used to create this alone.
      const signal = AbortSignal.timeout(OPERATOR_MCP_EXECUTION_TIMEOUT_MS);
      let readyToInvoke = false;
      for (let attempt = 0; attempt < MAX_PREPARE_ATTEMPTS; attempt += 1) {
        const prepared = await this.dependencies.invocations.prepareInvocation({
          invocationId: input.proof.invocationId,
          operationId,
          descriptorName: input.name,
          shape: descriptor.shape,
          inputDigest,
          verificationCost,
          budgetKind,
          now: this.now(),
        });
        if (!("invocation" in prepared)) {
          if (prepared.status === "conflict") throw new OperatorMcpApplicationError("operation_conflict");
          // Present together or not at all -- see `budgetExhaustion` in the repository. A caller
          // whose cost can never fit gets no retry timing rather than one that promises a retry
          // that will fail the same way.
          const retry = prepared.retryAfterSeconds !== undefined && prepared.resetAt !== undefined
            ? { retryAfterSeconds: prepared.retryAfterSeconds, resetAt: prepared.resetAt }
            : undefined;
          throw new OperatorMcpApplicationError("budget_exhausted", undefined, undefined, retry);
        }
        if (prepared.status === "prepared") {
          readyToInvoke = true;
          break;
        }

        const replayed = prepared.invocation;
        const recoverableAttempt = Boolean(descriptor.reconcileMcpInvocation)
          && disposition.retry.idempotent
          && (disposition.retry.effect === "proposal" || disposition.retry.effect === "act")
          && operationId
          // `completed` covers both an acknowledged `uncertain` owner result and a proposal-creating
          // call whose committed row this same descriptor's hook can look up. Only `refused` -- the
          // caller's own domain rejection -- has nothing a reconcile hook can recover.
          && replayed.status !== "refused";
        if (recoverableAttempt) {
          const recoveryNow = this.now();
          const reconciliation = await this.dependencies.catalog.reconcileInvocation({
            name: input.name,
            arguments: parsed.data,
            invocation: replayed,
            context: contextFor(principal, input.proof.invocationId, this.currentAuthorizationFor(principal), awaitApprovalMs),
            scopes: new Set(principal.currentToolScopes),
            staleBefore: new Date(recoveryNow.getTime() - PROPOSAL_RECOVERY_LEASE_MS),
            now: recoveryNow,
            signal,
          });
          if (reconciliation.status === "recovered" || reconciliation.status === "unconfirmed") {
            const serialized = JSON.stringify(reconciliation.output);
            if (Buffer.byteLength(serialized, "utf8") > OPERATOR_MCP_MAX_RESULT_BYTES) throw new OperatorMcpApplicationError("result_too_large");
            if (!reconciliation.output || typeof reconciliation.output !== "object" || Array.isArray(reconciliation.output)) {
              throw new OperatorMcpApplicationError("invalid_result");
            }
            const reference = resultReference(reconciliation.output, disposition.retry.effect === "act");
            // An unconfirmed answer leaves the earlier receipt for the owner to settle. A recovered
            // one closes it only while this request or the attempt seen at replay still holds it;
            // a retry that took the receipt over since then records its own outcome.
            if (reconciliation.status === "recovered") {
              await this.dependencies.invocations.recordOutcome({
                invocationId: replayed.id,
                recoveredBy: { invocationId: input.proof.invocationId, observedAttemptInvocationId: replayed.attemptInvocationId },
                status: "completed",
                safeOutcomeCode: "completed",
                ...(reference ? { resultReference: reference } : {}),
                now: this.now(),
              });
            }
            await this.dependencies.invocations.recordOutcome({
              invocationId: input.proof.invocationId,
              status: "completed",
              safeOutcomeCode: "replayed",
              ...(reference ? { resultReference: reference } : {}),
              now: this.now(),
            });
            await this.audit({
              principal, invocationId: input.proof.invocationId, method: "tools/call", descriptorName: input.name,
              capabilityShape, eventStatus: "success", outcome: "replayed",
              reason: reconciliation.status === "recovered" ? "operation_recovered" : "operation_unconfirmed",
            });
            return {
              structuredContent: reconciliation.output as Record<string, unknown>,
              content: [],
              safeOutcomeCode: "completed",
              ...(reference ? { resultReference: reference } : {}),
            };
          }
          if (reconciliation.status === "conflict") throw new OperatorMcpApplicationError("operation_conflict");
          if (reconciliation.status === "retry_prepare") {
            // A completed call the descriptor's hook found no committed subject for has nothing
            // left to prepare again -- that is the authoritative prior outcome, answered below as
            // not retained rather than looped into a conflict. Only an active, effect-free `failed`
            // attempt may be released and prepared again.
            if (replayed.status === "completed") {
              await this.recordNotRetainedReplay({ principal, invocationId: input.proof.invocationId, descriptorName: input.name, capabilityShape, replayed });
              return notRetainedReplayResponse(replayed);
            }
            if (replayed.status !== "failed") {
              if (attempt + 1 < MAX_PREPARE_ATTEMPTS) continue;
              throw new OperatorMcpApplicationError("operation_conflict");
            }
          } else {
            await this.recordInProgressReplay({ principal, invocationId: input.proof.invocationId, descriptorName: input.name, capabilityShape });
            return inProgressReplayResponse();
          }
        }

        // Reached whenever the attempt above did not answer: no recovery hook applies (a read, a
        // probe, or an idempotent tool never keyed in the first place would not even get here), or
        // the hook was skipped because the receipt is `refused` -- a domain rejection with nothing
        // to reconcile. A still-open receipt (a probe's first attempt has not finished) is reported
        // as in progress rather than replayed as if it were terminal.
        if (replayed.status === "admitted" || replayed.status === "running") {
          await this.recordInProgressReplay({ principal, invocationId: input.proof.invocationId, descriptorName: input.name, capabilityShape });
          return inProgressReplayResponse();
        }
        if (replayed.safeOutcomeCode === "invalid_arguments") {
          await this.dependencies.invocations.recordOutcome({
            invocationId: input.proof.invocationId,
            status: "completed",
            safeOutcomeCode: "replayed",
            ...(replayed.resultReference ? { resultReference: replayed.resultReference } : {}),
            now: this.now(),
          });
          await this.audit({
            principal, invocationId: input.proof.invocationId, method: "tools/call", descriptorName: input.name,
            capabilityShape, eventStatus: "success", outcome: "replayed", reason: "operation_replay",
          });
          throw new OperatorMcpApplicationError("invalid_arguments", undefined, replayed.safeRejectionDetails);
        }
        await this.recordNotRetainedReplay({ principal, invocationId: input.proof.invocationId, descriptorName: input.name, capabilityShape, replayed });
        return notRetainedReplayResponse(replayed);
      }
      if (!readyToInvoke) throw new OperatorMcpApplicationError("operation_conflict");
      const claimed = await this.dependencies.invocations.claimRunning({ invocationId: input.proof.invocationId, now: this.now() });
      // Only another request moves an admitted receipt this one prepared: a retry that found it
      // past the recovery lease, and may be applying under it right now. The refusal recorded
      // below lands only if that retry has since handed the receipt back.
      if (!claimed) throw new OperatorMcpApplicationError("operation_conflict");
      const output = await this.dependencies.catalog.invoke({
        name: input.name,
        arguments: parsed.data,
        context: contextFor(principal, input.proof.invocationId, this.currentAuthorizationFor(principal), awaitApprovalMs),
        scopes: new Set(principal.currentToolScopes),
        signal,
      });
      const serialized = JSON.stringify(output);
      if (Buffer.byteLength(serialized, "utf8") > OPERATOR_MCP_MAX_RESULT_BYTES) throw new OperatorMcpApplicationError("result_too_large");
      if (!output || typeof output !== "object" || Array.isArray(output)) throw new OperatorMcpApplicationError("invalid_result");
      const reference = resultReference(output, disposition.retry.effect === "act");
      const recorded = await this.dependencies.invocations.recordOutcome({
        invocationId: input.proof.invocationId, status: "completed", safeOutcomeCode: "completed",
        ...(reference ? { resultReference: reference } : {}), now: this.now(),
      });
      await this.audit({
        principal,
        invocationId: input.proof.invocationId,
        method: "tools/call",
        descriptorName: input.name,
        capabilityShape: descriptor.shape,
        eventStatus: "success",
        outcome: "completed",
        reason: takenOverFrom(recorded, input.proof.invocationId) ? "operation_taken_over" : "completed",
      });
      return { structuredContent: output as Record<string, unknown>, content: [], safeOutcomeCode: "completed", ...(reference ? { resultReference: reference } : {}) };
    } catch (rawError) {
      // A tool's own domain rejection of the caller's input (e.g. citing evidence over a transport
      // with no Ray conversation to attribute it to, or an id that addresses nothing this
      // credential can reach) is the same class of mistake schema validation above already reports
      // as `invalid_arguments`. Without this, `mcpRoutes.ts`'s error handler — which only recognizes
      // `OperatorMcpApplicationError` — falls back to a generic 503 unavailability the caller cannot
      // act on for what is actually a clean, correctable rejection.
      const error = toApplicationError(rawError);
      const reason = error instanceof OperatorMcpApplicationError
        ? error.code
        : error instanceof OperatorMcpCatalogError ? error.code : "dependency_error";
      const refused = error instanceof OperatorMcpApplicationError
        && ["unknown_tool", "invalid_arguments", "missing_configuration", "operation_conflict", "budget_exhausted"].includes(error.code);
      // A refusal here is always pre-effect for every one of those codes -- schema/proof/scope
      // rejections, a tool's own 400/404/409, and a lost preparation race all happen before the
      // owner is ever called. A derived key (`operationIdentity: "input"`) is the call itself, not
      // something the caller can change by retrying, so pinning it to this refusal would replay a
      // stale rejection forever, even after its cause (a revoked permission, a lost race) is fixed.
      // Abandoning the receipt frees the key for a fresh admission via the same partial unique index
      // a stuck proposal-preparation attempt already relies on; the audit record below still carries
      // the real reason regardless.
      const abandonRefusalKey = refused && !refusalMayPinKey(this.dependencies.catalog.descriptor(input.name) ?? {});
      // A receipt another request took over is that request's to settle; the repository drops this
      // write rather than free its key mid-apply and turn later replays of a successful apply into
      // `not_prepared`.
      const recorded = await this.dependencies.invocations.recordOutcome({
        invocationId: input.proof.invocationId,
        status: refused ? "refused" : "failed",
        safeOutcomeCode: abandonRefusalKey ? "abandoned_before_effect" : reason,
        ...(error instanceof OperatorMcpApplicationError && error.code === "invalid_arguments" && error.details
          ? { safeRejectionDetails: error.details }
          : {}),
        now: this.now(),
      }).catch(() => null);
      // The caller still sees its own error, but support must be able to tell a receipt whose
      // change the retry may be applying from an ordinary refusal.
      await this.audit({
        principal, invocationId: input.proof.invocationId, method: "tools/call", descriptorName: input.name,
        capabilityShape, eventStatus: "failure", outcome: refused ? "refused" : "failed",
        reason: takenOverFrom(recorded, input.proof.invocationId) ? "operation_taken_over" : reason,
        ...(reason === "budget_exhausted" && budgetKind ? { budgetKind } : {}),
      });
      throw error;
    }
  }
}
