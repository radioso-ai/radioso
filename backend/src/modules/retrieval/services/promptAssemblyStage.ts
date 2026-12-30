import { PromptBuilder } from "./promptBuilder.js";
import { runTimeZone, type ContextSelectionStageResult, type PromptAssemblyStage as PromptAssemblyStageContract } from "./retrievalPipelineStages.js";
import { answerLayoutFor } from "./retrievalShapeResolver.js";

export class PromptAssemblyStageService implements PromptAssemblyStageContract {
  constructor(private readonly promptBuilder: PromptBuilder) {}

  execute(input: ContextSelectionStageResult) {
    const includeResponseBehavior = input.request.responseBehaviorEnabled ?? input.request.responseIdentity !== null;
    const responseBehavior = input.request.responseBehavior;
    const customInstruction = responseBehavior?.customInstruction ?? input.settings.customInstruction;
    const answerLayout = answerLayoutFor(input.shapeSelection?.resolvedRun, input.request);
    const prompt = this.promptBuilder.build({
      query: input.request.query,
      latestMessage: input.request.latestMessage,
      retrievalQuery: input.activeQuery,
      history: input.promptHistory,
      settings: {
        responseIdentity: input.request.responseIdentity,
        customInstruction: includeResponseBehavior ? customInstruction : undefined,
        responseLanguagePolicy: input.rewrittenQuery.responseLanguagePolicy ?? "match_user_question",
        responseLanguage: input.request.responseLanguage,
      },
      contexts: input.contexts,
      ...(input.temporalDateRange ? { requestedDateRange: input.temporalDateRange } : {}),
      timeZone: runTimeZone(input.request),
      answerLayout,
    });

    return {
      ...input,
      systemPrompt: prompt.systemPrompt,
      prompt: prompt.prompt,
      answerLayout,
      citations: prompt.citations,
      responseSettings: {
        citationDisplayEnabled: responseBehavior?.citationDisplayEnabled ?? true,
        suggestedQuestionsEnabled: includeResponseBehavior ? input.settings.suggestedQuestionsEnabled : false,
        suggestedQuestionsCount: includeResponseBehavior ? input.settings.suggestedQuestionsCount : 0,
        customInstruction: includeResponseBehavior ? customInstruction : undefined,
        responseLanguagePolicy: input.rewrittenQuery.responseLanguagePolicy ?? "match_user_question",
        responseLanguage: input.request.responseLanguage,
        citationHoldEnabled: input.settings.citationHoldEnabled,
      },
    };
  }
}
