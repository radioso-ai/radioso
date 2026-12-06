import type { AgentSkillKindRuntimes } from "../../modules/agentSkills/public.js";
import { apiRequestSkillRuntime } from "../../modules/apiRequestSkills/public.js";
import { customerEmailSkillRuntime } from "../../modules/customerEmail/public.js";
import { externalSkillRuntime } from "../../modules/externalSkills/public.js";
import { notifySkillRuntime } from "../../modules/notify/public.js";
import { retrieveSkillRuntime } from "../../modules/retrieval/public.js";
import { slackSkillRuntime } from "../../modules/slackSkills/public.js";
import { webhookSkillRuntime } from "../../modules/webhookSkills/public.js";

/** Each agent skill kind's runtime, as the module that owns the kind declares it. */
export const agentSkillKindRuntimes: AgentSkillKindRuntimes = {
  external_mcp: externalSkillRuntime,
  customer_email: customerEmailSkillRuntime,
  webhook: webhookSkillRuntime,
  slack: slackSkillRuntime,
  retrieve: retrieveSkillRuntime,
  notify: notifySkillRuntime,
  api_request: apiRequestSkillRuntime,
};
