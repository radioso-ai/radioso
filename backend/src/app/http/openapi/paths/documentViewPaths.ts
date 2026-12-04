import { z } from "zod";
import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import type { OpenApiSchemas, OpenApiSecurity } from "../openApiRegistry.js";

const errorResponse = (description: string, schemas: OpenApiSchemas) => ({
  description,
  content: { "application/json": { schema: schemas.ErrorResponseSchema } },
});

const readFromPageImage = (kind: "table" | "figure", description: string) => z.object({
  kind: z.literal(kind),
  description: z.string().openapi({ description }),
  markdown: z.string(),
}).openapi({ description: `A ${kind} read from the page's image, as the reading added it to the text.` });

const registerDocumentReadingSchema = (registry: OpenAPIRegistry) => {
  const section = registry.register(
    "DocumentReadingSection",
    z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("text"), text: z.string() }).openapi({
        description: "Text extracted from the file (a PDF's text layer, a DOCX's or a text file's text): plain text, its line breaks kept, never Markdown.",
      }),
      z.object({ kind: z.literal("markdown"), markdown: z.string() }).openapi({
        description: "Markdown its author wrote (a Markdown file, a crawled page, a connector's document, typed text) or Radioso wrote from a spreadsheet.",
      }),
      readFromPageImage("table", "Always empty: a table has no description."),
      readFromPageImage("figure", "One sentence saying what the figure shows; empty when the reading gave none."),
      z.object({ kind: z.literal("picture"), imageId: z.string().uuid() }).openapi({
        description: "A stored picture of the document, at its place in the text: the `id` of one of the detail's `images`.",
      }),
    ]),
  );
  return registry.register(
    "DocumentReading",
    z.object({
      documentId: z.string().uuid(),
      pages: z.array(z.object({
        pageNumber: z.number().int().positive().nullable().openapi({
          description: "Null for a document whose stored text has no pages; it then has exactly one entry.",
        }),
        sections: z.array(section),
      })).min(1),
    }),
  );
};

/**
 * The two views of a document an operator opens from its detail: the file it was uploaded as, and
 * its text as the agent reads it. Split out of documentsPaths.ts, which is at its file-size
 * baseline.
 */
export const registerDocumentViewPaths = (
  registry: OpenAPIRegistry,
  schemas: OpenApiSchemas,
  security: OpenApiSecurity,
) => {
  const DocumentReadingSchema = registerDocumentReadingSchema(registry);

  registry.registerPath({
    method: "get",
    path: "/api/v1/document/{documentId}/original",
    tags: ["Documents"],
    summary: "Download a document's uploaded file",
    description: [
      "The file the document was uploaded as, byte for byte; the detail's `original` says whether there is one.",
      "`Content-Type` is `application/pdf` when the bytes are a PDF and `application/octet-stream` otherwise, whatever type the upload declared;",
      "the response is always an attachment (`Content-Disposition: attachment` with the file's name), with `X-Content-Type-Options: nosniff`,",
      "`Content-Security-Policy: sandbox; default-src 'none'` and `Cache-Control: private, no-store`.",
    ].join(" "),
    operationId: "getDocumentOriginal",
    security: [{ [security.bearerAuthScheme.name]: [] }],
    request: { params: schemas.documentParamsSchema },
    responses: {
      200: {
        description: "The uploaded file",
        content: {
          "application/pdf": { schema: { type: "string", format: "binary" } },
          "application/octet-stream": { schema: { type: "string", format: "binary" } },
        },
      },
      401: errorResponse("Authentication required", schemas),
      404: errorResponse("The document does not exist, or it keeps no uploaded file (a crawled page, a connector's document, typed text)", schemas),
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/document/{documentId}/reading",
    tags: ["Documents"],
    summary: "Read a document's text as the agent reads it",
    description: [
      "The stored text the document's chunks are cut from, in sections: an uploaded PDF whose pages were read comes page by page,",
      "with each table and figure read from a page's image as its own section; extracted text is plain text and authored text is Markdown.",
      "Each stored picture the text shows sits at its place as a `picture` section, except in a Markdown file, which shows its pictures in its own Markdown.",
      "A document's main picture and its site-wide pictures are listed in the detail's `images` only.",
    ].join(" "),
    operationId: "getDocumentReading",
    security: [{ [security.bearerAuthScheme.name]: [] }],
    request: { params: schemas.documentParamsSchema },
    responses: {
      200: { description: "The document's text as the agent reads it", content: { "application/json": { schema: DocumentReadingSchema } } },
      401: errorResponse("Authentication required", schemas),
      404: errorResponse("Document not found", schemas),
    },
  });
};
