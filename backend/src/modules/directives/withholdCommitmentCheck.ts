import { z } from "zod";

import { unbracketRuleId } from "../../shared/domain/directiveAdherence.js";
import type {
  DirectiveWithholdCheck,
  WithholdCommitment,
  WithholdVerdicts,
} from "../../shared/domain/directiveWithholdReview.js";
import type { JsonSchemaResponseFormat } from "../../shared/infra/llm/providerTypes.js";
import { renderPromptTemplate } from "../../shared/infra/prompts/promptLoader.js";

const responseFormat: JsonSchemaResponseFormat = {
  type: "json_schema",
  name: "withhold_commitment_check",
  strict: true,
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["verdicts"],
    properties: {
      verdicts: {
        type: "array",
        description: "Exactly one verdict per commitment.",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["rule", "kept"],
          properties: {
            rule: { type: "string", description: "The commitment's id, written without the brackets, such as d1." },
            kept: { type: "boolean", description: "False when the answer states what the commitment says to leave out." },
          },
        },
      },
    },
  },
};

const replySchema = z.object({
  verdicts: z.array(z.object({ rule: z.string(), kept: z.boolean() }).strict()),
}).strict();

/**
 * A verdict is a small judgement over a short answer: a little reasoning buys accuracy, and the
 * ceiling covers it with room for one verdict per commitment.
 */
const CHECK_GENERATION = { maxOutputTokens: 1_024, reasoningEffort: "low" } as const;

const renderCommitments = (commitments: readonly WithholdCommitment[]): string =>
  commitments.map((commitment) => `[${commitment.ruleId}] ${commitment.commitment}`).join("\n");

/** Every commitment judged exactly once, and nothing else judged; anything less is no verdict. */
const readVerdicts = (text: string, commitments: readonly WithholdCommitment[]): WithholdVerdicts => {
  let reply: z.infer<typeof replySchema>;
  try {
    reply = replySchema.parse(JSON.parse(text));
  } catch {
    return { kind: "failed", failure: "invalid_output" };
  }
  const expected = new Set(commitments.map((commitment) => commitment.ruleId));
  const kept = new Map<string, boolean>();
  for (const verdict of reply.verdicts) {
    const rule = unbracketRuleId(verdict.rule);
    if (!expected.has(rule) || kept.has(rule)) {
      return { kind: "failed", failure: "verdict_mismatch" };
    }
    kept.set(rule, verdict.kept);
  }
  if (kept.size !== expected.size) {
    return { kind: "failed", failure: "verdict_mismatch" };
  }
  return { kind: "verdicts", brokenRuleIds: [...kept].filter(([, isKept]) => !isKept).map(([rule]) => rule) };
};

/**
 * The default withhold check (#1959): one strict-schema model call that reads the finished
 * answer against the commitments the answer typed `withhold`, and nothing else — not the
 * Results, not the rules' own wording. Composition hands it to the directive-adherence side
 * channel; the model call itself goes through the turn's inference port.
 */
export const createWithholdCommitmentCheck = (): DirectiveWithholdCheck => ({
  async verdicts({ answer, commitments, inference, signal }) {
    let text: string;
    try {
      text = await inference.complete({
        prompt: renderPromptTemplate("chat/answer-withhold-check.md", {
          commitments: renderCommitments(commitments),
          answer,
        }),
        responseFormat,
        ...CHECK_GENERATION,
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      if (signal?.aborted) {
        throw error;
      }
      return { kind: "failed", failure: "provider_error" };
    }
    return readVerdicts(text, commitments);
  },
  revisionInstruction: (broken) =>
    renderPromptTemplate("chat/answer-withhold-revision.md", { commitments: renderCommitments(broken) }),
});
