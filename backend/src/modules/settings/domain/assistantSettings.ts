import type { AssistantBootstrapSettingsInput } from "./assistantBootstrapSettings.js";

export interface AssistantSettingsSection {
  assistantName: string;
  greetingInstruction: string;
  assistantDefaultLocale: string | null;
  proactiveGreetingEnabled: boolean;
  assistantBootstrapActive: boolean;
  suggestedQuestionsEnabled: boolean;
  customInstruction: string;
  assistantLogoUrl: string | null;
}

export interface AssistantSettingsPatch extends AssistantBootstrapSettingsInput {
  suggestedQuestionsEnabled?: boolean;
  customInstruction?: string;
}
