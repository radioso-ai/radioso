import type { ConversationRepositoryPort } from "../../../db/repositories/conversationRepository.js";
import type { ChatReadiness } from "../../../shared/infra/llm/chatReadiness.js";
import type { DocumentRepositoryPort } from "../../documents/contracts/index.js";
import type { WorkspaceSetupStateRepositoryPort, WorkspaceSetupStep } from "../../../db/repositories/workspaceSetupStateRepository.js";
import { legacySkippedOutcomes } from "../../onboarding/public.js";
import type { OnboardingState, SetupOutcome, SetupOutcomeId, SetupOutcomesReader, SetupOutcomesSnapshot } from "../../onboarding/contracts/setupOutcomes.js";

interface WorkspaceSummary {
  documentCount: number;
  readyDocumentCount: number;
  pendingDocumentCount: number;
  sampleDocumentCount: number;
  sampleDocumentSlugs: string[];
  conversationCount: number;
  hasDocuments: boolean;
  hasPendingDocuments: boolean;
  hasReadyDocuments: boolean;
  hasCompletedChat: boolean;
  sampleDocumentsImported: boolean;
  websiteCrawlerEnabled: boolean;
  setup: {
    purpose: string | null;
    dismissed: boolean;
    /** @deprecated The six steps are computed from `outcomes`; read `skippedOutcomes`. */
    skippedSteps: WorkspaceSetupStep[];
    skippedOutcomes: SetupOutcomeId[];
    shouldShowFirstRun: boolean;
    hasDirectivesOrRoutines: boolean;
    /** @deprecated Computed from the `hand_off_tested` outcome. */
    hasNotifyDestination: boolean;
    /** @deprecated Computed from the `hand_off_tested` outcome. */
    hasNotifyDeliveryConfirmed: boolean;
    hasCredential: boolean;
    /** The agent the outcomes describe: the open brief's agent, else the default agent. */
    agentId: string | null;
    outcomes: SetupOutcome[];
    onboarding: { state: OnboardingState; briefId: string | null };
  };
  /** Whether the workspace can make chat model calls, so callers can offer LLM features or a setup step. */
  llmConfigured: boolean;
}

export class WorkspaceSummaryService {
  constructor(
    private readonly documentRepository: DocumentRepositoryPort,
    private readonly conversationRepository: ConversationRepositoryPort,
    private readonly setupStateRepository: WorkspaceSetupStateRepositoryPort,
    private readonly options: {
      websiteCrawlerEnabled: boolean;
      chatReadiness: Pick<ChatReadiness, "isChatConfigured">;
      setupOutcomes: SetupOutcomesReader;
    },
  ) {}

  async updateSetupState(workspaceId: string, input: Parameters<WorkspaceSetupStateRepositoryPort["update"]>[1]): Promise<WorkspaceSummary> {
    await this.setupStateRepository.update(workspaceId, input);
    return this.getSummary(workspaceId);
  }

  async getSummary(workspaceId: string): Promise<WorkspaceSummary> {
    const setupState = await this.setupStateRepository.get(workspaceId);
    const [documentSummary, conversationCount, flags, outcomes, llmConfigured] = await Promise.all([
      this.documentRepository.summarizeWorkspace(workspaceId),
      this.conversationRepository.countByWorkspaceId(workspaceId),
      this.setupStateRepository.getOutcomeFlags(workspaceId),
      this.options.setupOutcomes.read({ workspaceId, dismissed: setupState.dismissedAt !== null }),
      this.options.chatReadiness.isChatConfigured(workspaceId),
    ]);

    // Projected field by field rather than spread: this summary is the onboarding
    // contract, so it must not grow silently when the document record does.
    return {
      documentCount: documentSummary.documentCount,
      readyDocumentCount: documentSummary.readyDocumentCount,
      pendingDocumentCount: documentSummary.pendingDocumentCount,
      sampleDocumentCount: documentSummary.sampleDocumentCount,
      sampleDocumentSlugs: documentSummary.sampleDocumentSlugs,
      conversationCount,
      hasDocuments: documentSummary.documentCount > 0,
      hasPendingDocuments: documentSummary.pendingDocumentCount > 0,
      hasReadyDocuments: documentSummary.readyDocumentCount > 0,
      hasCompletedChat: hasFirstConversation(outcomes),
      sampleDocumentsImported: documentSummary.sampleDocumentCount > 0,
      websiteCrawlerEnabled: this.options.websiteCrawlerEnabled,
      setup: projectSetup(setupState, flags, outcomes),
      llmConfigured,
    };
  }

  /**
   * The setup facts without the counts. Ray reads these on every turn, so the booleans that need
   * the documents and conversations tables are answered with EXISTS: a workspace with a long
   * history must not pay a scan on each question to learn that one document is ready.
   */
  async getSetupSignals(workspaceId: string): Promise<Pick<WorkspaceSummary, "hasReadyDocuments" | "hasCompletedChat" | "setup"> & { hasProductionConversation: boolean }> {
    const setupState = await this.setupStateRepository.get(workspaceId);
    const [hasReadyDocuments, flags, outcomes] = await Promise.all([
      this.documentRepository.hasReadyDocuments(workspaceId),
      this.setupStateRepository.getOutcomeFlags(workspaceId),
      this.options.setupOutcomes.read({ workspaceId, dismissed: setupState.dismissedAt !== null }),
    ]);
    return {
      hasReadyDocuments,
      hasCompletedChat: hasFirstConversation(outcomes),
      hasProductionConversation: outcomes.hasProductionConversation,
      setup: projectSetup(setupState, flags, outcomes),
    };
  }
}

/** The first-conversation outcome: a visitor conversation on the link or the embed that the agent answered. */
const hasFirstConversation = (snapshot: SetupOutcomesSnapshot): boolean =>
  snapshot.outcomes.some((outcome) => outcome.id === "first_conversation" && outcome.state === "done");

const projectSetup = (
  setupState: Awaited<ReturnType<WorkspaceSetupStateRepositoryPort["get"]>>,
  flags: Awaited<ReturnType<WorkspaceSetupStateRepositoryPort["getOutcomeFlags"]>>,
  snapshot: SetupOutcomesSnapshot,
): WorkspaceSummary["setup"] => {
  const handOff = snapshot.outcomes.find((outcome) => outcome.id === "hand_off_tested");
  return {
    purpose: setupState.purpose,
    dismissed: setupState.dismissedAt !== null,
    skippedSteps: setupState.skippedSteps,
    // The skips of the six old steps stand for the outcomes that replace them.
    skippedOutcomes: [...new Set([...setupState.skippedOutcomes, ...legacySkippedOutcomes(setupState.skippedSteps)])],
    shouldShowFirstRun: snapshot.onboardingState === "eligible" || snapshot.onboardingState === "open",
    hasDirectivesOrRoutines: flags.hasDirectivesOrRoutines,
    hasNotifyDestination: handOff !== undefined && handOff.detail?.kind !== "no_hand_off",
    hasNotifyDeliveryConfirmed: handOff?.detail?.kind === "notice_sent" || handOff?.detail?.kind === "received" || handOff?.detail?.kind === "webhook_delivered",
    hasCredential: flags.hasCredential,
    agentId: snapshot.agentId,
    outcomes: [...snapshot.outcomes],
    onboarding: { state: snapshot.onboardingState, briefId: snapshot.briefId },
  };
};
