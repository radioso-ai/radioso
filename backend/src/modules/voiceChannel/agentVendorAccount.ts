import {
  isMaintainedRuntime,
  type VoiceAgentAccountReader,
  type VoiceAgentRuntimeSource,
  type VoiceRuntimeBinding,
  type VoiceRuntimeConnection,
  type VoiceRuntimeConnectionStore,
  type VoiceVendorAccount,
} from "./domain.js";

/**
 * The account calls on an agent's bound runtime run on: the maintained connection's, the
 * workspace's own for a runtime bound by hand (a connection left behind names a vendor agent the
 * runtime no longer reaches), and none with no runtime bound.
 */
export const accountOfRuntime = (runtime: VoiceRuntimeBinding | null, connection: VoiceRuntimeConnection | null): VoiceVendorAccount | null => {
  if (runtime === null) return null;
  return connection !== null && isMaintainedRuntime(runtime, connection) ? connection.account : "workspace";
};

/** The reader over each agent's bound runtime and its connection record. Rejects when either cannot be read. */
export const agentAccountReaderOver = (deps: {
  connections: Pick<VoiceRuntimeConnectionStore, "find">;
  runtimes: VoiceAgentRuntimeSource;
}): VoiceAgentAccountReader => ({
  vendorAccountOf: async (agent) => {
    const [runtime, connection] = await Promise.all([deps.runtimes.findRuntime(agent), deps.connections.find(agent)]);
    return accountOfRuntime(runtime, connection);
  },
});
