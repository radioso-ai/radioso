import { describe, expect, it } from "vitest";

import {
  defaultIngestionSettings,
  validateIngestionSettings,
} from "../../src/modules/settings/domain/ingestionSettings.js";

describe("ingestion settings", () => {
  it("uses the current ingestion defaults", () => {
    const defaults = defaultIngestionSettings("workspace-1");

    expect(defaults.chunkingStrategy).toBe("fixed_window");
    expect(defaults.fixedWindowChunkSize).toBe(800);
    expect(defaults.fixedWindowChunkOverlap).toBe(120);
    expect(defaults.structuredMinChunkSize).toBe(24);
    expect(defaults.structuredMaxChunkSize).toBe(220);
    expect(defaults.embeddingModel).toBe("text-embedding-3-small");
    expect(defaults.pendingEmbeddingModel).toBeNull();
    expect(defaults.documentEnrichmentEnabled).toBe(false);
    expect(defaults.pdfPageReadingEnabled).toBe(true);
  });

  it("defaults PDF page reading to on when omitted and preserves explicit updates", () => {
    const base = {
      chunkingStrategy: "fixed_window" as const,
      fixedWindowChunkSize: 800,
      fixedWindowChunkOverlap: 120,
      structuredMinChunkSize: 24,
      structuredMaxChunkSize: 220,
    };
    expect(validateIngestionSettings(base).pdfPageReadingEnabled).toBe(true);
    expect(validateIngestionSettings({ ...base, pdfPageReadingEnabled: false }).pdfPageReadingEnabled).toBe(false);
  });

  it("defaults document enrichment to off when omitted and preserves explicit updates", () => {
    expect(
      validateIngestionSettings({
        chunkingStrategy: "fixed_window",
        fixedWindowChunkSize: 800,
        fixedWindowChunkOverlap: 120,
        structuredMinChunkSize: 24,
        structuredMaxChunkSize: 220,
      }).documentEnrichmentEnabled,
    ).toBe(false);

    expect(
      validateIngestionSettings({
        chunkingStrategy: "fixed_window",
        fixedWindowChunkSize: 800,
        fixedWindowChunkOverlap: 120,
        structuredMinChunkSize: 24,
        structuredMaxChunkSize: 220,
        documentEnrichmentEnabled: true,
      }).documentEnrichmentEnabled,
    ).toBe(true);
  });

  it("defaults the manual document enrichment override to inherit", () => {
    expect(defaultIngestionSettings("workspace-1").manualDocumentEnrichmentOverride).toBe("inherit");

    expect(
      validateIngestionSettings({
        chunkingStrategy: "fixed_window",
        fixedWindowChunkSize: 800,
        fixedWindowChunkOverlap: 120,
        structuredMinChunkSize: 24,
        structuredMaxChunkSize: 220,
      }).manualDocumentEnrichmentOverride,
    ).toBe("inherit");
  });

  it.each(["inherit", "on", "off"] as const)(
    "accepts manual document enrichment override %s",
    (manualDocumentEnrichmentOverride) => {
      expect(
        validateIngestionSettings({
          chunkingStrategy: "fixed_window",
          fixedWindowChunkSize: 800,
          fixedWindowChunkOverlap: 120,
          structuredMinChunkSize: 24,
          structuredMaxChunkSize: 220,
          manualDocumentEnrichmentOverride,
        }).manualDocumentEnrichmentOverride,
      ).toBe(manualDocumentEnrichmentOverride);
    },
  );

  it("rejects an unsupported manual document enrichment override", () => {
    expect(() =>
      validateIngestionSettings({
        chunkingStrategy: "fixed_window",
        fixedWindowChunkSize: 800,
        fixedWindowChunkOverlap: 120,
        structuredMinChunkSize: 24,
        structuredMaxChunkSize: 220,
        manualDocumentEnrichmentOverride: "sometimes" as never,
      }),
    ).toThrow(/manualDocumentEnrichmentOverride/);
  });

  it.each([
    "text-embedding-3-large",
    "gemini-embedding-001",
  ] as const)("accepts supported embedding model %s", (embeddingModel) => {
    expect(
      validateIngestionSettings({
        chunkingStrategy: "fixed_window",
        fixedWindowChunkSize: 800,
        fixedWindowChunkOverlap: 120,
        structuredMinChunkSize: 24,
        structuredMaxChunkSize: 220,
        embeddingModel,
      }),
    ).toMatchObject({
      embeddingModel,
    });
  });

  it("rejects unsupported embedding models", () => {
    expect(() =>
      validateIngestionSettings({
        chunkingStrategy: "fixed_window",
        fixedWindowChunkSize: 800,
        fixedWindowChunkOverlap: 120,
        structuredMinChunkSize: 24,
        structuredMaxChunkSize: 220,
        embeddingModel: "custom-embedding-model" as never,
      }),
    ).toThrow("embeddingModel must be a supported embedding model");
  });

  it("rejects overlap values that are not smaller than chunk size", () => {
    expect(() =>
      validateIngestionSettings({
        chunkingStrategy: "fixed_window",
        fixedWindowChunkSize: 400,
        fixedWindowChunkOverlap: 400,
        structuredMinChunkSize: 24,
        structuredMaxChunkSize: 220,
      }),
    ).toThrow("fixedWindowChunkOverlap must be smaller than fixedWindowChunkSize");
  });

  it("rejects structured ranges where the minimum exceeds the maximum", () => {
    expect(() =>
      validateIngestionSettings({
        chunkingStrategy: "structured_semantic",
        fixedWindowChunkSize: 800,
        fixedWindowChunkOverlap: 120,
        structuredMinChunkSize: 300,
        structuredMaxChunkSize: 200,
      }),
    ).toThrow("structuredMinChunkSize must be less than or equal to structuredMaxChunkSize");
  });
});
