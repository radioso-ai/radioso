import { API_BASE, buildError, getStoredActiveWorkspaceId, request, requestLongRunning } from './api-client'
import type { DocumentReading } from './document-view-contract'
import { withQuery } from './api-query'
import type {
  DocumentChunkDetail,
  DocumentChunkListResponse,
  DocumentCreateRequest,
  DocumentCreateResponse,
  DocumentDetails,
  DocumentListResponse,
  DocumentMetadataRecord,
  DocumentRetrievalUpdateRequest,
  DocumentSourceCrawlSettings,
  DocumentSourceHeldPagesKept,
  DocumentSourceHeldPagesRemoved,
  DocumentSourceListItem,
  DocumentSourceListResponse,
  DocumentSourceRecrawlCadence,
  DocumentSearchHistoryListResponse,
  DocumentSearchResponse,
  SourceReprocessResponse,
  WebsiteCrawlEnqueueResponse,
  WebsiteCrawlJobListResponse,
  WebsiteCrawlJobStatus,
} from './api-types'

const normalizeDocumentSearchResponse = (payload: DocumentSearchResponse): DocumentSearchResponse => ({
  ...payload,
  activityTrace: payload.activityTrace ?? payload.debug?.activityTrace,
})

export const documentsApi = {
  async createDocument(data: DocumentCreateRequest): Promise<DocumentCreateResponse> {
    return request<DocumentCreateResponse>("/document", {
      method: "POST",
      body: JSON.stringify(data),
    }, { withSession: true })
  },

  async getDocument(documentId: string, signal?: AbortSignal): Promise<DocumentDetails> {
    return request<DocumentDetails>(`/document/${documentId}`, {
      method: "GET",
      ...(signal ? { signal } : {}),
    }, { withSession: true })
  },

  async getDocumentReading(documentId: string, signal?: AbortSignal): Promise<DocumentReading> {
    return request<DocumentReading>(`/document/${documentId}/reading`, {
      method: "GET",
      ...(signal ? { signal } : {}),
    }, { withSession: true })
  },

  /**
   * The stored original file. The route answers an attachment and needs the workspace header, which
   * a plain link cannot send, so the bytes are fetched and handed on as a blob.
   */
  async getDocumentOriginal(documentId: string, signal?: AbortSignal): Promise<Blob> {
    const headers = new Headers({ 'X-Forwarded-Prefix': '/backend' })
    const workspaceId = getStoredActiveWorkspaceId()
    if (workspaceId) headers.set('X-Workspace-Id', workspaceId)
    const response = await fetch(`${API_BASE}/document/${documentId}/original`, {
      method: 'GET',
      cache: 'no-store',
      headers,
      credentials: 'include',
      ...(signal ? { signal } : {}),
    })
    if (!response.ok) throw await buildError(response)
    return response.blob()
  },

  async listDocumentChunks(documentId: string, signal?: AbortSignal): Promise<DocumentChunkListResponse> {
    return request<DocumentChunkListResponse>(`/document/${documentId}/chunks`, {
      method: "GET",
      ...(signal ? { signal } : {}),
    }, { withSession: true })
  },

  async getDocumentChunk(documentId: string, chunkId: string, signal?: AbortSignal): Promise<DocumentChunkDetail> {
    return request<DocumentChunkDetail>(`/document/${documentId}/chunks/${chunkId}`, {
      method: "GET",
      ...(signal ? { signal } : {}),
    }, { withSession: true })
  },

  async listDocuments(input?: { limit?: number; offset?: number; cursor?: string }, signal?: AbortSignal): Promise<DocumentListResponse> {
    return request<DocumentListResponse>(withQuery('/document', {
      limit: input?.limit,
      offset: input?.offset,
      cursor: input?.cursor,
    }), {
      method: "GET",
      ...(signal ? { signal } : {}),
    }, { withSession: true })
  },

  async listSources(signal?: AbortSignal): Promise<DocumentSourceListResponse> {
    return request<DocumentSourceListResponse>('/document/sources', {
      method: 'GET',
      ...(signal ? { signal } : {}),
    }, { withSession: true })
  },

  async updateDocument(documentId: string, data: DocumentCreateRequest): Promise<DocumentCreateResponse> {
    return request<DocumentCreateResponse>(`/document/${documentId}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }, { withSession: true })
  },

  async updateDocumentRetrieval(
    documentId: string,
    data: DocumentRetrievalUpdateRequest,
  ): Promise<DocumentDetails> {
    return request<DocumentDetails>(`/document/${documentId}`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }, { withSession: true })
  },

  /**
   * Replaces a document's tags wholesale. An empty record is sent as-is because
   * the route reads a present `metadata` as the full new set, so `{}` is how the
   * caller clears every tag.
   */
  async updateDocumentMetadata(
    documentId: string,
    metadata: DocumentMetadataRecord,
  ): Promise<DocumentDetails> {
    return request<DocumentDetails>(`/document/${documentId}`, {
      method: "PATCH",
      body: JSON.stringify({ metadata }),
    }, { withSession: true })
  },

  async reprocessDocument(
    documentId: string,
    input?: { documentEnrichmentOverride?: 'on' | 'off'; refreshDocumentEnrichment?: boolean },
  ): Promise<DocumentCreateResponse> {
    const body = {
      ...(input?.documentEnrichmentOverride ? { documentEnrichmentOverride: input.documentEnrichmentOverride } : {}),
      ...(input?.refreshDocumentEnrichment ? { refreshDocumentEnrichment: true } : {}),
    }
    return request<DocumentCreateResponse>(`/document/${documentId}/reprocess`, {
      method: "POST",
      ...(Object.keys(body).length > 0 ? { body: JSON.stringify(body) } : {}),
    }, { withSession: true })
  },

  async deleteDocument(documentId: string): Promise<void> {
    await request<void>(`/document/${documentId}`, {
      method: "DELETE",
    }, { withSession: true })
  },

  async importDocument(
    file: File,
    title?: string,
    options?: { documentEnrichmentOverride?: 'on' | 'off'; metadata?: DocumentMetadataRecord },
  ): Promise<DocumentCreateResponse> {
    const formData = new FormData()
    formData.set("file", file)
    if (title?.trim()) {
      formData.set("title", title.trim())
    }
    if (options?.documentEnrichmentOverride) {
      formData.set("documentEnrichmentOverride", options.documentEnrichmentOverride)
    }
    // Multipart carries no JSON types, so tags ride as one serialized field. An
    // empty record is left out entirely: on create there is nothing to clear.
    if (options?.metadata && Object.keys(options.metadata).length > 0) {
      formData.set("metadata", JSON.stringify(options.metadata))
    }

    return request<DocumentCreateResponse>("/document/import", {
      method: "POST",
      body: formData,
    }, { withSession: true })
  },

  async crawlWebsite(input: {
    url: string
    limit?: number
    includeUrlPatterns?: string[]
    excludeUrlPatterns?: string[]
    preserveContentLinks?: boolean
  }): Promise<WebsiteCrawlEnqueueResponse> {
    return request<WebsiteCrawlEnqueueResponse>("/document/crawl", {
      method: "POST",
      body: JSON.stringify({
        url: input.url,
        ...(input.limit !== undefined ? { limit: input.limit } : {}),
        ...(input.includeUrlPatterns !== undefined ? { includeUrlPatterns: input.includeUrlPatterns } : {}),
        ...(input.excludeUrlPatterns !== undefined ? { excludeUrlPatterns: input.excludeUrlPatterns } : {}),
        ...(input.preserveContentLinks !== undefined ? { preserveContentLinks: input.preserveContentLinks } : {}),
      }),
    }, { withSession: true })
  },

  async listCrawlJobs(input?: { status?: WebsiteCrawlJobStatus; sinceMinutes?: number; limit?: number; sourceId?: string }, signal?: AbortSignal): Promise<WebsiteCrawlJobListResponse> {
    return request<WebsiteCrawlJobListResponse>(withQuery('/document/crawl/jobs', {
      status: input?.status,
      sinceMinutes: input?.sinceMinutes,
      limit: input?.limit,
      sourceId: input?.sourceId,
    }), {
      method: "GET",
      ...(signal ? { signal } : {}),
    }, { withSession: true })
  },

  async deleteCrawlJob(jobId: string): Promise<void> {
    await request<void>(`/document/crawl/jobs/${encodeURIComponent(jobId)}`, {
      method: "DELETE",
    }, { withSession: true })
  },

  async listSourceDocuments(sourceId: string, input?: { limit?: number; offset?: number; cursor?: string }, signal?: AbortSignal): Promise<DocumentListResponse> {
    return request<DocumentListResponse>(withQuery(`/document/sources/${encodeURIComponent(sourceId)}/documents`, {
      limit: input?.limit,
      offset: input?.offset,
      cursor: input?.cursor,
    }), {
      method: "GET",
      ...(signal ? { signal } : {}),
    }, { withSession: true })
  },

  async recrawlSource(sourceId: string): Promise<WebsiteCrawlEnqueueResponse> {
    return request<WebsiteCrawlEnqueueResponse>(`/document/sources/${encodeURIComponent(sourceId)}/recrawl`, {
      method: "POST",
    }, { withSession: true })
  },

  async reprocessSource(sourceId: string, input?: { documentEnrichmentOverride?: 'on' | 'off' }): Promise<SourceReprocessResponse> {
    return request<SourceReprocessResponse>(`/document/sources/${encodeURIComponent(sourceId)}/reprocess`, {
      method: "POST",
      ...(input?.documentEnrichmentOverride
        ? { body: JSON.stringify({ documentEnrichmentOverride: input.documentEnrichmentOverride }) }
        : {}),
    }, { withSession: true })
  },

  async setSourceRecrawlCadence(sourceId: string, recrawlCadence: DocumentSourceRecrawlCadence): Promise<DocumentSourceListItem> {
    return request<DocumentSourceListItem>(`/document/sources/${encodeURIComponent(sourceId)}/recrawl-cadence`, {
      method: 'PUT',
      body: JSON.stringify({ recrawlCadence }),
    }, { withSession: true })
  },

  /** Deletes the pages a crawl held for review. */
  async removeSourceHeldPages(sourceId: string): Promise<DocumentSourceHeldPagesRemoved> {
    return request<DocumentSourceHeldPagesRemoved>(`/document/sources/${encodeURIComponent(sourceId)}/held-pages/remove`, {
      method: 'POST',
    }, { withSession: true })
  },

  /** Keeps the pages a crawl held; later crawls leave them. */
  async keepSourceHeldPages(sourceId: string): Promise<DocumentSourceHeldPagesKept> {
    return request<DocumentSourceHeldPagesKept>(`/document/sources/${encodeURIComponent(sourceId)}/held-pages/keep`, {
      method: 'POST',
    }, { withSession: true })
  },

  async pauseSourceCrawl(sourceId: string): Promise<{ pausedJobCount: number }> {
    return request<{ pausedJobCount: number }>(`/document/sources/${encodeURIComponent(sourceId)}/pause-crawl`, {
      method: "POST",
    }, { withSession: true })
  },

  async resumeSourceCrawl(sourceId: string): Promise<{ resumedJobCount: number; pendingResumeJobCount?: number; resumeDispatchFailureCount?: number }> {
    return request<{ resumedJobCount: number; pendingResumeJobCount?: number; resumeDispatchFailureCount?: number }>(`/document/sources/${encodeURIComponent(sourceId)}/resume-crawl`, {
      method: "POST",
    }, { withSession: true })
  },

  async deleteSource(sourceId: string): Promise<void> {
    await request<void>(`/document/sources/${encodeURIComponent(sourceId)}`, {
      method: "DELETE",
    }, { withSession: true })
  },

  async updateSourceCrawlSettings(
    sourceId: string,
    crawlSettings: Partial<Omit<DocumentSourceCrawlSettings, 'url'>>,
  ): Promise<DocumentSourceListItem> {
    return request<DocumentSourceListItem>(`/document/sources/${encodeURIComponent(sourceId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ crawlSettings }),
    }, { withSession: true })
  },

  async updateSourceEnrichmentOverride(
    sourceId: string,
    documentEnrichmentOverride: 'inherit' | 'on' | 'off',
  ): Promise<DocumentSourceListItem> {
    return request<DocumentSourceListItem>(`/document/sources/${encodeURIComponent(sourceId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ documentEnrichmentOverride }),
    }, { withSession: true })
  },

  /**
   * Replaces the tag template a source stamps onto the documents it produces.
   * Already-ingested documents keep their current tags until the source is
   * reprocessed.
   */
  async updateSourceDocumentMetadata(
    sourceId: string,
    documentMetadata: DocumentMetadataRecord,
  ): Promise<DocumentSourceListItem> {
    return request<DocumentSourceListItem>(`/document/sources/${encodeURIComponent(sourceId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ documentMetadata }),
    }, { withSession: true })
  },

  async searchDocuments(data: {
    query: string
    metadataFilter?: Record<string, string | number | boolean | null>
  }): Promise<DocumentSearchResponse> {
    const payload = await requestLongRunning<DocumentSearchResponse>('/api/document/search', {
      method: 'POST',
      body: JSON.stringify({ ...data, includeDebug: true }),
    }, { withSession: true })
    return normalizeDocumentSearchResponse(payload)
  },

  async listSearchHistory(input?: { limit?: number; offset?: number; cursor?: string }, signal?: AbortSignal): Promise<DocumentSearchHistoryListResponse> {
    return request<DocumentSearchHistoryListResponse>(withQuery('/document/search/history', {
      limit: input?.limit,
      offset: input?.offset,
      cursor: input?.cursor,
    }), {
      method: 'GET',
      ...(signal ? { signal } : {}),
    }, { withSession: true })
  },

  async getSearchHistory(searchId: string, signal?: AbortSignal): Promise<DocumentSearchResponse> {
    const payload = await request<DocumentSearchResponse>(`/document/search/history/${searchId}?includeDebug=true`, {
      method: 'GET',
      ...(signal ? { signal } : {}),
    }, { withSession: true })
    return normalizeDocumentSearchResponse(payload)
  }
}
