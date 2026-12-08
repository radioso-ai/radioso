import { errorClassOf } from "../../../shared/observability/errorClass.js";
import { isMaintainedRuntime, type VoiceRuntimeBinding, type VoiceRuntimeConnectionStore, type VoiceVendorAccount } from "../domain.js";

/**
 * Whether a session may set what its vendor agent lets it: the first message and the language, and
 * the vendor account a maintained vendor agent lives on. `unmaintained`: the bound vendor agent is
 * not one Radioso keeps, so the session sets neither (the vendor closes a session that sets an
 * override its agent does not allow). `unknown`: the connection could not be read, which leaves the
 * same answer.
 */
export type SessionMaintenance =
  | { kind: "maintained"; account: VoiceVendorAccount }
  | { kind: "unmaintained" }
  | { kind: "unknown"; errorClass: string };

/**
 * The account a session runs on: a maintained vendor agent's, else the workspace's own, where a
 * vendor agent bound by hand lives.
 */
export const sessionAccountOf = (maintenance: SessionMaintenance): VoiceVendorAccount =>
  maintenance.kind === "maintained" ? maintenance.account : "workspace";

/** Reads once whether Radioso maintains the session's bound vendor agent. Never rejects. */
export const readSessionMaintenance = async (
  connections: Pick<VoiceRuntimeConnectionStore, "find">,
  input: { workspaceId: string; agentId: string; runtime: VoiceRuntimeBinding },
): Promise<SessionMaintenance> => {
  try {
    const connection = await connections.find({ workspaceId: input.workspaceId, agentId: input.agentId });
    return connection && isMaintainedRuntime(input.runtime, connection) ? { kind: "maintained", account: connection.account } : { kind: "unmaintained" };
  } catch (error) {
    return { kind: "unknown", errorClass: errorClassOf(error) };
  }
};

/** The work's value, or `timedOut` once `waitMs` passes first; a late rejection is the race's, never unhandled. */
export const withinWait = async <T>(work: Promise<T>, waitMs: number): Promise<{ timedOut: false; value: T } | { timedOut: true }> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<{ timedOut: true }>((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), waitMs);
  });
  try {
    return await Promise.race([work.then((value) => ({ timedOut: false as const, value })), deadline]);
  } finally {
    clearTimeout(timer);
  }
};
