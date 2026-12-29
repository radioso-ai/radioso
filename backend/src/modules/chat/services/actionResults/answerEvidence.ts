import type { RecordedActionResult } from "../../../../shared/domain/recordedActionResult.js";
import { renderPromptTemplate } from "../../../../shared/infra/prompts/promptLoader.js";
import { findCitationAnchorGroups } from "../citationAnchorParser.js";

/** What a turn's answer rests on besides its instructions, and the prompt that shows it. */
export interface AnswerEvidence {
  prompt: string;
  /** The Results that are retrieved documents: numbers 1 to this. */
  documentCount: number;
  /** Every numbered Result: the documents, then the recorded action results. A sourced claim cites one of them. */
  resultCount: number;
  /**
   * The strongest thing there is to answer from, which decides what an answer must prove before it
   * ships: retrieved `documents`; without them, the page or visitor context the turn carries; with
   * neither, `recorded_results` alone.
   */
  basis: "documents" | "turn_context" | "recorded_results";
}

/**
 * The turn's evidence with its earlier action results numbered on from the documents, each quoted
 * as data. The prompt is unchanged when there are none.
 */
export const answerEvidence = (input: {
  documentCount: number;
  /** The documents' Results alone. */
  resultsPrompt: string;
  /** Those Results with the turn's page and visitor context. */
  prompt: string;
  actionResults: readonly RecordedActionResult[];
}): AnswerEvidence => ({
  prompt: input.actionResults.length === 0
    ? input.prompt
    : `${input.prompt}\n\n${renderPromptTemplate("chat/recorded-action-results.md", {
        results: input.actionResults
          .map(({ skillName, output, value }, index) =>
            `Result ${input.documentCount + index + 1} (recorded action result): ${JSON.stringify({ skill: skillName, output, value })}`)
          .join("\n"),
      })}`,
  documentCount: input.documentCount,
  resultCount: input.documentCount + input.actionResults.length,
  basis: input.documentCount > 0
    ? "documents"
    : input.prompt !== input.resultsPrompt ? "turn_context" : "recorded_results",
});

/**
 * The answer with the anchors of recorded results taken out, once its grounding is computed. The
 * visitor gets no source for one, and whatever reads anchors after this knows documents only: a
 * claim that cites nothing else closes as unsourced, so its text never joins the next claim's
 * citation.
 */
export const documentAnchorsOnly = (
  answer: string,
  { documentCount, resultCount }: Pick<AnswerEvidence, "documentCount" | "resultCount">,
): string => {
  const isRecorded = (resultNumber: number): boolean => resultNumber > documentCount && resultNumber <= resultCount;
  let kept = "";
  let from = 0;
  for (const { start, end, resultNumbers } of findCitationAnchorGroups(answer)) {
    if (!resultNumbers.some(isRecorded)) continue;
    const documents = resultNumbers.filter((resultNumber) => resultNumber <= documentCount);
    kept += answer.slice(from, start) + (documents.length > 0 ? documents.map((resultNumber) => `[[${resultNumber}]]`).join("") : "[[?]]");
    from = end;
  }
  return kept + answer.slice(from);
};
