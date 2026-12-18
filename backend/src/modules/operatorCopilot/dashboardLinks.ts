import type { CopilotEntityReference } from "./contracts.js";
import type { SetupOutcomeId } from "../onboarding/contracts/setupOutcomes.js";
import { appUrl } from "../../shared/domain/appUrl.js";

/**
 * Backend-owned mirror of the dashboard's public workspace routes. Keep every
 * Ray handoff URL here: the frontend has one route source, and the catalog has
 * one backend mirror that its focused tests pin to those shapes.
 */
export const buildCopilotDashboardLink = (
  workspaceKey: string,
  subject: CopilotEntityReference,
): string => {
  const base = `/w/${encodeURIComponent(workspaceKey)}`;

  switch (subject.type) {
    case "workspace_settings":
      return `${base}/settings`;
    case "agent":
      return subject.id ? `${base}/agents/${encodeURIComponent(subject.id)}` : `${base}/agents`;
    // The website embed's install snippet lives on the agent's Channels tab, anchored to the
    // web-chat card (see frontend/lib/dashboard-areas.ts's 'web-chat' section route).
    case "website_embed":
      return subject.agentId
        ? `${base}/agents/${encodeURIComponent(subject.agentId)}?tab=channels&anchor=web-chat`
        : `${base}/agents`;
    case "routine":
      return subject.id && subject.agentId
        ? `${base}/agents/${encodeURIComponent(subject.agentId)}/routines/${encodeURIComponent(subject.id)}`
        : `${base}/agents`;
    // Ingestion settings are a tab on Knowledge, and the dashboard drops the default tab from the
    // URL, so this one has to name its tab explicitly.
    case "ingestion_settings":
      return `${base}/knowledge?knowledgeTab=ingestion`;
    case "document_source":
      return `${base}/knowledge?knowledgeTab=sources`;
    case "document":
      return subject.id ? `${base}/knowledge/documents/${encodeURIComponent(subject.id)}` : `${base}/knowledge`;
    case "conversation":
      return subject.id
        ? `${base}/activity?itemKind=chat&itemId=${encodeURIComponent(subject.id)}`
        : `${base}/activity`;
    case "quality_turn":
      return `${base}/quality`;
    // Activity opens on Needs Attention by default, and the dashboard drops the default tab from
    // the URL, so the bare section path is the canonical link to the operator's inbox.
    case "needs_attention":
      return `${base}/activity`;
    case "proposal":
      return `${base}/copilot`;
    case "eval":
      return subject.id ? `${base}/eval/${encodeURIComponent(subject.id)}` : `${base}/eval`;
    case "audience_topics":
      return `${base}/quality?view=audience-pulse`;
    // Product documentation is published outside the dashboard, so there is no in-app place to hand
    // an operator to. The tool result carries the page's canonical documentation URL instead; this
    // returns the workspace home so the handoff is neutral rather than pointing somewhere unrelated.
    case "documentation":
      return base;
    case "workspace":
    default:
      return `${base}/agents`;
  }
};

/**
 * Where an operator completes each setup outcome, relative to the workspace's own route.
 * `job_description_signed` has no entry on purpose: it is signed in Ray's thread, which has no
 * dashboard surface yet, so Ray has nowhere to send an operator for it. `hand_off_tested` is
 * completed where the agent's notify skill is configured and tested: the Skills section.
 */
const SETUP_OUTCOME_ROUTES = {
  material_read: "/knowledge",
  hand_off_tested: "/agents?tab=behavior&anchor=assistant-skills",
  live: "/agents?tab=channels&anchor=web-chat",
  // Test Chat never completes this outcome; the web chat channel is where the link is shared.
  first_conversation: "/agents?tab=channels&anchor=web-chat",
} as const satisfies Partial<Record<SetupOutcomeId, string>>;

type LinkedSetupOutcome = keyof typeof SETUP_OUTCOME_ROUTES;

/** The outcomes a dashboard surface completes, in flow order. */
export const copilotActionableSetupOutcomes: ReadonlyArray<SetupOutcomeId> = Object.keys(SETUP_OUTCOME_ROUTES) as LinkedSetupOutcome[];

const isLinkedCopilotSetupOutcome = (outcome: SetupOutcomeId): outcome is LinkedSetupOutcome => Object.hasOwn(SETUP_OUTCOME_ROUTES, outcome);

export const buildCopilotSetupOutcomeLink = (workspaceKey: string, outcome: SetupOutcomeId): string | null =>
  isLinkedCopilotSetupOutcome(outcome) ? `/w/${encodeURIComponent(workspaceKey)}${SETUP_OUTCOME_ROUTES[outcome]}` : null;

export const buildOperatorMcpProposalLink =(proposalId: string): string =>
  `/oauth/operator-mcp/proposal/${encodeURIComponent(proposalId)}`;

export const buildAbsoluteOperatorMcpProposalLink = (proposalId: string, appBaseUrl?: string | null): string =>
  appUrl(buildOperatorMcpProposalLink(proposalId), appBaseUrl).toString();

export const buildAbsoluteCopilotDashboardLink = (
  workspaceKey: string,
  subject: CopilotEntityReference,
  appBaseUrl?: string | null,
): string => appUrl(buildCopilotDashboardLink(workspaceKey, subject), appBaseUrl).toString();
