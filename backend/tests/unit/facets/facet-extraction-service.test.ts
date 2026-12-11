import { describe, expect, it, vi } from "vitest";

import type {
  FacetExtractionJob,
  FacetSourceMessagePort,
  FacetExtractionInferenceFactory,
  MessageFacetRecord,
  MessageFacetRepositoryPort,
} from "../../../src/modules/facets/contracts.js";
import { FACET_EXTRACTION_PROMPT_VERSION } from "../../../src/modules/facets/services/prompt.js";
import { FacetExtractionService } from "../../../src/modules/facets/services/facetExtractionService.js";
import type { ClusteringEmbeddingPort } from "../../../src/modules/embeddingProfiles/contracts/embeddingConsumers.js";

const NOW = new Date("2026-08-04T12:00:00.000Z");

const buildJob = (overrides: Partial<FacetExtractionJob> = {}): FacetExtractionJob => ({
  id: "job-1",
  messageId: "message-1",
  workspaceId: "workspace-1",
  status: "processing",
  attemptCount: 1,
  claimedAt: NOW,
  scheduledAt: NOW,
  lastError: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...overrides,
});

const buildInferenceFactory = (facet: string): FacetExtractionInferenceFactory => ({
  create: vi.fn(async () => ({
    metadata: { capability: "rewrite" as const, provider: "openai" as const, model: "test-model" },
    complete: vi.fn(async () => ({ text: JSON.stringify({ facet }) })),
    stream: vi.fn(),
  })),
});

const buildFacets = (overrides: Partial<MessageFacetRepositoryPort> = {}): MessageFacetRepositoryPort => ({
  upsertFacet: vi.fn(async () => true),
  attachEmbedding: vi.fn(async () => undefined),
  listForWindow: vi.fn(async () => []),
  listMessageIdsMissingCurrentFacet: vi.fn(async () => []),
  ...overrides,
});

const buildMessages = (content: string | null, carriesSensitiveValue = false, routineStepReply = false): FacetSourceMessagePort => ({
  getFacetSource: vi.fn(async () => (content === null ? null : { content, carriesSensitiveValue, routineStepReply })),
});

