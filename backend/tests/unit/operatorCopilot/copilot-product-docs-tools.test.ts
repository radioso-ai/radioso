import { describe, expect, it, vi } from "vitest";

import {
  createProductDocsCopilotTools,
  type CopilotProductDocsPort,
} from "../../../src/modules/operatorCopilot/tools/productDocs.js";
import type { ProductDoc } from "../../../src/modules/productDocs/public.js";
import { ProductDocsService } from "../../../src/modules/productDocs/public.js";

const context = {
  workspaceId: "workspace-1",
  accountId: "account-1",
  operatorUserId: "operator-1",
  surface: "dashboard" as const,
  currentAuthorization: { hasAllPermissions: vi.fn(async () => true) },
  pageContext: { view: "other" as const, agentId: null, conversationId: null, selection: null, entities: [] },
};

const descriptors = createProductDocsCopilotTools({ productDocs: new ProductDocsService() });
const [indexDescriptor, pageDescriptor] = descriptors;

// The inline-versus-outline decision depends on page size, so those tests read fixture pages rather
// than the real corpus, which grows whenever someone edits the docs.
const fixturePage = (slug: string, bodyChars: number, sectionCount: number): ProductDoc => ({
  slug,
  url: `https://docs.example/${slug}`,
  title: "Fixture page",
  description: "A page built for the test.",
  section: "guides",
  lastUpdated: null,
  headings: Array.from({ length: sectionCount }, (_, index) => `Part ${index + 1}`),
  intro: "Intro text.",
  sections: Array.from({ length: sectionCount }, (_, index) => ({
    id: `part-${index + 1}`,
    heading: `Part ${index + 1}`,
    body: "x".repeat(bodyChars),
  })),
});

const fixtureTools = (pages: readonly ProductDoc[]) => {
  const port: CopilotProductDocsPort = {
    list: () => pages,
    read: (slug) => pages.find((page) => page.slug === slug) ?? null,
    readSection: (slug, id) => pages.find((page) => page.slug === slug)?.sections.find((s) => s.id === id) ?? null,
  };
  const [, fixturePageDescriptor] = createProductDocsCopilotTools({ productDocs: port });
  return (input: { slug: string; section?: string }) =>
    fixturePageDescriptor.createTool(context).invoke(input, {} as never) as Promise<Record<string, any>>;
};

const invokeIndex = () => indexDescriptor.createTool(context).invoke({}, {} as never) as Promise<Record<string, any>>;
const invokePage = (input: { slug: string; section?: string }) =>
  pageDescriptor.createTool(context).invoke(input, {} as never) as Promise<Record<string, any>>;

describe("product documentation copilot tools", () => {
  it("declares two free reads governed by the lowest workspace permission", () => {
    expect(descriptors.map((descriptor) => descriptor.name)).toEqual(["product_docs", "product_doc_page"]);
    for (const descriptor of descriptors) {
      expect(descriptor.shape).toBe("read");
      expect(descriptor.verificationCost({})).toBe(0);
      expect(descriptor.requiredPermissions).toEqual(["workspace.summary.read"]);
      expect(descriptor.dashboardSubject).toEqual({ type: "documentation" });
    }
  });

  it("separates itself from the workspace's own documents in both descriptions", () => {
    for (const descriptor of descriptors) {
      expect(descriptor.description).toContain("document_search");
    }
  });

  it("lists every page with the slug and headings needed to choose one", async () => {
    const result = await invokeIndex();

    expect(result.pages.length).toBeGreaterThan(20);
    const mcpPage = result.pages.find((listed: Record<string, unknown>) => listed.slug === "guides/mcp-server");
    expect(mcpPage.url).toBe("https://docs.radioso.ai/guides/mcp-server");
    expect(mcpPage.headings.length).toBeGreaterThan(0);
  });

  it("reads a whole short page in one call", async () => {
    const read = fixtureTools([fixturePage("guides/short", 600, 3)]);
    const result = await read({ slug: "guides/short" });

    expect(result.found).toBe(true);
    expect(result.page.sections).toHaveLength(3);
    expect(result.page.sectionsOmitted).toBeUndefined();
    expect(result.page.sections[0].body).toHaveLength(600);
  });

  it("returns a long page as an outline, then serves its sections individually", async () => {
    const read = fixtureTools([fixturePage("guides/long", 4_000, 6)]);
    const outline = await read({ slug: "guides/long" });

    expect(outline.found).toBe(true);
    expect(outline.page.sections).toEqual([]);
    expect(outline.page.sectionsOmitted).toHaveLength(6);

    const section = await read({ slug: "guides/long", section: outline.page.sectionsOmitted[0].id });
    expect(section.found).toBe(true);
    expect(section.page.sections).toHaveLength(1);
  });

  it("names the pages that exist when a slug does not resolve", async () => {
    const result = await invokePage({ slug: "guides/imagined-page" });

    expect(result.found).toBe(false);
    expect(result.availableSlugs).toContain("guides/mcp-server");
  });

  it("names the sections that exist when a section does not resolve", async () => {
    const result = await invokePage({ slug: "guides/mcp-server", section: "imagined-section" });

    expect(result.found).toBe(false);
    expect(result.availableSections.length).toBeGreaterThan(0);
  });

  it("accepts the URL path a reader would copy out of the portal", async () => {
    const result = await invokePage({ slug: "/guides/mcp-server" });

    expect(result.page.slug).toBe("guides/mcp-server");
  });
});
