import type { AuthoredDirective } from "../../../src/modules/agents/authoredDirectives.js";
import type { ConversationAgent } from "../../../src/modules/agents/domain.js";
import { projectInternalAgentConfig, type InternalAgentConfig } from "../../../src/modules/agents/agentConfig.js";
import { conversationQualityDirectives } from "./directives.js";
import { CQ_AGENT_ID } from "./routines.js";
import { defaultAgentVoiceSettings, unpublishedAgentPublicIdentity } from "../../../src/modules/agents/public.js";
import { websiteEmbedFixture } from "../../support/websiteEmbedFixture.js";

export const CQ_WORKSPACE_ID = "cq-workspace";

/**
 * The organization a live run's disposable account is registered under, which the agents of its
 * workspaces speak for and the planner reads by name. The corpus describes its product, and the
 * product-named cases ask an agent named after it about it (#1922).
 */
export const CQ_ORGANIZATION_NAME = "Radioso";

/**
 * The single seed agent every case runs against: retrieval enabled over the whole
 * corpus, carrying the four seed directives. Its persona is deliberately plain so that
 * observed tone/precision comes from the directives (and grounding from the corpus),
 * which is what the cases are measuring.
 */
export const conversationQualityAgent: ConversationAgent = {
  ...unpublishedAgentPublicIdentity(),
  id: CQ_AGENT_ID,
  workspaceId: CQ_WORKSPACE_ID,
  name: "Acme Support",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  updatedAt: new Date("2026-01-01T00:00:00.000Z"),
  customInstruction: "You are Acme's support assistant. Answer from the provided documents.",
  suggestedQuestionsEnabled: true,
  assistantLinkUtmEnabled: true,
  citationDisplayEnabled: true,
  contactRequestsEnabled: true,
  webhookExportsEnabled: false,
  // On so the reply-block cases can show cards; a case whose client declares no reply blocks is offered none.
  replyCardsEnabled: true,
  contactRequestDelivery: { recipientEmails: ["support@acme.example"], webhook: null },
  retrievalEnabled: true,
  sourceScope: { mode: "all" },
  skillSettings: {},
  logo: null,
  theme: { brand: "#000000", brandText: "#ffffff", surface: "#ffffff", text: "#000000" },
  branding: { hidePoweredBy: false, privacyPolicyUrl: null, privacyNotice: {} },
  greetingInstruction: "",
  assistantDefaultLocale: null,
  proactiveGreetingEnabled: false,
  voice: defaultAgentVoiceSettings(),
  mechanicsReplies: {},
  chatModelOverride: null,
  surfaceSettings: {
    authenticatedChat: { enabled: true },
    anonymousChat: { enabled: false, token: null },
    websiteEmbed: websiteEmbedFixture({
      enabled: false,
      token: null,
      allowedOrigins: [],
      launcherLabel: "Chat",
      launcherPosition: "bottom-right",
      theme: { brand: "#000000", brandText: "#ffffff", surface: "#ffffff", text: "#000000" },
      copy: {},
      expertOverrides: {},
    }),
    extensions: {},
  },
  authoredDirectives: conversationQualityDirectives,
};

export const conversationQualityAgentConfig = projectInternalAgentConfig(conversationQualityAgent);

/**
 * The seed directives plus `extra`, as an `agentConfigOverride.authoredDirectives` value: a
 * case probes one more standing rule without seeding it onto the agent for every case.
 */
export const seedDirectiveConfigWith = (
  ...extra: AuthoredDirective[]
): InternalAgentConfig["authoredDirectives"] =>
  projectInternalAgentConfig({
    ...conversationQualityAgent,
    authoredDirectives: [...conversationQualityDirectives, ...extra],
  }).authoredDirectives;
