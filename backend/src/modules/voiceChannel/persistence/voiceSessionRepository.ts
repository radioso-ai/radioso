import { isVoiceVendor, isVoiceVendorAccount, isVoiceVendorRegion, type VoiceVendor } from "../../../shared/domain/voiceVendor.js";
import { currentTimestamp, isUniqueViolation } from "../../../shared/infra/kysely/sqlHelpers.js";
import type { Db } from "../../../shared/infra/kysely/types.js";
import type {
  VoiceRecordingLocation,
  VoiceRecordingRef,
  VoiceRecordingScope,
  VoiceRecordingStore,
  VoiceReportableSession,
  VoiceSessionRef,
  VoiceSessionStartLookup,
  VoiceSessionStartRegistry,
  VoiceSessionVisitor,
  VoiceTestChatBinding,
  VoiceTestChatBindingLookup,
  VoiceVendorConversationReport,
} from "../domain.js";
import { pruneIdleCallMeters } from "./voiceCallMeterRepository.js";
import { isEmptyScope, voiceSessionsInScope } from "./voiceSessionScope.js";

interface RecordingRow {
  vendor: string;
  vendor_credential: string;
  vendor_region: string | null;
  vendor_conversation_id: string | null;
}

/** A row that names a recording a vendor adapter can reach on a known account; anything else names none. */
const locationOf = (row: RecordingRow): VoiceRecordingLocation | null =>
  row.vendor_conversation_id && isVoiceVendor(row.vendor) && isVoiceVendorAccount(row.vendor_credential)
  && row.vendor_region && isVoiceVendorRegion(row.vendor_region)
    ? { vendor: row.vendor, account: row.vendor_credential, region: row.vendor_region, vendorConversationId: row.vendor_conversation_id }
    : null;

/**
 * `voice_sessions`: one row per session, scoped to its workspace, agent and vendor. A session
 * Radioso started holds the visitor who asked for it until its first turn binds the conversation,
 * the vendor agent it opened on, the vendor account that agent lives on and the account's region,
 * and, once its page reports it and the
 * vendor confirms it, the vendor's id for the call. A row that holds that id is the only record of
 * where the recording is, so nothing here deletes it: it goes with its workspace, and outlives its
 * agent and its conversation (both links are SET NULL; a session whose conversation is gone binds
 * the next one its turns start). A session started from Test Chat holds the test it runs on instead
 * of a visitor, and never binds a conversation (a CHECK holds that).
 */
export class VoiceSessionRepository implements VoiceSessionStartRegistry, VoiceSessionStartLookup, VoiceTestChatBindingLookup, VoiceRecordingStore {
  constructor(private readonly db: Db) {}

  private matching(session: VoiceSessionRef) {
    return this.db
      .selectFrom("voice_sessions")
      .where("workspace_id", "=", session.workspaceId)
      .where("agent_id", "=", session.agentId)
      .where("vendor", "=", session.vendor)
      .where("session_key", "=", session.sessionKey);
  }

  async findConversationId(session: VoiceSessionRef): Promise<string | null> {
    const row = await this.matching(session).select("conversation_id").executeTakeFirst();
    return row?.conversation_id ?? null;
  }

  /**
   * The first binding wins: a concurrent first turn of the same session reads it back. A started
   * session's row has no conversation yet, and the first turn fills it in, keeping the account its
   * start recorded. A session no start minted is recorded on the account the agent's connection
   * records, the workspace's without one.
   */
  async bind(session: VoiceSessionRef, conversationId: string): Promise<string> {
    await this.db
      .insertInto("voice_sessions")
      .values((eb) => ({
        workspace_id: session.workspaceId,
        agent_id: session.agentId,
        vendor: session.vendor,
        session_key: session.sessionKey,
        conversation_id: conversationId,
        vendor_credential: eb.fn.coalesce(
          eb.selectFrom("agent_voice_runtime_connections")
            .select("vendor_credential")
            .where("workspace_id", "=", session.workspaceId)
            .where("agent_id", "=", session.agentId)
            .where("vendor", "=", session.vendor),
          eb.val("workspace"),
        ),
      }))
      .onConflict((oc) =>
        oc.columns(["agent_id", "vendor", "session_key"])
          .doUpdateSet((eb) => ({ conversation_id: eb.ref("excluded.conversation_id") }))
          .where("voice_sessions.conversation_id", "is", null)
          .where("voice_sessions.workspace_id", "=", session.workspaceId),
      )
      .execute();
    const bound = await this.findConversationId(session);
    if (!bound) {
      throw new Error("Voice session binding is missing after insert");
    }
    return bound;
  }

  /**
   * Records a started session, and clears out the agent's unbound rows (starts whose first turn
   * never came, and sessions whose conversation was deleted), and the workspace's from agents since
   * deleted. A row whose page reported a recording stays. A Test Chat session's row goes once its
   * window has passed like any other start; its key stays in Test Chat's namespace, so a later turn is
   * refused all the same. A few of the agent's call meters idle past the gap cap go too.
   */
  async register(start: Parameters<VoiceSessionStartRegistry["register"]>[0]): Promise<void> {
    const { session } = start;
    await pruneIdleCallMeters(this.db, session);
    await this.db
      .deleteFrom("voice_sessions")
      .where("workspace_id", "=", session.workspaceId)
      .where((eb) => eb.or([eb("agent_id", "=", session.agentId), eb("agent_id", "is", null)]))
      .where("conversation_id", "is", null)
      .where("vendor_conversation_id", "is", null)
      .where((eb) => eb.or([eb("start_expires_at", "<", currentTimestamp()), eb("start_expires_at", "is", null)]))
      .execute();
    await this.db
      .insertInto("voice_sessions")
      .values({
        workspace_id: session.workspaceId,
        agent_id: session.agentId,
        vendor: session.vendor,
        session_key: session.sessionKey,
        conversation_id: null,
        ...("test" in start
          ? { test_execution_id: start.test.testExecutionId, started_account_id: start.test.accountId }
          : { started_public_session_id: start.visitor.publicSessionId, started_visitor_key: start.visitor.visitorKey }),
        start_expires_at: start.expiresAt,
        vendor_agent_id: start.vendorAgent.agentId,
        vendor_credential: start.vendorAgent.account,
        vendor_region: start.vendorAgent.region,
      })
      .onConflict((oc) => oc.columns(["agent_id", "vendor", "session_key"]).doNothing())
      .execute();
  }

