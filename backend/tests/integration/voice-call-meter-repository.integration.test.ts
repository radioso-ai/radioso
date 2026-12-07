import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, it } from "vitest";

import { VoiceCallMeterRepository, VoiceSessionRepository } from "../../src/modules/voiceChannel/public.js";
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
  const advance = (
    session: ReturnType<typeof call>,
    at: Date,
    extra: { credentialIfNew?: "workspace" | "platform" } = {},
  ) => meters.advance({
    session,
    at,
    maxChargeSeconds,
    credentialIfNew: extra.credentialIfNew ?? "workspace",
  });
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
      vendorAgent: { agentId: "vendor-agent", region: "us" },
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

    expect(charged.map((charge) => charge?.seconds).sort()).toEqual([0, 20]);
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

  it("keeps the credential a call's meter started on", async () => {
    const session = call();
    const at = new Date();

    await expect(advance(session, at, { credentialIfNew: "platform" })).resolves.toMatchObject({ vendorCredential: "platform" });
    await expect(advance(session, later(at, 5_000))).resolves.toEqual({ seconds: 5, vendorCredential: "platform" });
  });
});
