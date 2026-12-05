import type {
  WorkspaceLaunchTokenReader,
  WorkspaceRecord,
  WorkspaceRecordReader,
  WorkspaceSettingsWriter,
} from "../../settings/contracts/workspaceRecord.js";

/** Creating, finding, listing, renaming and deleting an account's workspaces: what the workspace service needs. */
export interface WorkspaceLifecyclePort {
  create(accountId: string, name: string, publicRouteKey?: string): Promise<WorkspaceRecord>;
  findByIdAndAccountId(workspaceId: string, accountId: string): Promise<WorkspaceRecord | null>;
  findByPublicRouteKey(publicRouteKey: string): Promise<WorkspaceRecord | null>;
  listByAccountId(accountId: string): Promise<WorkspaceRecord[]>;
  countByAccountId(accountId: string): Promise<number>;
  updateName(workspaceId: string, accountId: string, name: string): Promise<WorkspaceRecord>;
  deleteByIdAndAccountId(workspaceId: string, accountId: string): Promise<boolean>;
}

/** The whole workspaces table, as `db/repositories/workspaceRepository.ts` implements it; application wiring hands each consumer its narrow part. */
export interface WorkspaceRepositoryPort
  extends WorkspaceLifecyclePort, WorkspaceRecordReader, WorkspaceLaunchTokenReader, WorkspaceSettingsWriter {}
