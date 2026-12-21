import { z } from "zod";
import { handOffTargets, noticeRefusalReasons, setupOutcomeDetailKinds, setupOutcomeIds, setupOutcomeStates } from "../../../../modules/onboarding/contracts/setupOutcomes.js";
import {
  emailVerificationResendSchema,
  emailVerificationVerifySchema,
  invitationAcceptSchema,
  invitationTokenParamsSchema,
  loginSchema,
  passwordResetConfirmSchema,
  passwordResetRequestSchema,
  profileUpdateSchema,
  registerSchema,
} from "../../routes/authRoutes.js";
import {
  accountInvitationParamsSchema,
  accountMembershipParamsSchema,
  accountSwitchSchema,
  createAccountSchema,
  createAccountInvitationSchema,
  renameAccountSchema,
  updateMembershipRoleSchema,
  workspaceGrantParamsSchema,
  workspaceGrantSchema,
} from "../../routes/accountUserRoutes.js";
import {
  createWorkspaceSchema,
  renameWorkspaceSchema,
  updateWorkspaceSetupStateSchema,
  workspaceKeyParamsSchema,
  workspaceParamsSchema,
} from "../../routes/workspaceRoutes.js";
import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";
import type { OpenApiSchemaCatalog } from "../openApiRegistry.js";

