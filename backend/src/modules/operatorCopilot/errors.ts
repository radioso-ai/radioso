import { AppError } from "../../shared/domain/errors.js";

export class CopilotConflictError extends Error {}
export class CopilotNotFoundError extends Error {}
/** A caller refusal, deliberately 400 so the MCP edge does not report an OAuth-scope outage. */
export class CopilotAuthorizationError extends AppError {
  constructor() { super(400, "target_permission_denied", "You no longer have permission for this reviewed operation target."); }
}
