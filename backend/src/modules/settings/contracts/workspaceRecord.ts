import type { AssistantBootstrapSettingsInput, AssistantBootstrapSettingsRecord } from "./assistantBootstrap.js";
import type { WebsiteEmbedLauncherPosition, WebsiteEmbedSettingsRecord } from "./websiteEmbed.js";

export interface WorkspaceRecord extends AssistantBootstrapSettingsRecord, WebsiteEmbedSettingsRecord {
  id: string;
  accountId: string;
  name: string;
  publicRouteKey: string;
  defaultAgentId: string | null;
  anonymousChatEnabled: boolean;
  anonymousChatToken: string | null;
  anonymousRateLimit: number;
  /** The IANA zone the workspace reads "today" in when a visitor's client reports none; null is UTC. */
  timeZone: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Reads one workspace's record by id: how settings, and anything else that only shows a workspace's settings, reads it. */
export interface WorkspaceRecordReader {
  findById(id: string): Promise<WorkspaceRecord | null>;
}

/** Finds the workspace a public launch token belongs to: an anonymous chat token or a website embed token. */
export interface WorkspaceLaunchTokenReader {
  findByAnonymousChatToken(token: string): Promise<WorkspaceRecord | null>;
  findByWebsiteEmbedToken(token: string): Promise<WorkspaceRecord | null>;
}

/** Writes the settings a workspace record carries. */
export interface WorkspaceSettingsWriter {
  updateAnonymousChatSettings(
    workspaceId: string,
    enabled: boolean,
    token: string | null,
    rateLimit: number,
  ): Promise<WorkspaceRecord>;
  updateGeneralSettings(
    workspaceId: string,
    input: {
      anonymousChatEnabled: boolean;
      anonymousChatToken: string | null;
      assistantName: string;
      greetingInstruction: string;
      assistantDefaultLocale: string | null;
      proactiveGreetingEnabled: boolean;
      websiteEmbedEnabled: boolean;
      websiteEmbedToken: string | null;
      websiteEmbedAllowedOrigins: string[];
      websiteEmbedLauncherLabel: string;
      websiteEmbedLauncherPosition: WebsiteEmbedLauncherPosition;
    },
  ): Promise<WorkspaceRecord>;
  updateAssistantBootstrapSettings(
    workspaceId: string,
    input: AssistantBootstrapSettingsInput,
  ): Promise<WorkspaceRecord>;
}
