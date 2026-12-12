import { z } from "zod";
import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import {
  audiencePulsePublicShareResponseSchema,
  audiencePulseShareCreateRequestSchema,
  audiencePulseShareCreateResponseSchema,
  audiencePulseShareListResponseSchema,
  audiencePulseShareParamsSchema,
  audiencePulseShareSnapshotSchema,
  audiencePulseShareSummarySchema,
} from "../../../../modules/audiencePulse/contracts/share.js";
import type { OpenApiSchemaCatalog } from "../openApiRegistry.js";

export const registerAudiencePulseShareSchemas = (registry: OpenAPIRegistry, schemas: OpenApiSchemaCatalog) => {
  const AudiencePulseShareSnapshotSchema = registry.register("AudiencePulseShareSnapshot", audiencePulseShareSnapshotSchema.extend({
    routines: schemas.AudiencePulseRoutinesSectionSchema.optional(),
  }).openapi({
    description: "A sanitised copy of one saved Audience Pulse report: counts, audited topic titles, the workspace's own routine and step names, and at most one audited summary. It carries no visitor text, no evidence, no recommendations and no conversation identifiers.",
  }));
  const AudiencePulseShareSummarySchema = registry.register("AudiencePulseShareSummary", audiencePulseShareSummarySchema);
  const AudiencePulseShareCreateRequestSchema = registry.register(
    "AudiencePulseShareCreateRequest",
    audiencePulseShareCreateRequestSchema,
  );
  const AudiencePulseShareCreateResponseSchema = registry.register(
    "AudiencePulseShareCreateResponse",
    audiencePulseShareCreateResponseSchema.extend({ share: AudiencePulseShareSummarySchema }),
  );
  const AudiencePulseShareListResponseSchema = registry.register(
    "AudiencePulseShareListResponse",
    audiencePulseShareListResponseSchema.extend({ shares: z.array(AudiencePulseShareSummarySchema) }),
  );
  const AudiencePulsePublicShareResponseSchema = registry.register(
    "AudiencePulsePublicShareResponse",
    audiencePulsePublicShareResponseSchema.extend({ report: AudiencePulseShareSnapshotSchema }),
  );
  const AudiencePulsePublicShareQuerySchema = z.object({
    preview: z.enum(["true", "false"]).optional().openapi({
      description: "`true` marks a read that is not a viewer opening the page, such as a link preview image; it does not count as a view.",
    }),
  });
  const AudiencePulsePublicShareParamsSchema = z.object({
    token: z.string().length(43).openapi({ description: "The secret from the share link." }),
  });

  Object.assign(schemas, {
    AudiencePulseShareCreateRequestSchema,
    AudiencePulseShareCreateResponseSchema,
    AudiencePulseShareListResponseSchema,
    AudiencePulsePublicShareResponseSchema,
    AudiencePulsePublicShareQuerySchema,
    AudiencePulsePublicShareParamsSchema,
    audiencePulseShareParamsSchema,
  });
};
