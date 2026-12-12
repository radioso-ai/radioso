import { z } from "zod";

import type { CopilotToolDescriptor } from "../contracts.js";
import { boundPayloadWithinResultCap, truncationRecordSchema } from "../payloadCompaction.js";
import { asRecord } from "./shared.js";

const unknownRecord = z.record(z.string(), z.unknown());
const audienceTopicsOutputSchema = z.object({
  result: unknownRecord,
  preparation: z.object({ pending: z.boolean() }),
  truncation: truncationRecordSchema,
});

export interface CopilotAudiencePulsePort {
  read(input: { accountId: string; userId: string; workspaceId: string }): Promise<object>;
  refreshStatus(input: { accountId: string; userId: string; workspaceId: string }): Promise<{ pending: boolean }>;
}

export interface AudiencePulseCopilotToolDependencies {
  readonly audiencePulseService: CopilotAudiencePulsePort;
}

export const createAudiencePulseCopilotTools = (deps: AudiencePulseCopilotToolDependencies): ReadonlyArray<CopilotToolDescriptor> => [
  {
    name: "audience_topics", shape: "read", verificationCost: () => 0, uiLabel: "Reading audience topics", contributingModule: "audiencePulse", dashboardSubject: { type: "audience_topics" }, requiredPermissions: ["workspace.quality.read"],
    description: "Read the latest stored Audience Pulse report: the topic census, and how routines did (runs started, completed, dropped and stuck, and the step runs stopped at most), and whether its preparation is still running. This never starts a new analysis.",
    inputSchema: z.object({}), outputSchema: audienceTopicsOutputSchema,
    createTool: (context) => ({ name: "audience_topics", description: "Read the latest stored Audience Pulse report: the topic census, and how routines did (runs started, completed, dropped and stuck, and the step runs stopped at most), and whether its preparation is still running. This never starts a new analysis.", inputSchema: z.object({}), outputSchema: audienceTopicsOutputSchema, invoke: async () => {
      const input = { accountId: context.accountId, userId: context.operatorUserId, workspaceId: context.workspaceId };
      const [result, preparation] = await Promise.all([
        deps.audiencePulseService.read(input),
        deps.audiencePulseService.refreshStatus(input),
      ]);

      // A report has no total bound: forty topics of long questions can outgrow one result.
      return boundPayloadWithinResultCap({ result: asRecord(result), preparation });
    } }),
  },
];
