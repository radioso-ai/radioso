import type { OperatorMcpScope, OperatorToolDescriptor } from "@radioso/operator-mcp-contract";

import type { CopilotMcpInvocationReconciliation, CopilotToolDescriptor, CopilotToolInvocationContext } from "./contracts.js";
import type { OperatorMcpInvocationRecord } from "./mcpContracts.js";
import { hasCurrentCopilotToolPermissions, isCopilotToolInMode } from "./catalog.js";
import { operatorMcpToolSchemas } from "./mcpToolSchema.js";

export class OperatorMcpCatalogError extends Error {
  constructor(readonly code: "unknown_tool" | "forbidden" | "invalid_arguments" | "invalid_result") {
    super(code);
  }
}

/** MCP clients reach the default mode only: a tool scoped to another mode (onboarding) is never offered or run here. */
const eligible = (descriptor: CopilotToolDescriptor) => {
  if (!isCopilotToolInMode(descriptor, "default")) return null;
  const disposition = descriptor.mcpDisposition;
  return disposition?.status === "eligible" ? disposition : null;
};

export class OperatorMcpCatalogService {
  private readonly descriptors: ReadonlyMap<string, CopilotToolDescriptor>;

  constructor(descriptors: readonly CopilotToolDescriptor[]) {
    this.descriptors = new Map(descriptors.map((descriptor) => [descriptor.name, descriptor]));
  }

  async list(input: {
    context: CopilotToolInvocationContext;
    scopes: ReadonlySet<OperatorMcpScope>;
  }): Promise<OperatorToolDescriptor[]> {
    const result: OperatorToolDescriptor[] = [];
    for (const descriptor of this.descriptors.values()) {
      const disposition = eligible(descriptor);
      if (!disposition || !input.scopes.has(disposition.scope)) continue;
      if (!(await hasCurrentCopilotToolPermissions(descriptor, input.context))) continue;
      result.push({
        name: descriptor.name,
        description: descriptor.description,
        ...operatorMcpToolSchemas(descriptor),
        shape: descriptor.shape,
        requiredScope: disposition.scope,
      });
    }
    return result;
  }

  descriptor(name: string): CopilotToolDescriptor | null {
    return this.descriptors.get(name) ?? null;
  }

  async invoke(input: {
    name: string;
    arguments: unknown;
    context: CopilotToolInvocationContext;
    scopes: ReadonlySet<OperatorMcpScope>;
    signal: AbortSignal;
  }): Promise<unknown> {
    const descriptor = this.descriptors.get(input.name);
    if (!descriptor) throw new OperatorMcpCatalogError("unknown_tool");
    const disposition = eligible(descriptor);
    if (!disposition || !input.scopes.has(disposition.scope)) throw new OperatorMcpCatalogError("forbidden");
    if (!(await hasCurrentCopilotToolPermissions(descriptor, input.context))) throw new OperatorMcpCatalogError("forbidden");
    const parsedInput = descriptor.inputSchema.safeParse(input.arguments);
    if (!parsedInput.success) throw new OperatorMcpCatalogError("invalid_arguments");
    const tool = descriptor.createTool(input.context);
    const output = await tool.invoke(parsedInput.data, { signal: input.signal, callId: input.context.operatorMcpInvocationId ?? "operator-mcp", stepIndex: 0 });
    if (!(await hasCurrentCopilotToolPermissions(descriptor, input.context))) throw new OperatorMcpCatalogError("forbidden");
    const parsedOutput = descriptor.outputSchema.safeParse(output);
    if (!parsedOutput.success) throw new OperatorMcpCatalogError("invalid_result");
    return parsedOutput.data;
  }

  async reconcileInvocation(input: {
    name: string;
    arguments: unknown;
    invocation: OperatorMcpInvocationRecord;
    context: CopilotToolInvocationContext;
    scopes: ReadonlySet<OperatorMcpScope>;
    staleBefore: Date;
    now: Date;
    signal: AbortSignal;
  }): Promise<CopilotMcpInvocationReconciliation<unknown>> {
    const descriptor = this.descriptors.get(input.name);
    if (!descriptor) throw new OperatorMcpCatalogError("unknown_tool");
    const disposition = eligible(descriptor);
    if (!disposition || !["proposal", "act"].includes(disposition.retry.effect) || !disposition.retry.idempotent || !input.scopes.has(disposition.scope)) {
      throw new OperatorMcpCatalogError("forbidden");
    }
    if (!(await hasCurrentCopilotToolPermissions(descriptor, input.context))) {
      throw new OperatorMcpCatalogError("forbidden");
    }
    const parsedInput = descriptor.inputSchema.safeParse(input.arguments);
    if (!parsedInput.success) throw new OperatorMcpCatalogError("invalid_arguments");
    if (!descriptor.reconcileMcpInvocation) return { status: "conflict" };
    const reconciliation = await descriptor.reconcileMcpInvocation({
      invocation: input.invocation,
      arguments: parsedInput.data,
      context: input.context,
      staleBefore: input.staleBefore,
      now: input.now,
      signal: input.signal,
    });
    if (reconciliation.status !== "recovered" && reconciliation.status !== "unconfirmed") return reconciliation;
    if (!(await hasCurrentCopilotToolPermissions(descriptor, input.context))) {
      throw new OperatorMcpCatalogError("forbidden");
    }
    const parsedOutput = descriptor.outputSchema.safeParse(reconciliation.output);
    if (!parsedOutput.success) throw new OperatorMcpCatalogError("invalid_result");
    return { status: reconciliation.status, output: parsedOutput.data };
  }
}
