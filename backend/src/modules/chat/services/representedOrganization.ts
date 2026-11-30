import { renderPromptTemplate } from "../../../shared/infra/prompts/promptLoader.js";
import type { AppLogger } from "../../../shared/observability/logger.js";
import { outwardFacingName } from "../../auth/contracts/index.js";

/**
 * Reads the name of the organization a workspace belongs to: the organization the workspace's
 * agents speak for. Null for a workspace that does not exist.
 */
export interface WorkspaceOrganizationNameReader {
  findOrganizationName(workspaceId: string): Promise<string | null>;
}

/**
 * The name of the organization a turn's agent speaks for, or undefined when the workspace has
 * none to give. The planner writes quick replies from the same prompt, so the name passes the
 * same check as any name shown outside the workspace and one holding an email address is
 * left out. A failed read is logged and the turn plans without the name.
 */
export const readRepresentedOrganization = async (
  reader: WorkspaceOrganizationNameReader | undefined,
  workspaceId: string,
  logger?: Pick<AppLogger, "warn">,
): Promise<string | undefined> => {
  if (!reader) {
    return undefined;
  }
  try {
    return outwardFacingName(await reader.findOrganizationName(workspaceId)) ?? undefined;
  } catch (error) {
    logger?.warn(
      { workspaceId, errorType: error instanceof Error ? error.name : typeof error },
      "chat.organization_name_unavailable",
    );
    return undefined;
  }
};

/**
 * The planner line naming the organization the assistant speaks for, as a referent apart from
 * the assistant, so a question that names the organization is about the organization even when
 * the assistant is named after it (#1922). Empty without a name. The name is JSON-quoted so an
 * operator's text reads as one name and never as another rule.
 */
export const representedOrganizationLine = (organizationName: string | undefined): string =>
  organizationName
    ? `\n${renderPromptTemplate("chat/turn-planning-organization.md", { organization_name: JSON.stringify(organizationName) })}`
    : "";
