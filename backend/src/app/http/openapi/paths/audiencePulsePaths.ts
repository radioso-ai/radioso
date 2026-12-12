import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import type { OpenApiSchemas, OpenApiSecurity } from "../openApiRegistry.js";

export const registerAudiencePulsePaths = (
  registry: OpenAPIRegistry,
  schemas: OpenApiSchemas,
  security: OpenApiSecurity,
) => {
  registry.registerPath({
    method: "get",
    path: "/api/v1/quality/audience-pulse",
    tags: ["Audience Pulse"],
    summary: "Read the saved Audience Pulse report",
    description: "Returns the one saved workspace report without invoking an AI provider. Requires a browser dashboard session; bearer/API authentication is intentionally not accepted.",
    operationId: "getAudiencePulse",
    security: security.workspaceAdminSecurity,
    responses: {
      200: { description: "Saved report or no saved report", content: { "application/json": { schema: schemas.AudiencePulseReadResponseSchema } } },
      401: { description: "Browser dashboard session required", content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
      403: { description: "Caller lacks workspace.quality.read", content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
    },
  });
  registry.registerPath({
    method: "get",
    path: "/api/v1/quality/audience-pulse/refresh-status",
    tags: ["Audience Pulse"],
    summary: "Read pending Audience Pulse preparation work",
    description: "Reports whether the durable facet queue still has work for this workspace. Requires a browser dashboard session; bearer/API authentication is intentionally not accepted.",
    operationId: "getAudiencePulseRefreshStatus",
    security: security.workspaceAdminSecurity,
    responses: {
      200: { description: "Facet preparation status", content: { "application/json": { schema: schemas.AudiencePulseRefreshStatusResponseSchema } } },
      401: { description: "Browser dashboard session required", content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
      403: { description: "Caller lacks workspace.quality.read", content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
    },
  });
  registry.registerPath({
    method: "post",
    path: "/api/v1/quality/audience-pulse/evidence-anchor",
    tags: ["Audience Pulse"],
    summary: "Read a bounded authorized source window",
    description: "Reads one workspace-authorized source message and, when it occurs before the next visitor turn, its next assistant reply. Source identifiers are supplied only in the JSON request body. Requires a browser dashboard session and workspace.history.read; bearer/API authentication is intentionally not accepted.",
    operationId: "getAudiencePulseEvidenceAnchor",
    security: security.workspaceAdminSecurity,
    request: {
      body: {
        required: true,
        content: { "application/json": { schema: schemas.AudiencePulseEvidenceAnchorRequestSchema } },
      },
    },
    responses: {
      200: { description: "Bounded source and next assistant context", content: { "application/json": { schema: schemas.AudiencePulseEvidenceAnchorResponseSchema } } },
      400: { description: "Request validation failed", content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
      401: { description: "Browser dashboard session required", content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
      403: { description: "Caller lacks workspace.history.read", content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
      404: { description: "Exact source was not found in the selected workspace conversation", content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
    },
  });
  registry.registerPath({
    method: "get",
    path: "/api/v1/quality/audience-pulse/topics/{topicId}/questions",
    tags: ["Audience Pulse"],
    summary: "List every question in a saved report's topic",
    description: "Pages through the topic's questions in the census run the saved report renders, the newest first, each with its answer status. reportGeneratedAt names the report the caller shows, by its generatedAt, so a page never mixes in a report saved since. A question is shown under the same rule the report's examples follow. Requires a browser dashboard session, workspace.quality.read and workspace.history.read; bearer/API authentication is intentionally not accepted.",
    operationId: "listAudiencePulseTopicQuestions",
    security: security.workspaceAdminSecurity,
    request: {
      params: schemas.audiencePulseTopicQuestionsParamsSchema,
      query: schemas.audiencePulseTopicQuestionsQuerySchema,
    },
    responses: {
      200: { description: "One page of the topic's questions", content: { "application/json": { schema: schemas.AudiencePulseTopicQuestionPageSchema } } },
      400: { description: "Malformed topic id or page", content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
      401: { description: "Browser dashboard session required", content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
      403: { description: "Caller lacks workspace.quality.read or workspace.history.read", content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
      404: { description: "AUDIENCE_PULSE_TOPIC_NOT_IN_REPORT: the saved report is the one named and does not show this topic", content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
      409: { description: "AUDIENCE_PULSE_REPORT_CHANGED: there is no saved report, or it is not the one reportGeneratedAt names. AUDIENCE_PULSE_REPORT_PREDATES_QUESTION_LISTS: the saved report shows the topic but keeps no list of its questions; a refresh writes one", content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
    },
  });
  registry.registerPath({
    method: "get",
    path: "/api/v1/quality/audience-pulse/routines/{routineId}/stopped-runs",
    tags: ["Audience Pulse"],
    summary: "List the runs of a saved report's routine that dropped or got stuck",
    description: "Pages through the routine's dropped and stuck runs started in the saved report's period, the latest to end first, each with the conversation it ran in and the step it stopped at. stepId keeps the runs that stopped at that step. reportGeneratedAt names the report the caller shows, by its generatedAt. Requires a browser dashboard session, workspace.quality.read and workspace.history.read; bearer/API authentication is intentionally not accepted.",
    operationId: "listAudiencePulseRoutineStoppedRuns",
    security: security.workspaceAdminSecurity,
    request: {
      params: schemas.audiencePulseRoutineParamsSchema,
      query: schemas.audiencePulseRoutineStoppedRunsQuerySchema,
    },
    responses: {
      200: { description: "One page of the routine's stopped runs", content: { "application/json": { schema: schemas.AudiencePulseRoutineStoppedRunPageSchema } } },
      400: { description: "Malformed routine id, step or page", content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
      401: { description: "Browser dashboard session required", content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
      403: { description: "Caller lacks workspace.quality.read or workspace.history.read", content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
      404: { description: "AUDIENCE_PULSE_ROUTINE_NOT_IN_REPORT: the saved report is the one named and does not list this routine", content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
      409: { description: "AUDIENCE_PULSE_REPORT_CHANGED: there is no saved report, or it is not the one reportGeneratedAt names", content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
    },
  });
  registry.registerPath({
    method: "post",
    path: "/api/v1/quality/audience-pulse",
    tags: ["Audience Pulse"],
    summary: "Analyze the last 30 days of visitor questions",
    description: "Explicitly refreshes one bounded saved workspace report. This route has a dedicated durable rate limit and accepts only a browser dashboard session, never bearer/API authentication.",
    operationId: "refreshAudiencePulse",
    security: security.workspaceAdminSecurity,
    responses: {
      200: { description: "Completed, no-traffic, or retryable inference result", content: { "application/json": { schema: schemas.AudiencePulseRefreshResponseSchema } } },
      401: { description: "Browser dashboard session required", content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
      403: { description: "Caller lacks workspace.quality.read", content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
      409: { description: "A workspace refresh is already in progress", content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
      429: { description: "Refresh rate or usage capacity exceeded", content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
      503: { description: "Workspace inference capability is unavailable", content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
    },
  });

  const topicStateResponses = (permission: string) => ({
    204: { description: "Done; a repeated call that changes nothing also answers 204" },
    400: { description: "Malformed topic id or request body", content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
    401: { description: "Browser dashboard session required", content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
    403: { description: `Caller lacks ${permission}`, content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
    404: { description: "The topic, or the document, is not in the selected workspace", content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
  });
  registry.registerPath({
    method: "put",
    path: "/api/v1/quality/audience-pulse/topics/{topicId}/dismissal",
    tags: ["Audience Pulse"],
    summary: "Mark a topic \"not for us\"",
    description: "Takes the topic out of the report's content queue: the content gap reads back with dismissedAt set. No count changes, and the dismissal outlasts a refresh while the topic survives. Requires a browser dashboard session and workspace.quality.manage.",
    operationId: "dismissAudiencePulseTopic",
    security: security.workspaceAdminSecurity,
    request: { params: schemas.audiencePulseTopicParamsSchema },
    responses: topicStateResponses("workspace.quality.manage"),
  });
  registry.registerPath({
    method: "delete",
    path: "/api/v1/quality/audience-pulse/topics/{topicId}/dismissal",
    tags: ["Audience Pulse"],
    summary: "Return a dismissed topic to the content queue",
    description: "Clears the topic's dismissal. Requires a browser dashboard session and workspace.quality.manage.",
    operationId: "restoreAudiencePulseTopic",
    security: security.workspaceAdminSecurity,
    request: { params: schemas.audiencePulseTopicParamsSchema },
    responses: topicStateResponses("workspace.quality.manage"),
  });
  registry.registerPath({
    method: "post",
    path: "/api/v1/quality/audience-pulse/topics/{topicId}/drafts",
    tags: ["Audience Pulse"],
    summary: "Record a document drafted from a topic",
    description: "Links a workspace document to the topic, so the content gap reads back with latestDraft set. Deleting the document removes the link. Requires a browser dashboard session, workspace.quality.manage and workspace.documents.manage.",
    operationId: "linkAudiencePulseTopicDraft",
    security: security.workspaceAdminSecurity,
    request: {
      params: schemas.audiencePulseTopicParamsSchema,
      body: {
        required: true,
        content: { "application/json": { schema: schemas.AudiencePulseTopicDraftLinkRequestSchema } },
      },
    },
    responses: topicStateResponses("workspace.quality.manage or workspace.documents.manage"),
  });

  const shareErrors = (...entries: Array<[number, string]>) =>
    Object.fromEntries(entries.map(([status, description]) => [
      status,
      { description, content: { "application/json": { schema: schemas.ErrorResponseSchema } } },
    ]));
  registry.registerPath({
    method: "post",
    path: "/api/v1/quality/audience-pulse/shares",
    tags: ["Audience Pulse"],
    summary: "Share the saved report by public link",
    description: "Publishes a sanitised snapshot of the latest saved report behind a secret link anyone can open until it expires or is revoked. It never starts a refresh. The snapshot holds counts and topic titles, never visitor text or evidence; the model-written summary is included only when an automated review clears it. The secret is returned once, here. Requires a browser dashboard session and workspace.quality.manage; bearer/API authentication is intentionally not accepted.",
    operationId: "createAudiencePulseShare",
    security: security.workspaceAdminSecurity,
    request: {
      body: {
        required: false,
        content: { "application/json": { schema: schemas.AudiencePulseShareCreateRequestSchema } },
      },
    },
    responses: {
      201: { description: "The link's secret and its summary", content: { "application/json": { schema: schemas.AudiencePulseShareCreateResponseSchema } } },
      ...shareErrors(
        [400, "Request validation failed"],
        [401, "Browser dashboard session required"],
        [403, "Caller lacks workspace.quality.manage"],
        [404, "No saved report to share (AUDIENCE_PULSE_NOT_GENERATED)"],
        [409, "AUDIENCE_PULSE_SHARE_LIMIT_REACHED when the workspace holds 20 live links, or AUDIENCE_PULSE_SHARE_REPORT_OUTDATED when the saved report predates sharing"],
        [429, "Share creation rate exceeded"],
      ),
    },
  });
  registry.registerPath({
    method: "get",
    path: "/api/v1/quality/audience-pulse/shares",
    tags: ["Audience Pulse"],
    summary: "List live Audience Pulse share links",
    description: "Returns the workspace's links that are neither revoked nor expired, newest first. A link's secret is never returned again; each carries a four-character hint. Requires a browser dashboard session and workspace.quality.read.",
    operationId: "listAudiencePulseShares",
    security: security.workspaceAdminSecurity,
    responses: {
      200: { description: "Live share links", content: { "application/json": { schema: schemas.AudiencePulseShareListResponseSchema } } },
      ...shareErrors(
        [401, "Browser dashboard session required"],
        [403, "Caller lacks workspace.quality.read"],
      ),
    },
  });
  registry.registerPath({
    method: "delete",
    path: "/api/v1/quality/audience-pulse/shares/{shareId}",
    tags: ["Audience Pulse"],
    summary: "Revoke an Audience Pulse share link",
    description: "Ends the link at once. A repeated call, or one for a link that already expired, also answers 204. Requires a browser dashboard session and workspace.quality.manage.",
    operationId: "revokeAudiencePulseShare",
    security: security.workspaceAdminSecurity,
    request: { params: schemas.audiencePulseShareParamsSchema },
    responses: {
      204: { description: "Revoked; a repeated call also answers 204" },
      ...shareErrors(
        [400, "Malformed share id"],
        [401, "Browser dashboard session required"],
        [403, "Caller lacks workspace.quality.manage"],
        [404, "The link is not in the selected workspace"],
      ),
    },
  });
  registry.registerPath({
    method: "get",
    path: "/api/v1/public/audience-pulse-shares/{token}",
    tags: ["Audience Pulse"],
    summary: "Read a shared Audience Pulse report",
    description: "Unauthenticated: the secret in the link alone selects the share. A malformed, unknown, expired or revoked secret answers the same 404. The response is never cached or indexed.",
    operationId: "getPublicAudiencePulseShare",
    request: {
      params: schemas.AudiencePulsePublicShareParamsSchema,
      query: schemas.AudiencePulsePublicShareQuerySchema,
    },
    responses: {
      200: { description: "The shared snapshot", content: { "application/json": { schema: schemas.AudiencePulsePublicShareResponseSchema } } },
      ...shareErrors(
        [404, "The link is malformed, unknown, expired or revoked"],
        [429, "Public read rate exceeded"],
      ),
    },
  });
  registry.registerPath({
    method: "get",
    path: "/api/v1/public/audience-pulse-shares/{token}/logo",
    tags: ["Audience Pulse"],
    summary: "Read a shared report's brand logo",
    description: "Unauthenticated. The logo of the agent that brands the shared page; 404 when the link is not live or the agent has no logo.",
    operationId: "getPublicAudiencePulseShareLogo",
    request: { params: schemas.AudiencePulsePublicShareParamsSchema },
    responses: {
      200: {
        description: "Logo image",
        content: {
          "image/png": { schema: { type: "string", format: "binary" } },
          "image/jpeg": { schema: { type: "string", format: "binary" } },
          "image/webp": { schema: { type: "string", format: "binary" } },
          "image/gif": { schema: { type: "string", format: "binary" } },
        },
      },
      ...shareErrors(
        [404, "The link is not live, or its agent has no logo"],
        [429, "Public read rate exceeded"],
      ),
    },
  });
};
