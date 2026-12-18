import { AppError } from "../../shared/domain/errors.js";

export class CopilotConflictError extends Error {}
export class CopilotNotFoundError extends Error {}
/** A caller refusal, deliberately 400 so the MCP edge does not report an OAuth-scope outage. */
export class CopilotAuthorizationError extends AppError {
  constructor() { super(400, "target_permission_denied", "You no longer have permission for this reviewed operation target."); }
}
/**
 * Unticked items an apply cannot take: the proposal takes none (`selection_not_accepted`), or one
 * it does not hold or cannot leave out (`selection_invalid`). Refused before the claim, so the card
 * can still be applied as shown.
 */
export class CopilotSelectionRefusedError extends AppError {
  constructor(code: "selection_not_accepted" | "selection_invalid") {
    super(400, code, code === "selection_not_accepted"
      ? "This proposal applies as a whole; it takes no unticked items."
      : "The unticked items name one this proposal does not hold or cannot leave out.");
  }
}
