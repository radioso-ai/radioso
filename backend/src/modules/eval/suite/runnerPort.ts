import { describeErrorWithCause } from "../../../shared/infra/llm/failureCause.js";
import { classifyLlmProviderFailure } from "../../../shared/infra/llm/llmProviderFailureClassification.js";
import type { ConversationQualityCase } from "./caseSchema.js";
import type { ConversationQualityObservedOutput } from "./observedOutput.js";
import { EvalProviderQuotaExhaustedError } from "./providerQuotaExhausted.js";

/**
 * The one thing the suite needs from "how a turn is produced": drive a case and hand
 * back the observed output the scorer understands. Live wiring (the real
 * WorkbenchReplayRunner + a seeded corpus) and deterministic test wiring both implement
 * this, so the scoring/reporting core never depends on chat internals.
 */
export interface ConversationQualityRunnerPort {
  run(evalCase: ConversationQualityCase): Promise<ConversationQualityObservedOutput>;
  /**
   * Drives a `review` case: the case's query is recorded as the customer's message and
   * answered as a draft. Optional; a runner without it scores its review cases as errors,
   * because running one as a live turn would persist a reply and could run a routine.
   */
  review?(evalCase: ConversationQualityCase): Promise<ConversationQualityObservedOutput>;
}

/**
 * Drives one case through the port its execution mode names. A runner that throws, or
 * cannot drive the mode, yields an `error` output for that case alone. A provider that is out of
 * quota is not about the case: it throws {@link EvalProviderQuotaExhaustedError}.
 */
export const observeCase = async (
  runner: ConversationQualityRunnerPort,
  evalCase: ConversationQualityCase,
): Promise<ConversationQualityObservedOutput> => {
  try {
    if (evalCase.executionMode !== "review") {
      return await runner.run(evalCase);
    }
    if (!runner.review) {
      throw new Error(`Case "${evalCase.id}" runs in review mode, which this runner cannot drive.`);
    }
    return await runner.review(evalCase);
  } catch (err) {
    if (classifyLlmProviderFailure(err)?.kind === "quota_exhausted") {
      throw new EvalProviderQuotaExhaustedError({ cause: err });
    }
    return {
      retrievedChunks: [],
      error: { message: err instanceof Error ? describeErrorWithCause(err) : "Runner threw a non-Error value." },
    };
  }
};
