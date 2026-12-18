/**
 * Reads and writes on Ray's threads that are not a turn of their own: what the onboarding turn cap
 * counts. Kept apart from {@link CopilotRepositoryPort} so the turn loop's own store stays the
 * narrow port its many test doubles implement.
 */
export interface CopilotThreadStore {
  /** The operator messages in these conversations of the workspace: one per turn the operator took. */
  countOperatorMessages(input: { workspaceId: string; conversationIds: readonly string[] }): Promise<number>;
}
