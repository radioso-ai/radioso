import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { VoiceCallMeterRepository, VoiceSessionEraser, VoiceSessionRepository } from "../../src/modules/voiceChannel/public.js";
import { Database } from "../../src/shared/infra/database.js";
import { resolveIntegrationDatabase } from "./support/integrationDatabase.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

describeIntegration("VoiceCallMeterRepository (Postgres)", () => {
  const database = new Database(integrationDatabaseUrl);
  const meters = new VoiceCallMeterRepository(database.kysely);
  const sessions = new VoiceSessionRepository(database.kysely);
  const accountId = randomUUID();
  const workspaceId = randomUUID();
  const agentId = randomUUID();
  const maxChargeSeconds = 600;

  const call = () => ({ workspaceId, agentId, vendor: "elevenlabs", sessionKey: `conv_${randomUUID()}` });
  const advance = (session: ReturnType<typeof call>, at: Date, unstartedAccount: "workspace" | "platform" = "workspace") =>
    meters.advance({ session, at, maxChargeSeconds, unstartedAccount });
  const later = (from: Date, ms: number): Date => new Date(from.getTime() + ms);

  beforeAll(async () => {
    await database.query(
      "INSERT INTO accounts (id, name, email, password_hash) VALUES ($1, $2, $3, $4)",
      [accountId, "Voice Meter Test Co", `voice-meter-${accountId}@example.com`, "hash"],
    );
    await database.query(
      "INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1, $2, $3, $4)",
      [workspaceId, accountId, "Voice Meter Workspace", `voice-meter-${workspaceId}`],
    );
    await database.query("INSERT INTO agents (id, workspace_id, name) VALUES ($1, $2, $3)", [agentId, workspaceId, "Voice Agent"]);
  });

  /** A conversation for a first turn to bind its session to. */
  const conversation = async (): Promise<string> => {
    const id = randomUUID();
    await database.query("INSERT INTO conversations (id, workspace_id, agent_id) VALUES ($1, $2, $3)", [id, workspaceId, agentId]);
    return id;
  };

  afterAll(async () => {
    await database.query("DELETE FROM accounts WHERE id = $1", [accountId]).catch(() => undefined);
    await database.close().catch(() => undefined);
  });

  it("charges a session Radioso started from its start, then each turn the time since the last", async () => {
    const session = call();
    await sessions.register({
      session,
      visitor: { publicSessionId: randomUUID(), visitorKey: null },
      expiresAt: new Date(Date.now() + 60_000),
      vendorAgent: { agentId: "vendor-agent", region: "us", account: "workspace" },
    });
    const [{ created_at: startedAt }] = await database.query<{ created_at: Date }>(
      "SELECT created_at FROM voice_sessions WHERE agent_id = $1 AND session_key = $2",
      [agentId, session.sessionKey],
    );

    // The vendor bills from connect: the greeting plays before the caller's first turn.
    await expect(advance(session, later(startedAt, 25_000))).resolves.toEqual({ seconds: 25, vendorCredential: "workspace" });
    await expect(advance(session, later(startedAt, 37_300))).resolves.toEqual({ seconds: 13, vendorCredential: "workspace" });

    const [meter] = await database.query<{ metered_ms: string; started_at: Date }>(
      "SELECT metered_ms, started_at FROM voice_call_meters WHERE agent_id = $1 AND session_key = $2",
      [agentId, session.sessionKey],
    );
    // The exact running total is kept, so the two charges add up to its whole seconds.
    expect(Math.ceil(Number(meter.metered_ms) / 1_000)).toBe(38);
    expect(meter.started_at.getTime()).toBe(startedAt.getTime());
  });

  it("starts a call no Radioso start minted at its first turn", async () => {
    const session = call();
    const at = new Date();

    await expect(advance(session, at)).resolves.toEqual({ seconds: 0, vendorCredential: "workspace" });
    await expect(advance(session, later(at, 9_000))).resolves.toEqual({ seconds: 9, vendorCredential: "workspace" });
  });

  it("charges a span two turns race for once", async () => {
    const session = call();
    const at = new Date();
    await advance(session, at);

    const charged = await Promise.all([advance(session, later(at, 20_000)), advance(session, later(at, 20_000))]);

    expect(charged.map((charge) => (charge === "not_started" ? null : charge.seconds)).sort()).toEqual([0, 20]);
  });

  it("charges at most the cap for one gap, so a session key used again later is not billed its idle time", async () => {
    const session = call();
    const at = new Date();
    await advance(session, at);

    await expect(advance(session, later(at, 2 * 60 * 60_000))).resolves.toMatchObject({ seconds: maxChargeSeconds });
  });

  it("never charges a turn timed before the last charge, and never moves the meter back", async () => {
    const session = call();
    const at = new Date();
    await advance(session, later(at, 30_000));

    await expect(advance(session, at)).resolves.toMatchObject({ seconds: 0 });
    await expect(advance(session, later(at, 31_000))).resolves.toMatchObject({ seconds: 1 });
  });

  it("meters a call on the vendor account its session opened on, from its first advance on", async () => {
    const session = call();
    await sessions.register({
      session,
      visitor: { publicSessionId: randomUUID(), visitorKey: null },
      expiresAt: new Date(Date.now() + 60_000),
      vendorAgent: { agentId: "vendor-agent", region: "us", account: "platform" },
    });
    const at = new Date();

    await expect(advance(session, at)).resolves.toMatchObject({ vendorCredential: "platform" });
    await expect(advance(session, later(at, 5_000))).resolves.toEqual({ seconds: 5, vendorCredential: "platform" });
  });

  it("meters a call Radioso did not start on the account the agent's calls run on, when that is the workspace's", async () => {
    const session = call();
    const at = new Date();

    await expect(advance(session, at, "workspace")).resolves.toMatchObject({ vendorCredential: "workspace" });
  });

  it("charges nothing for a call on Radioso's account that Radioso did not start, though a first turn already bound its session", async () => {
    const session = call();
    await sessions.bind(session, await conversation());
    const at = new Date();

    await expect(advance(session, at, "platform")).resolves.toBe("not_started");
    await expect(advance(session, later(at, 30_000), "platform")).resolves.toBe("not_started");
    const meters = await database.query("SELECT 1 FROM voice_call_meters WHERE agent_id = $1 AND session_key = $2", [agentId, session.sessionKey]);
    expect(meters).toHaveLength(0);
  });

  it("meters a session Radioso started on the account it started on, whatever account the agent is on now", async () => {
    const session = call();
    await sessions.register({
      session,
      visitor: { publicSessionId: randomUUID(), visitorKey: null },
      expiresAt: new Date(Date.now() + 60_000),
      vendorAgent: { agentId: "vendor-agent", region: "us", account: "workspace" },
    });

    await expect(advance(session, new Date(), "platform")).resolves.toMatchObject({ vendorCredential: "workspace" });
  });

  describe("retention and erasure", () => {
    const eraser = new VoiceSessionEraser(database.kysely);
    const minutes = (count: number): number => count * 60_000;

    /** A workspace and agent of their own, so a workspace erasure here touches no other test's rows. */
    const seedWorkspace = async () => {
      const ownWorkspaceId = randomUUID();
      const ownAgentId = randomUUID();
      await database.query(
        "INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1, $2, $3, $4)",
        [ownWorkspaceId, accountId, "Voice Meter Erasure Workspace", `voice-meter-${ownWorkspaceId}`],
      );
      await database.query("INSERT INTO agents (id, workspace_id, name) VALUES ($1, $2, $3)", [ownAgentId, ownWorkspaceId, "Voice Agent"]);
      const callOf = () => ({ workspaceId: ownWorkspaceId, agentId: ownAgentId, vendor: "elevenlabs", sessionKey: `conv_${randomUUID()}` });
      const started = async (visitorKey: string | null = null) => {
        const session = callOf();
        await sessions.register({
          session,
          visitor: { publicSessionId: randomUUID(), visitorKey },
          expiresAt: new Date(Date.now() + 60_000),
          vendorAgent: { agentId: "vendor-agent", region: "us", account: "workspace" },
        });
        await advance(session, new Date());
        return session;
      };
      const bound = async (session: ReturnType<typeof callOf>) => {
        const conversationId = randomUUID();
        await database.query(
          "INSERT INTO conversations (id, workspace_id, agent_id, source_channel) VALUES ($1, $2, $3, 'voice')",
          [conversationId, ownWorkspaceId, ownAgentId],
        );
        await sessions.bind(session, conversationId);
        return conversationId;
      };
      return { workspaceId: ownWorkspaceId, agentId: ownAgentId, callOf, started, bound };
    };

    const meterKeys = async (scopeWorkspaceId: string): Promise<string[]> =>
      (await database.query<{ session_key: string }>("SELECT session_key FROM voice_call_meters WHERE workspace_id = $1 ORDER BY session_key", [scopeWorkspaceId]))
        .map((row) => row.session_key);

    it("erases an erased conversation's call meter with its voice session, and leaves the others", async () => {
      const own = await seedWorkspace();
      const erased = await own.started();
      const kept = await own.started();
      const conversationId = await own.bound(erased);
      await own.bound(kept);

      await eraser.erase({ kind: "conversations", workspaceId: own.workspaceId, conversationIds: [conversationId] });

      expect(await meterKeys(own.workspaceId)).toEqual([kept.sessionKey]);
    });

    it("erases every call meter of an erased workspace, sessions or none", async () => {
      const own = await seedWorkspace();
      await own.bound(await own.started());
      // A call a page started on its own has a meter and no voice session row once its session is gone.
      await advance(own.callOf(), new Date());

      await eraser.erase({ kind: "workspace", workspaceId: own.workspaceId });

      expect(await meterKeys(own.workspaceId)).toEqual([]);
    });

    it("erases the call meter of an erased visitor's call that no turn bound", async () => {
      const own = await seedWorkspace();
      const erased = await own.started("visitor-erased");
      const kept = await own.started("visitor-kept");

      await eraser.eraseVisitorKey({ workspaceId: own.workspaceId, visitorKey: "visitor-erased" });

      expect(await meterKeys(own.workspaceId)).toEqual([kept.sessionKey]);
      expect(await meterKeys(own.workspaceId)).not.toContain(erased.sessionKey);
    });

    it("clears out the agent's call meters idle past the gap cap at its next start, and keeps a live call's", async () => {
      const own = await seedWorkspace();
      const idle = own.callOf();
      await advance(idle, new Date(Date.now() - minutes(11)));
      const live = own.callOf();
      await advance(live, new Date(Date.now() - minutes(2)));

      await own.started();

      const keys = await meterKeys(own.workspaceId);
      expect(keys).toContain(live.sessionKey);
      expect(keys).not.toContain(idle.sessionKey);
    });
  });
});