  async findTestChatBinding(session: VoiceSessionRef): Promise<VoiceTestChatBinding | null> {
    const row = await this.matching(session)
      .select(["test_execution_id", "started_account_id", "start_expires_at"])
      .where("test_execution_id", "is not", null)
      .executeTakeFirst();
    if (!row?.test_execution_id || !row.start_expires_at) return null;
    return { testExecutionId: row.test_execution_id, accountId: row.started_account_id, expiresAt: new Date(row.start_expires_at) };
  }

  async findStartedVisitor(session: VoiceSessionRef): Promise<VoiceSessionVisitor | null> {
    const row = await this.matching(session)
      .select(["started_public_session_id", "started_visitor_key"])
      .where("conversation_id", "is", null)
      .where("start_expires_at", ">", currentTimestamp())
      .executeTakeFirst();
    if (!row?.started_public_session_id) return null;
    return { publicSessionId: row.started_public_session_id, visitorKey: row.started_visitor_key };
  }

  async findReportableSession(report: Omit<VoiceVendorConversationReport, "vendorConversationId">): Promise<VoiceReportableSession | null> {
    const row = await this.db
      .selectFrom("voice_sessions")
      .select(["vendor", "vendor_agent_id", "vendor_credential", "vendor_region"])
      .where("workspace_id", "=", report.workspaceId)
      .where("agent_id", "=", report.agentId)
      .where("session_key", "=", report.sessionKey)
      .where("started_public_session_id", "=", report.publicSessionId)
      .where("start_expires_at", ">", currentTimestamp())
      .where("vendor_conversation_id", "is", null)
      .executeTakeFirst();
    if (!row?.vendor_agent_id || !row.vendor_region || !isVoiceVendor(row.vendor) || !isVoiceVendorRegion(row.vendor_region)) return null;
    if (!isVoiceVendorAccount(row.vendor_credential)) return null;
    return { vendor: row.vendor, vendorAgent: { agentId: row.vendor_agent_id, region: row.vendor_region, account: row.vendor_credential } };
  }

  async recordVendorConversation(report: VoiceVendorConversationReport): Promise<boolean> {
    try {
      const updated = await this.db
        .updateTable("voice_sessions")
        .set({ vendor_conversation_id: report.vendorConversationId })
        .where("workspace_id", "=", report.workspaceId)
        .where("agent_id", "=", report.agentId)
        .where("session_key", "=", report.sessionKey)
        .where("started_public_session_id", "=", report.publicSessionId)
        .where("start_expires_at", ">", currentTimestamp())
        .where("vendor_agent_id", "is not", null)
        .where("vendor_region", "is not", null)
        .where("vendor_conversation_id", "is", null)
        .executeTakeFirst();
      return Number(updated.numUpdatedRows) > 0;
    } catch (error) {
      // The vendor conversation id is already another session's.
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  }

  /** Only for a conversation that still exists and belongs to the workspace, whatever the session row says. */
  async findRecording(input: { workspaceId: string; conversationId: string }): Promise<VoiceRecordingRef | null> {
    const row = await this.db
      .selectFrom("voice_sessions")
      .innerJoin("conversations", "conversations.id", "voice_sessions.conversation_id")
      .select(["voice_sessions.vendor", "voice_sessions.vendor_credential", "voice_sessions.vendor_region", "voice_sessions.vendor_conversation_id"])
      .where("voice_sessions.workspace_id", "=", input.workspaceId)
      .where("conversations.workspace_id", "=", input.workspaceId)
      .where("voice_sessions.conversation_id", "=", input.conversationId)
      .where("voice_sessions.vendor_conversation_id", "is not", null)
      .orderBy("voice_sessions.created_at", "desc")
      .limit(1)
      .executeTakeFirst();
    const location = row ? locationOf(row) : null;
    return location ? { ...location, conversationId: input.conversationId } : null;
  }

  async lockRecordedVendors(scope: VoiceRecordingScope): Promise<VoiceVendor[]> {
    if (isEmptyScope(scope)) return [];
    // Every row in scope, recorded or not yet, is locked, in id order, so a report waits for the
    // erasure rather than landing on a row about to go and two erasures never lock in opposite
    // orders. OFFSET 0 keeps Postgres from pushing the outer recorded-row filter into the locking
    // subquery, which would leave unrecorded rows unlocked. Only the vendors come back, never the rows.
    const rows = await this.db
      .selectFrom(voiceSessionsInScope(this.db, scope)
        .select(["s.vendor", "s.vendor_conversation_id"])
        .orderBy("s.id")
        .offset(0)
        .forUpdate()
        .as("locked"))
      .select("locked.vendor")
      .distinct()
      .where("locked.vendor_conversation_id", "is not", null)
      .execute();
    return rows.map((row) => row.vendor).filter(isVoiceVendor);
  }
}
