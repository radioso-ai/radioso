import type { RecrawlCadence } from "../../websiteCrawler/public.js";

export type DocumentOriginKind = "website" | "api" | "connector" | "upload";

export interface DocumentSourceRecord {
  id: string;
  workspaceId: string;
  kind: DocumentOriginKind;
  name: string;
  externalId: string | null;
  config: Record<string, unknown>;
  metadata: Record<string, unknown>;
  lastSyncStatus: string | null;
  lastSyncedAt: Date | null;
  /** How often a website source recrawls itself; `off` for every other kind. */
  recrawlCadence: RecrawlCadence;
  nextRecrawlAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface DocumentSourceListRecord extends DocumentSourceRecord {
  documentCount: number;
}

export interface DocumentSourceRepositoryPort {
  findByIdAndWorkspaceId(sourceId: string, workspaceId: string): Promise<DocumentSourceRecord | null>;
  findExistingIdsByWorkspaceId(workspaceId: string, sourceIds: string[]): Promise<string[]>;
  listByWorkspaceIdWithDocumentCounts(workspaceId: string): Promise<DocumentSourceListRecord[]>;
  countDocumentsWithoutSource(workspaceId: string): Promise<number>;
  countDocumentsBySource(sourceId: string, workspaceId: string): Promise<number>;
  listByKindAndExternalIdPrefix(input: {
    workspaceId: string;
    kind: DocumentOriginKind;
    externalIdPrefix: string;
  }): Promise<DocumentSourceRecord[]>;
  /** The workspace's source of this kind and external id, or null. Reads only: nothing is registered. */
  findByExternalId(input: { workspaceId: string; kind: DocumentOriginKind; externalId: string }): Promise<DocumentSourceRecord | null>;
  /**
   * Registers the source, or on conflict renames it and merges `config` and `metadata` over the
   * stored ones at the top level: a key the caller supplies wins, a key it omits is kept. To drop
   * or rewrite the whole config, use `updateConfigByIdAndWorkspaceId`.
   */
  upsertByExternalId(input: {
    workspaceId: string;
    kind: DocumentOriginKind;
    name: string;
    externalId: string;
    config?: Record<string, unknown>;
    metadata?: Record<string, unknown>;
  }): Promise<DocumentSourceRecord>;
  updateSyncState(input: {
    workspaceId: string;
    sourceId: string;
    status: string;
    syncedAt?: Date | null;
  }): Promise<void>;
  updateConfigByIdAndWorkspaceId(input: {
    sourceId: string;
    workspaceId: string;
    config: Record<string, unknown>;
  }): Promise<DocumentSourceRecord>;
  deleteByIdAndWorkspaceId(sourceId: string, workspaceId: string): Promise<boolean>;
}
