import type { WorkspaceService } from "../../workspace/public.js";
import { badRequest } from "../../../shared/domain/errors.js";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export class WorkspaceSessionService {
  constructor(private readonly workspaceService: WorkspaceService) {}

  async resolve(input: {
    accountId: string;
    workspaceId: string | null | undefined;
  }): Promise<{ accountId: string; workspaceId: string }> {
    const workspaceId = input.workspaceId?.trim();
    if (!workspaceId) {
      throw badRequest("Workspace selection is required");
    }

    // A route key or any other non-UUID would reach Postgres as a malformed uuid and answer 500.
    if (!UUID_PATTERN.test(workspaceId)) {
      throw badRequest("Workspace selection must be a workspace id");
    }

    const workspace = await this.workspaceService.validateOwnership(workspaceId, input.accountId);
    return {
      accountId: input.accountId,
      workspaceId: workspace.id,
    };
  }
}
