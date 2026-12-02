import type { UsageOperation, UsageOperationAttribution } from "./contracts/index.js";

const knownLabels = new Map<string, string>([
  ["documents:document_enrichment", "Metadata generation"],
  ["documents:document_page_read", "PDF page reading"],
  ["agent_wizard:analyze_website", "Agent setup"],
  ["agents:draft_directive", "Draft directive"],
  ["agents:directive_coherence", "Directive coherence"],
  ["assistant:answer", "Answer"],
  ["operator_copilot:agent_step", "Ray model call"],
]);

const humanize = (value: string): string => value
  .split(/[_-]+/)
  .filter(Boolean)
  .map((word) => `${word.slice(0, 1).toUpperCase()}${word.slice(1)}`)
  .join(" ") || "Unknown operation";

const contextPrefix = (input: {
  surface: string;
  conversationSourceChannel?: string | null;
}): string | null => {
  if (input.surface === "eval") return "Evaluation";
  if (input.surface === "test_execution") return "Test chat";
  if (input.conversationSourceChannel === "authenticated_chat") return "Test chat";
  if (input.conversationSourceChannel === "workbench_replay") return "Workbench replay";
  return null;
};

export const labelUsageOperation = (
  operation: UsageOperationAttribution,
  context?: { conversationSourceChannel?: string | null },
): UsageOperation => {
  const label = knownLabels.get(`${operation.surface}:${operation.name}`) ?? humanize(operation.name);
  const prefix = contextPrefix({ ...operation, ...context });
  return {
    ...operation,
    label: prefix ? `${prefix}: ${label}` : label,
  };
};
