import { sql } from "kysely";

import type { DocumentRow } from "./documentRowMapper.js";

/**
 * Correlated `source` summary subquery shared by the full and summary projections: a single-row
 * `jsonb_build_object` from `document_sources` keyed on `documents.source_id`. Built as a
 * `sql` fragment because the column list is a fixed projection the Kysely builder can't
 * model more concisely than the SQL itself.
 */
const sourceSummaryExpression = sql<DocumentRow["source"]>`(
    SELECT jsonb_build_object(
      'id', s.id,
      'kind', s.kind,
      'name', s.name,
      'externalId', s.external_id
    )
    FROM document_sources s
    WHERE s.id = documents.source_id
  )`;

/**
 * `COALESCE(content_size_bytes, source_size_bytes, OCTET_LENGTH(source_content))` — the
 * derived size used by the summary projection. Preserves the raw `content_size` fallback
 * chain and ordering.
 */
const contentSizeExpression = sql<
  number | string | null
>`COALESCE(content_size_bytes, source_size_bytes, OCTET_LENGTH(source_content))`;

/** The full document row a single-document read or write returns. */
export const documentSelectColumns = [
  "id",
  "workspace_id",
  "title",
  "source_content",
  "markdown_content",
  "source_id",
  sourceSummaryExpression.as("source"),
  "external_document_id",
  "status",
  "revision",
  "failure_reason",
  "created_at",
  "updated_at",
  "retrieval_enabled",
  "retrieval_expires_at",
  "metadata",
  "enrichment",
  "page_reading",
  "source_kind",
  "source_filename",
  "source_mime_type",
  "source_storage_bucket",
  "source_storage_object",
  "source_storage_generation",
  "source_size_bytes",
  "content_size_bytes",
  "content_hash",
] as const;

/** The document row a list returns: no content, with its derived size. */
export const documentSummarySelectColumns = [
  "id",
  "workspace_id",
  "title",
  "status",
  "failure_reason",
  "created_at",
  "updated_at",
  "retrieval_enabled",
  "retrieval_expires_at",
  "metadata",
  "enrichment",
  "page_reading",
  "source_id",
  sourceSummaryExpression.as("source"),
  "external_document_id",
  "source_kind",
  "source_filename",
  "source_mime_type",
  "source_storage_bucket",
  "source_storage_object",
  "source_storage_generation",
  "source_size_bytes",
  "content_size_bytes",
  "content_hash",
  contentSizeExpression.as("content_size"),
] as const;
