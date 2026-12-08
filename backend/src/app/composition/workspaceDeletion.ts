import { DocumentImageRepository, handOffWorkspaceStoragePurges } from "../../modules/documents/composition.js";
import type { BackgroundJobQueue } from "../../shared/background-jobs/index.js";
import type { VendorHeldConversationDataEraser } from "../../shared/domain/conversationDataErasure.js";
import type { Db } from "../../shared/infra/kysely/types.js";
import { createWorkspaceConversationDataErasure } from "./conversationErasure.js";

/** What a deletion does once it committed, for what it handed over inside. Never rejects. */
type WorkspaceDeletionCommitted = () => Promise<void>;

/**
 * A participant in a deletion that reads what it needs inside the deletion's transaction, before
 * the cascade takes it, and acts on it once the deletion committed.
 */
export type WorkspaceDeletionParticipant = (trx: Db, workspaceIds: readonly string[]) => Promise<WorkspaceDeletionCommitted>;

/** A closure, not a method: the lifecycle repository holds it as a value. */
interface WorkspaceDeletionHooks {
  /** Runs inside the deletion's transaction, just before its workspaces go; what it returns runs once the deletion committed. */
  inTransaction: (trx: Db, workspaceIds: readonly string[], deletion: { accountId: string }) => Promise<WorkspaceDeletionCommitted>;
}

/**
 * What deleting a workspace, or an organization with all of its workspaces, does beyond its
 * cascade. Inside the transaction: the hand-off of what vendors hold for the workspaces'
 * conversations (each call recording, with the workspace's vendor key sealed beside it) to a
 * backlog that outlives the cascade, then every module's eraser for the conversation content that
 * outlives the rows, the document image rows a deleted document leaves released, then the hand-off
 * of each workspace's stored files to the worker, then the read of the vendor agents Radioso's own
 * account holds for the workspaces. Each hand-off commits with the deletion or not at all. Once it
 * committed: one wake, so the worker starts on both without waiting for the recovery sweep (it is
 * also the vendor hand-off's own after-commit step, which is a wake of the same queue), and the
 * release of those vendor agents. A deletion that rolls back does neither.
 */
export const createWorkspaceDeletionHooks = (deps: {
  queue: Pick<BackgroundJobQueue, "enqueueInTransaction" | "wake">;
  /** What vendors hold, bound to the deletion's transaction. */
  vendorHeld: (trx: Db) => VendorHeldConversationDataEraser;
  /** The vendor agents on Radioso's own account, which the cascade's connection rows name. */
  vendorAgents: WorkspaceDeletionParticipant;
}): WorkspaceDeletionHooks => {
  const eraseConversationData = createWorkspaceConversationDataErasure();
  const handOffStoredFiles = handOffWorkspaceStoragePurges(deps.queue);
  return {
    inTransaction: async (trx, workspaceIds, { accountId }) => {
      // First: the voice eraser among the others removes the rows that say where each recording is.
      await deps.vendorHeld(trx).handOff({
        accountId,
        scopes: workspaceIds.map((workspaceId) => ({ kind: "workspace", workspaceId })),
      });
      await eraseConversationData(trx, workspaceIds);
      // Image rows outlive a deleted document (it releases them), so they go by workspace; the purge takes their copies.
      await new DocumentImageRepository(trx).deleteForWorkspaces(workspaceIds);
      await handOffStoredFiles(trx, workspaceIds);
      const releaseVendorAgents = await deps.vendorAgents(trx, workspaceIds);
      return async () => {
        await deps.queue.wake();
        await releaseVendorAgents();
      };
    },
  };
};