export const registerIdentitySchemas = (registry: OpenAPIRegistry, schemas: OpenApiSchemaCatalog) => {
  const RegistrationAvailabilityResponseSchema = registry.register(
    "RegistrationAvailabilityResponse",
    z.object({ available: z.boolean() }),
  );
  const displayNameSchema = z.string().nullable().openapi({
    description: "The name the person chose for themselves, or null when they have not set one.",
  });

  const RegisterResponseSchema = registry.register(
    "RegisterResponse",
    z.object({
      userId: z.string().uuid(),
      displayName: displayNameSchema,
      accountId: z.string().uuid(),
      organizationName: z.string(),
      workspaceId: z.string().uuid(),
      workspaceName: z.string(),
      workspacePublicRouteKey: z.string(),
      requiresEmailVerification: z.boolean(),
      developmentVerificationUrl: z.string().url().optional().openapi({
        description: "Development-only verification URL. Absent unless explicitly enabled in a development runtime.",
      }),
    }),
  );

  const LoginResponseSchema = registry.register(
    "LoginResponse",
    z.object({
      userId: z.string().uuid(),
      displayName: displayNameSchema,
      accountId: z.string().uuid(),
      organizationName: z.string(),
      workspaceId: z.string().uuid(),
      workspaceName: z.string(),
      workspacePublicRouteKey: z.string(),
    }),
  );

  const AcceptedResponseSchema = registry.register(
    "AcceptedResponse",
    z.object({
      accepted: z.literal(true),
    }),
  );

  const PasswordResetConfirmResponseSchema = registry.register(
    "PasswordResetConfirmResponse",
    LoginResponseSchema.extend({
      email: z.string().email(),
    }),
  );

  const SessionResponseSchema = registry.register(
    "SessionResponse",
    LoginResponseSchema.extend({
      email: z.string().email(),
    }),
  );

  const UserProfileSchema = registry.register(
    "UserProfile",
    z.object({
      userId: z.string().uuid(),
      email: z.string().email(),
      displayName: displayNameSchema,
    }),
  );

  const EmailVerificationVerifyResponseSchema = registry.register(
    "EmailVerificationVerifyResponse",
    z.object({
      verified: z.literal(true),
    }),
  );
  const PendingRegistrationSessionResponseSchema = registry.register(
    "PendingRegistrationSessionResponse",
    z.object({ ready: z.boolean() }),
  );

  const WorkspaceSchema = registry.register(
    "Workspace",
    z.object({
      id: z.string().uuid(),
      accountId: z.string().uuid(),
      name: z.string(),
      publicRouteKey: z.string(),
      createdAt: z.string().datetime(),
      updatedAt: z.string().datetime(),
    }),
  );

  const WorkspaceRouteResolutionResponseSchema = registry.register(
    "WorkspaceRouteResolutionResponse",
    z.object({
      workspaceKey: z.string(),
      workspaceId: z.string().uuid(),
      workspaceName: z.string(),
      accountId: z.string().uuid(),
      organizationName: z.string(),
      realtimeEnabled: z.boolean(),
    }),
  );

  const WorkspaceListResponseSchema = registry.register(
    "WorkspaceListResponse",
    z.object({
      workspaces: z.array(WorkspaceSchema),
    }),
  );

  const legacyStep = (description: string) => ({ deprecated: true, description: `Deprecated: computed from the setup outcomes. ${description}` });
  const SetupOutcomeSchema = registry.register(
    "SetupOutcome",
    z.object({
      id: z.enum(setupOutcomeIds).openapi({ description: "job_description_signed, material_read, hand_off_tested, live, or first_conversation." }),
      state: z.enum(setupOutcomeStates),
      detail: z.object({
        kind: z.enum(setupOutcomeDetailKinds),
        pagesReady: z.number().int().min(0).optional().openapi({ description: "With kind reading: pages read so far." }),
        pagesKnown: z.number().int().min(0).optional().openapi({ description: "With kind reading: pages found so far." }),
        documentId: z.string().uuid().optional().openapi({ description: "With kind processing_file: the document still being read." }),
        to: z.enum(handOffTargets).optional().openapi({ description: "With kind destination_only: where notices go. owner is mail to the workspace owner, recipients is mail to the addresses set on the agent, either with _and_webhook when a webhook is set too, and webhook is a webhook with no address to mail." }),
        reason: z.enum(noticeRefusalReasons).optional().openapi({ description: "With kind notice_refused: why the notice was not sent." }),
      }).nullable().openapi({ description: "A typed description of what the outcome looks like now; null when the state says it all." }),
    }),
  );

  const WorkspaceSetupStateSchema = registry.register(
    "WorkspaceSetupState",
    z.object({
      purpose: z.string().nullable(),
      dismissed: z.boolean(),
      skippedSteps: z.array(z.enum(["purpose", "documents", "conversation", "directives_or_routines", "notify_destination", "credential"])).openapi(legacyStep("Read skippedOutcomes.")),
      skippedOutcomes: z.array(z.enum(setupOutcomeIds)).openapi({ description: "Outcomes the operator chose to skip. An outcome that is done is never offered, skipped or not." }),
      shouldShowFirstRun: z.boolean().openapi({ description: "True while onboarding.state is eligible or open." }),
      hasDirectivesOrRoutines: z.boolean(),
      hasNotifyDestination: z.boolean().openapi(legacyStep("True when the hand_off_tested outcome has a destination, the workspace owner included.")),
      hasNotifyDeliveryConfirmed: z.boolean().openapi(legacyStep("True when hand-off tested reads notice_sent, received, or webhook_delivered: the latest notice to the current destination went out, or was confirmed or delivered.")),
      hasCredential: z.boolean(),
      agentId: z.string().uuid().nullable().openapi({ description: "The agent the outcomes describe: the agent of the workspace's open onboarding brief, else its default agent." }),
      outcomes: z.array(SetupOutcomeSchema).openapi({ description: "The five setup outcomes in flow order." }),
      onboarding: z.object({
        state: z.enum(["eligible", "open", "done", "ineligible"]),
        briefId: z.string().uuid().nullable(),
      }).openapi({ description: "eligible: a workspace nothing has happened in. open: an onboarding brief is in progress. done: its first conversation was confirmed. ineligible: dismissed, already live, or already talked to." }),
    }),
  );
  const UpdateWorkspaceSetupStateRequestSchema = registry.register("UpdateWorkspaceSetupStateRequest", updateWorkspaceSetupStateSchema);

  const WorkspaceSummaryResponseSchema = registry.register(
    "WorkspaceSummaryResponse",
    z.object({
      documentCount: z.number().int().min(0),
      readyDocumentCount: z.number().int().min(0),
      pendingDocumentCount: z.number().int().min(0),
      sampleDocumentCount: z.number().int().min(0),
      sampleDocumentSlugs: z.array(z.string()),
      conversationCount: z.number().int().min(0),
      hasDocuments: z.boolean(),
      hasPendingDocuments: z.boolean(),
      hasReadyDocuments: z.boolean(),
      hasCompletedChat: z.boolean().openapi({ description: "True when a production conversation on the hosted link or the website embed got a reply from the agent. Test Chat, Ray's probe turns, API channels and a teammate's replies do not count." }),
      sampleDocumentsImported: z.boolean(),
      websiteCrawlerEnabled: z.boolean(),
      setup: WorkspaceSetupStateSchema,
      llmConfigured: z.boolean().openapi({
        description: "Whether the platform's chat model can run for this workspace: the chat provider and model this deployment runs Ray and starter pack drafting on, with a readable API key for that provider (the workspace's own or the deployment's) and any base URL it needs. The provider the workspace chose for its own agents does not change it. Checked without calling the model, so a key the provider would reject still counts. When false, Ray reports itself unavailable with reason no_llm_capability, and starter pack drafting returns 503 provider_misconfigured naming the provider whose key is missing.",
      }),
    }),
  );

  const RegisterRequestSchema = registry.register("RegisterRequest", registerSchema);
  const CreateAccountRequestSchema = registry.register("CreateAccountRequest", createAccountSchema);
  const LoginRequestSchema = registry.register("LoginRequest", loginSchema);
  const PasswordResetRequestSchema = registry.register("PasswordResetRequest", passwordResetRequestSchema);
  const PasswordResetConfirmRequestSchema = registry.register("PasswordResetConfirmRequest", passwordResetConfirmSchema);
  const EmailVerificationVerifyRequestSchema = registry.register("EmailVerificationVerifyRequest", emailVerificationVerifySchema);
  const EmailVerificationResendRequestSchema = registry.register("EmailVerificationResendRequest", emailVerificationResendSchema);
  const InvitationAcceptRequestSchema = registry.register("InvitationAcceptRequest", invitationAcceptSchema);
  const UserProfileUpdateRequestSchema = registry.register("UserProfileUpdateRequest", profileUpdateSchema);
  const AccountInvitationCreateRequestSchema = registry.register("AccountInvitationCreateRequest", createAccountInvitationSchema);
  const AccountMembershipRoleUpdateRequestSchema = registry.register("AccountMembershipRoleUpdateRequest", updateMembershipRoleSchema);
  const OrganizationRenameRequestSchema = registry.register("OrganizationRenameRequest", renameAccountSchema);
  const OrganizationRenameResponseSchema = registry.register(
    "OrganizationRenameResponse",
    z.object({
      accountId: z.string().uuid(),
      organizationName: z.string(),
    }),
  );
  const WorkspaceGrantRequestSchema = registry.register("WorkspaceGrantRequest", workspaceGrantSchema);
  const WorkspaceCreateRequestSchema = registry.register("WorkspaceCreateRequest", createWorkspaceSchema);
  const WorkspaceRenameRequestSchema = registry.register("WorkspaceRenameRequest", renameWorkspaceSchema);

  const AccountUserSchema = registry.register(
    "AccountUser",
    z.object({
      membershipId: z.string().uuid(),
      userId: z.string().uuid(),
      email: z.string().email(),
      displayName: displayNameSchema,
      role: z.enum(["owner", "admin", "member"]),
      status: z.literal("active"),
      createdAt: z.string().datetime(),
    }),
  );

  const AccountInvitationSchema = registry.register(
    "AccountInvitation",
    z.object({
      id: z.string().uuid(),
      email: z.string().email(),
      status: z.enum(["pending", "accepted", "revoked", "expired"]),
      role: z.enum(["admin", "member"]),
      expiresAt: z.string().datetime(),
      acceptedAt: z.string().datetime().nullable(),
      createdAt: z.string().datetime(),
    }),
  );

  const WorkspaceGrantSchema = registry.register(
    "WorkspaceGrant",
    z.object({
      workspaceId: z.string().uuid(),
      userId: z.string().uuid(),
      role: z.enum(["admin", "member"]),
      createdAt: z.string().datetime(),
      updatedAt: z.string().datetime(),
    }),
  );

  const AccountUsersResponseSchema = registry.register(
    "AccountUsersResponse",
    z.object({
      accountId: z.string().uuid(),
      currentUserId: z.string().uuid(),
      users: z.array(AccountUserSchema),
      invitations: z.array(AccountInvitationSchema),
      workspaceGrants: z.array(WorkspaceGrantSchema),
    }),
  );

  const AccessibleAccountSchema = registry.register(
    "AccessibleAccount",
    z.object({
      accountId: z.string().uuid(),
      organizationName: z.string(),
      role: z.enum(["owner", "admin", "member"]),
      workspaceId: z.string().uuid(),
      workspaceName: z.string(),
      workspacePublicRouteKey: z.string(),
    }),
  );

  const AccessibleAccountsResponseSchema = registry.register(
    "AccessibleAccountsResponse",
    z.object({
      currentAccountId: z.string().uuid(),
      accounts: z.array(AccessibleAccountSchema),
    }),
  );

  const CreateAccountInvitationResponseSchema = registry.register(
    "CreateAccountInvitationResponse",
    AccountInvitationSchema.extend({
      acceptanceUrl: z.string(),
      emailDelivered: z.boolean(),
    }),
  );

  const InvitationDetailsResponseSchema = registry.register(
    "InvitationDetailsResponse",
    z.object({
      accountId: z.string().uuid(),
      email: z.string().email(),
      status: z.enum(["pending", "accepted", "revoked", "expired"]),
      expiresAt: z.string().datetime(),
      requiresExistingPassword: z.boolean().openapi({
        description:
          "True when a login already exists for the invited email, so accepting with a password verifies the existing one instead of setting a new one.",
      }),
      federatedProviders: z.array(z.string()).openapi({
        description:
          "Identity providers the invited login can sign in with, such as \"google\". A login listed here can accept the invitation through that provider without a password.",
      }),
    }),
  );

  Object.assign(schemas, {
    accountInvitationParamsSchema,
    accountMembershipParamsSchema,
    accountSwitchSchema,
    RegistrationAvailabilityResponseSchema,
    RegisterResponseSchema,
    LoginResponseSchema,
    AcceptedResponseSchema,
    PasswordResetConfirmResponseSchema,
    SessionResponseSchema,
    UserProfileSchema,
    UserProfileUpdateRequestSchema,
    EmailVerificationVerifyResponseSchema,
    PendingRegistrationSessionResponseSchema,
    WorkspaceSchema,
    WorkspaceRouteResolutionResponseSchema,
    WorkspaceListResponseSchema,
    WorkspaceSummaryResponseSchema,
    WorkspaceSetupStateSchema,
    SetupOutcomeSchema,
    UpdateWorkspaceSetupStateRequestSchema,
    RegisterRequestSchema,
    CreateAccountRequestSchema,
    LoginRequestSchema,
    PasswordResetRequestSchema,
    PasswordResetConfirmRequestSchema,
    EmailVerificationVerifyRequestSchema,
    EmailVerificationResendRequestSchema,
    InvitationAcceptRequestSchema,
    AccountInvitationCreateRequestSchema,
    AccountMembershipRoleUpdateRequestSchema,
    OrganizationRenameRequestSchema,
    OrganizationRenameResponseSchema,
    WorkspaceGrantRequestSchema,
    WorkspaceCreateRequestSchema,
    WorkspaceRenameRequestSchema,
    AccountUserSchema,
    AccountInvitationSchema,
    WorkspaceGrantSchema,
    AccountUsersResponseSchema,
    AccessibleAccountSchema,
    AccessibleAccountsResponseSchema,
    CreateAccountInvitationResponseSchema,
    InvitationDetailsResponseSchema,
    invitationTokenParamsSchema,
    workspaceGrantParamsSchema,
    workspaceKeyParamsSchema,
    workspaceParamsSchema,
  });
};
