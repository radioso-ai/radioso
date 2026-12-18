import { z } from "zod";
import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import {
  briefSourceKinds,
  documentFailures,
  firstAnswerClosedReasons,
  slotOrigins,
  slotStatuses,
  sourceReadingStates,
} from "../../../../modules/onboarding/public.js";
import type { OpenApiSchemas, OpenApiSecurity } from "../openApiRegistry.js";
import {
  addOnboardingSourceSchema,
  recordOnboardingAnswerSchema,
  startOnboardingBriefSchema,
  syncOnboardingBriefSchema,
} from "../../routes/onboardingRoutes.js";

const TAGS = ["Onboarding"];
const BriefParams = z.object({ briefId: z.string().uuid() });

const registerOnboardingSchemas = (registry: OpenAPIRegistry, schemas: OpenApiSchemas) => {
  const SourceSchema = z.object({
    id: z.string().uuid(),
    kind: z.enum(briefSourceKinds),
    submittedAt: z.string().datetime(),
    beforeFirstQuestion: z.boolean().openapi({ description: "Given before the first question was answered; the first answer waits for such a file to be read." }),
    state: z.enum(sourceReadingStates).openapi({ description: "How far the source has been read." }),
    website: z.object({
      url: z.string().nullable(),
      crawlJobId: z.string().uuid().nullable().openapi({ description: "Null until the crawl starts: up to a minute after the site is given, or as soon as the first question is ranked." }),
      pagesReady: z.number().int().min(0),
      pagesKnown: z.number().int().min(0),
      limitedByPlan: z.boolean().openapi({ description: "The crawl stopped at the page limit the plan's documents set." }),
      rankedUrls: z.array(z.string()).nullable().openapi({ description: "The pages ranked for the first question, read first; null until ranked." }),
    }).nullable(),
    document: z.object({
      documentId: z.string().uuid(),
      title: z.string(),
      status: z.enum(["processing", "ready", "failed"]),
      failure: z.enum(documentFailures).nullable().openapi({ description: "Why a failed document is unreadable: `empty_content` for a file with no text layer, such as a scanned PDF." }),
    }).nullable(),
  });
  const SlotSchema = z.object({
    key: z.string(),
    status: z.enum(slotStatuses),
    origin: z.enum(slotOrigins),
    value: z.unknown().openapi({ description: "The slot's typed value; its shape follows the key." }),
    sourceRef: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("page"), documentId: z.string().uuid().nullable(), url: z.string() }),
      z.object({ kind: z.literal("document"), documentId: z.string().uuid(), page: z.number().int().positive().nullable() }),
      z.object({ kind: z.literal("operator"), copilotMessageId: z.string().uuid().nullable() }),
    ]).nullable(),
    updatedAt: z.string().datetime(),
  });
  const WaitSchema = z.object({
    kind: z.enum(["first_question", "crawl_start", "ranking", "ranked_pages", "crawl", "document"]),
    sourceId: z.string().uuid().optional(),
    pending: z.number().int().min(0).optional().openapi({ description: "With kind ranked_pages: ranked pages not read yet." }),
    pagesReady: z.number().int().min(0).optional(),
    pagesNeeded: z.number().int().min(0).optional().openapi({ description: "With kind crawl: the ready pages an unranked site needs before the first answer runs." }),
    documentId: z.string().uuid().optional(),
  });
  const BriefSchema = registry.register("OnboardingBrief", z.object({
    id: z.string().uuid(),
    agentId: z.string().uuid(),
    version: z.number().int().min(1).openapi({ description: "Bumped by every source or slot write." }),
    operatorLanguage: z.string().nullable(),
    agentLanguage: z.string().nullable().openapi({ description: "The language the first material is written in, once the first read detects it." }),
    copilotConversationId: z.string().uuid().nullable(),
    signed: z.boolean(),
    setupCompleted: z.boolean(),
    sources: z.array(SourceSchema),
    slots: z.array(SlotSchema),
    firstAnswer: z.object({
      state: z.enum(["open", "waiting", "closed", "answered"]),
      waitingFor: z.array(WaitSchema).optional(),
      reason: z.enum(firstAnswerClosedReasons).optional(),
    }).openapi({ description: "Whether the draft's first answer can run. `open` until a sync enqueues it; `answered` once the `first_answer` slot holds it." }),
    outcomes: z.array(schemas.SetupOutcomeSchema),
    waiting: z.array(z.object({
      kind: z.enum(["source", "ranking", "first_answer"]),
      sourceId: z.string().uuid().optional(),
    })).openapi({ description: "What still moves without the operator; while it is not empty, sync again." }),
  }));
  return {
    BriefSchema,
    BriefResponseSchema: registry.register("OnboardingBriefResponse", z.object({ brief: BriefSchema })),
    AddSourceResponseSchema: registry.register("AddOnboardingSourceResponse", z.object({ sourceIds: z.array(z.string().uuid()), brief: BriefSchema })),
    StartRequestSchema: registry.register("StartOnboardingBriefRequest", startOnboardingBriefSchema),
    AddSourceRequestSchema: registry.register("AddOnboardingSourceRequest", addOnboardingSourceSchema),
    AnswerRequestSchema: registry.register("RecordOnboardingAnswerRequest", recordOnboardingAnswerSchema),
    SyncRequestSchema: registry.register("SyncOnboardingBriefRequest", syncOnboardingBriefSchema),
  };
};

