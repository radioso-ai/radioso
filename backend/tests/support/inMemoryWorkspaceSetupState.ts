import type { WorkspaceSetupStateRepositoryPort, WorkspaceSetupStateRecord } from "../../src/db/repositories/workspaceSetupStateRepository.js";

export class InMemoryWorkspaceSetupStateRepository implements WorkspaceSetupStateRepositoryPort {
  private readonly states = new Map<string, WorkspaceSetupStateRecord>();

  async get(workspaceId: string): Promise<WorkspaceSetupStateRecord> {
    const current = this.states.get(workspaceId) ?? { workspaceId, purpose: null, dismissedAt: null, skippedSteps: [], skippedOutcomes: [] };
    this.states.set(workspaceId, current);
    return current;
  }

  async update(workspaceId: string, input: Parameters<WorkspaceSetupStateRepositoryPort["update"]>[1]): Promise<WorkspaceSetupStateRecord> {
    const current = await this.get(workspaceId);
    const next = {
      ...current,
      ...(input.purpose !== undefined ? { purpose: input.purpose } : {}),
      ...(input.dismissed !== undefined ? { dismissedAt: input.dismissed ? new Date() : null } : {}),
      ...(input.skippedSteps !== undefined ? { skippedSteps: input.skippedSteps } : {}),
      ...(input.skippedOutcomes !== undefined ? { skippedOutcomes: input.skippedOutcomes } : {}),
    };
    this.states.set(workspaceId, next);
    return next;
  }

  async getOutcomeFlags(): Promise<{ hasDirectivesOrRoutines: boolean; hasCredential: boolean }> {
    return { hasDirectivesOrRoutines: false, hasCredential: false };
  }
}