describe("FacetExtractionService", () => {
  it("persists the facet before attempting to embed it", async () => {
    const callOrder: string[] = [];
    const facets = buildFacets({
      upsertFacet: vi.fn(async () => {
        callOrder.push("upsertFacet");
        return true;
      }),
      attachEmbedding: vi.fn(async () => {
        callOrder.push("attachEmbedding");
      }),
    });
    const embeddings: ClusteringEmbeddingPort = {
      embedForClustering: vi.fn(async () => {
        callOrder.push("embedForClustering");
        return {
          vectors: [[0.1, 0.2]],
          space: { id: "space-1", dimensions: 2, distanceMetric: "cosine" as const },
        };
      }),
    };
    const inferenceFactory = buildInferenceFactory("asking about the retreat price");
    const service = new FacetExtractionService({
      messages: buildMessages("How much does the retreat cost?"),
      facets,
      embeddings,
      inferenceFactory,
    });

    const outcome = await service.extract(buildJob());

    expect(outcome).toEqual({ status: "extracted" });
    expect(callOrder).toEqual(["upsertFacet", "embedForClustering", "attachEmbedding"]);
    expect(facets.upsertFacet).toHaveBeenCalledWith({
      messageId: "message-1",
      workspaceId: "workspace-1",
      facetText: "asking about the retreat price",
      promptVersion: FACET_EXTRACTION_PROMPT_VERSION,
    });
    expect(facets.attachEmbedding).toHaveBeenCalledWith({
      messageId: "message-1",
      embedding: [0.1, 0.2],
      embeddingProfileId: "space-1",
    });
    expect(embeddings.embedForClustering).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      texts: ["asking about the retreat price"],
      usageContext: {
        workspaceId: "workspace-1",
        messageId: "message-1",
        surface: "facet_extraction",
        operation: "embedding",
        attemptKey: "facet-embedding:job-1:1",
      },
    });
  });

  it("names the failure class when the model returns a facet the schema rejects", async () => {
    const service = new FacetExtractionService({
      messages: buildMessages("How much does the retreat cost?"),
      facets: buildFacets(),
      embeddings: { embedForClustering: vi.fn() },
      inferenceFactory: {
        create: vi.fn(async () => ({
          metadata: { capability: "rewrite" as const, provider: "openai" as const, model: "test-model" },
          complete: vi.fn(async (input: { validateResult?: (result: { text: string }) => void }) => {
            const result = { text: JSON.stringify({ facet: "x".repeat(400) }) };
            input.validateResult?.(result);
            return result;
          }),
          stream: vi.fn(),
        })),
      },
    });

    // A dead-letter report carries only the error's class, so a bare "Error" is undiagnosable.
    await expect(service.extract(buildJob())).rejects.toMatchObject({ name: "FacetExtractionValidationError" });
  });

  it("names the failure class when the embedding step returns no vector", async () => {
    const service = new FacetExtractionService({
      messages: buildMessages("How much does the retreat cost?"),
      facets: buildFacets(),
      embeddings: {
        embedForClustering: vi.fn(async () => ({ vectors: [] })),
      },
      inferenceFactory: buildInferenceFactory("asking about the retreat price"),
    });

    await expect(service.extract(buildJob())).rejects.toMatchObject({ name: "FacetEmbeddingMissingError" });
  });

  it("leaves the facet stored and retryable when the embedding step fails", async () => {
    const facets = buildFacets();
    const embeddings: ClusteringEmbeddingPort = {
      embedForClustering: vi.fn(async () => {
        throw new Error("embedding provider unavailable");
      }),
    };
    const service = new FacetExtractionService({
      messages: buildMessages("How much does the retreat cost?"),
      facets,
      embeddings,
      inferenceFactory: buildInferenceFactory("asking about the retreat price"),
    });

    await expect(service.extract(buildJob())).rejects.toThrow("embedding provider unavailable");

    expect(facets.upsertFacet).toHaveBeenCalledTimes(1);
    expect(facets.attachEmbedding).not.toHaveBeenCalled();
  });

  it("retries only the embedding step, without re-extracting, when a facet already exists at the current prompt version", async () => {
    const existing: MessageFacetRecord = {
      messageId: "message-1",
      facetText: "asking about the retreat price",
      embedding: null,
      promptVersion: FACET_EXTRACTION_PROMPT_VERSION,
      embeddingProfileId: null,
    };
    const facets = buildFacets({
      listForWindow: vi.fn(async () => [existing]),
    });
    const embeddings: ClusteringEmbeddingPort = {
      embedForClustering: vi.fn(async () => ({
        vectors: [[0.4, 0.5]],
        space: { id: "space-1", dimensions: 2, distanceMetric: "cosine" as const },
      })),
    };
    const messages = buildMessages("should never be read on a retry");
    const inferenceFactory = buildInferenceFactory("should never be called on a retry");
    const service = new FacetExtractionService({ messages, facets, embeddings, inferenceFactory });

    const outcome = await service.extract(buildJob({ attemptCount: 2 }));

    expect(outcome).toEqual({ status: "extracted" });
    expect(messages.getFacetSource).not.toHaveBeenCalled();
    expect(inferenceFactory.create).not.toHaveBeenCalled();
    expect(facets.upsertFacet).not.toHaveBeenCalled();
    expect(facets.attachEmbedding).toHaveBeenCalledWith({
      messageId: "message-1",
      embedding: [0.4, 0.5],
      embeddingProfileId: "space-1",
    });
  });

  it("refreshes the embedding without re-extracting when a facet is already stored", async () => {
    const existing: MessageFacetRecord = {
      messageId: "message-1",
      facetText: "asking about the retreat price",
      embedding: [0.4, 0.5],
      promptVersion: FACET_EXTRACTION_PROMPT_VERSION,
      embeddingProfileId: "space-1",
    };
    const facets = buildFacets({ listForWindow: vi.fn(async () => [existing]) });
    const embeddings: ClusteringEmbeddingPort = {
      embedForClustering: vi.fn(async () => ({
        vectors: [[0.7, 0.8]],
        space: { id: "space-2", dimensions: 2, distanceMetric: "cosine" as const },
      })),
    };
    const messages = buildMessages("should never be read");
    const inferenceFactory = buildInferenceFactory("should never be called");
    const service = new FacetExtractionService({ messages, facets, embeddings, inferenceFactory });

    const outcome = await service.extract(buildJob());

    expect(outcome).toEqual({ status: "extracted" });
    expect(embeddings.embedForClustering).toHaveBeenCalledWith({
      workspaceId: "workspace-1",
      texts: ["asking about the retreat price"],
      usageContext: {
        workspaceId: "workspace-1",
        messageId: "message-1",
        surface: "facet_extraction",
        operation: "embedding",
        attemptKey: "facet-embedding:job-1:1",
      },
    });
    expect(facets.upsertFacet).not.toHaveBeenCalled();
    expect(facets.attachEmbedding).toHaveBeenCalledWith({
      messageId: "message-1",
      embedding: [0.7, 0.8],
      embeddingProfileId: "space-2",
    });
  });

  it("skips without calling the model when the source message no longer exists", async () => {
    const facets = buildFacets();
    const embeddings: ClusteringEmbeddingPort = { embedForClustering: vi.fn() };
    const inferenceFactory = buildInferenceFactory("unused");
    const service = new FacetExtractionService({
      messages: buildMessages(null),
      facets,
      embeddings,
      inferenceFactory,
    });

    const outcome = await service.extract(buildJob());

    expect(outcome).toEqual({ status: "skipped", reason: "message_not_found" });
    expect(inferenceFactory.create).not.toHaveBeenCalled();
    expect(facets.upsertFacet).not.toHaveBeenCalled();
    expect(embeddings.embedForClustering).not.toHaveBeenCalled();
  });

  it("skips without persisting when the message content is empty", async () => {
    const facets = buildFacets();
    const embeddings: ClusteringEmbeddingPort = { embedForClustering: vi.fn() };
    const inferenceFactory = buildInferenceFactory("unused");
    const service = new FacetExtractionService({
      messages: buildMessages("   "),
      facets,
      embeddings,
      inferenceFactory,
    });

    const outcome = await service.extract(buildJob());

    expect(outcome).toEqual({ status: "skipped", reason: "empty_message" });
    expect(inferenceFactory.create).not.toHaveBeenCalled();
    expect(facets.upsertFacet).not.toHaveBeenCalled();
  });

  it("skips a message of a turn whose routine held a sensitive value, without sending it to the model (#1543)", async () => {
    const facets = buildFacets();
    const embeddings: ClusteringEmbeddingPort = { embedForClustering: vi.fn() };
    const inferenceFactory = buildInferenceFactory("unused");
    const service = new FacetExtractionService({
      messages: buildMessages("I tore a ligament", true),
      facets,
      embeddings,
      inferenceFactory,
    });

    const outcome = await service.extract(buildJob());

    expect(outcome).toEqual({ status: "skipped", reason: "sensitive_value" });
    expect(inferenceFactory.create).not.toHaveBeenCalled();
    expect(facets.upsertFacet).not.toHaveBeenCalled();
  });

  it("skips a reply to a running routine's step, without sending it to the model (#2029)", async () => {
    const facets = buildFacets();
    const embeddings: ClusteringEmbeddingPort = { embedForClustering: vi.fn() };
    const inferenceFactory = buildInferenceFactory("unused");
    const service = new FacetExtractionService({
      messages: buildMessages("sam@visitor.example", false, true),
      facets,
      embeddings,
      inferenceFactory,
    });

    const outcome = await service.extract(buildJob());

    expect(outcome).toEqual({ status: "skipped", reason: "routine_step_reply" });
    expect(inferenceFactory.create).not.toHaveBeenCalled();
    expect(facets.upsertFacet).not.toHaveBeenCalled();
  });

  it("skips, without embedding, a facet the store refuses because the turn marked its message while it was extracted", async () => {
    const facets = buildFacets({ upsertFacet: vi.fn(async () => false) });
    const embeddings: ClusteringEmbeddingPort = { embedForClustering: vi.fn() };
    const service = new FacetExtractionService({
      messages: buildMessages("I tore a ligament"),
      facets,
      embeddings,
      inferenceFactory: buildInferenceFactory("asking about an injury"),
    });

    const outcome = await service.extract(buildJob());

    expect(outcome).toEqual({ status: "skipped", reason: "message_unavailable" });
    expect(embeddings.embedForClustering).not.toHaveBeenCalled();
  });
});