/** The onboarding brief: session-only, bound to the teammate who starts it. */
export const registerOnboardingPaths = (registry: OpenAPIRegistry, schemas: OpenApiSchemas, security: OpenApiSecurity) => {
  const onboarding = registerOnboardingSchemas(registry, schemas);
  const json = (schema: z.ZodTypeAny) => ({ "application/json": { schema } });
  const errorResponse = (description: string) => ({ description, content: json(schemas.ErrorResponseSchema) });
  const common = {
    401: errorResponse("Workspace session required"),
    403: errorResponse("Caller lacks the workspace permission"),
  };
  const briefResponse = (description: string) => ({ description, content: json(onboarding.BriefResponseSchema) });

  registry.registerPath({
    method: "post",
    path: "/api/v1/onboarding/briefs",
    tags: TAGS,
    summary: "Start an onboarding brief",
    description: "Opens the agent's brief, bound to the signed-in teammate, or returns the one the agent already has.",
    operationId: "startOnboardingBrief",
    security: security.workspaceAdminSecurity,
    request: { body: { required: true, content: json(onboarding.StartRequestSchema) } },
    responses: {
      200: briefResponse("The agent's existing brief"),
      201: briefResponse("A new brief"),
      400: errorResponse("Invalid request body"),
      ...common,
      404: errorResponse("No such agent, or no default agent"),
    },
  });

  registry.registerPath({
    method: "get",
    path: "/api/v1/onboarding/briefs/{briefId}",
    tags: TAGS,
    summary: "Read an onboarding brief",
    description: "The brief's sources and how far each is read, its slots, whether the first answer can run, and the setup outcomes. Reads only; sync advances it.",
    operationId: "getOnboardingBrief",
    security: security.workspaceAdminSecurity,
    request: { params: BriefParams },
    responses: { 200: briefResponse("The brief"), 400: errorResponse("Invalid brief id"), ...common, 404: errorResponse("Not a brief of this workspace") },
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/onboarding/briefs/{briefId}/sources",
    tags: TAGS,
    summary: "Add a source to an onboarding brief",
    description: "A public site, files already uploaded through `POST /api/v1/document/import`, pasted text, or `tell_myself`. A site's key pages are read at once; its crawl starts when the first question is ranked or after a minute, whichever comes first, capped below the plan's remaining documents.",
    operationId: "addOnboardingSource",
    security: security.workspaceAdminSecurity,
    request: { params: BriefParams, body: { required: true, content: json(onboarding.AddSourceRequestSchema) } },
    responses: {
      201: { description: "The sources added, and the brief", content: json(onboarding.AddSourceResponseSchema) },
      400: errorResponse("Invalid body, or a URL that is not a public website"),
      ...common,
      404: errorResponse("Not a brief or a document of this workspace"),
      409: errorResponse("The brief is signed, or website crawling is turned off (`website_crawling_disabled`)"),
      429: errorResponse("Three sites an hour per brief, or the plan's documents are used up"),
    },
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/onboarding/briefs/{briefId}/answers",
    tags: TAGS,
    summary: "Answer an onboarding question",
    description: "Records the operator's answer to `first_question`, `procedure` or `notes`, or skips it. The first question ranks each site's pages for the crawl.",
    operationId: "recordOnboardingAnswer",
    security: security.workspaceAdminSecurity,
    request: { params: BriefParams, body: { required: true, content: json(onboarding.AnswerRequestSchema) } },
    responses: { 200: briefResponse("The brief"), 400: errorResponse("Invalid body"), ...common, 404: errorResponse("Not a brief of this workspace"), 409: errorResponse("The brief is signed") },
  });

  registry.registerPath({
    method: "post",
    path: "/api/v1/onboarding/briefs/{briefId}/sync",
    tags: TAGS,
    summary: "Sync an onboarding brief",
    description: "Reconciles the brief with what the workers have read: enqueues the first read for newly ready files and the first answer once it can run, and records each setup outcome's change once. Idempotent; call it while `waiting` is not empty.",
    operationId: "syncOnboardingBrief",
    security: security.workspaceAdminSecurity,
    request: { params: BriefParams, body: { required: true, content: json(onboarding.SyncRequestSchema) } },
    responses: { 200: briefResponse("The brief"), 400: errorResponse("Invalid brief id or body"), ...common, 404: errorResponse("Not a brief of this workspace"), 429: errorResponse("Sync rate limit exceeded") },
  });
};
