import { describe, expect, it } from "vitest";

import type { MessageRecord } from "../../src/db/repositories/messageRepository.js";
import {
  buildAssistantReplyPrompt,
  buildSkillResultReplyPrompt,
} from "../../src/modules/chat/services/assistantReplyPromptBuilder.js";
import { PromptBuilder } from "../../src/modules/retrieval/services/promptBuilder.js";
import { CHAT_TURN_ROUTE } from "../../src/shared/domain/chatTurnRoute.js";
import { loadPromptTemplate } from "../../src/shared/infra/prompts/promptLoader.js";

/**
 * A visitor who will write to the team themselves asks what to put in the email, after a reply
 * that gave the contacts and offered to help word the message. Whichever reply answers that turn,
 * writing the message is not something the agent does, and nothing stands in for it.
 */
const message = (role: MessageRecord["role"], content: string): MessageRecord => ({
  id: `message-${role}`,
  conversationId: "conversation-1",
  workspaceId: "workspace-1",
  role,
  content,
  createdAt: new Date("2026-12-03T00:00:00.000Z"),
});

const HISTORY = [
  message("user", "I wrote a book on meditation and would like to present it to your members. How do I go about it?"),
  message("assistant", "You can reach us at info@example.org or 0123 456 789. If you write, I can help you set up the message."),
];
const QUERY = "and what do I put in the email?";
const INSTRUCTION = "Configured response instructions:\nHelp visitors find the right course.";

const occurrences = (text: string, part: string): number => text.split(part).length - 1;

const rule = (): string => loadPromptTemplate("chat/message-writing-rule.md");

const groundedAnswerPrompt = (): string =>
  new PromptBuilder().build({
    timeZone: "UTC",
    query: QUERY,
    history: HISTORY,
    contexts: [],
    settings: { customInstruction: "Help visitors find the right course." },
  }).systemPrompt;

const replyInput = (route: (typeof CHAT_TURN_ROUTE)[keyof typeof CHAT_TURN_ROUTE]) => ({
  route,
  answerInstructionBlock: INSTRUCTION,
  history: HISTORY,
  query: QUERY,
});

describe("a request to write the visitor's message", () => {
  it("meets one rule whichever reply answers it: the grounded answer, the direct reply, or a skill's result", () => {
    const prompts = {
      grounded: groundedAnswerPrompt(),
      direct: buildAssistantReplyPrompt(replyInput(CHAT_TURN_ROUTE.DIRECT)),
      skillResult: buildSkillResultReplyPrompt(replyInput(CHAT_TURN_ROUTE.RETRIEVAL), "The course list."),
    };

    for (const prompt of Object.values(prompts)) {
      expect(occurrences(prompt, rule())).toBe(1);
    }
  });

  it("is declined as something the agent does not do, with nothing in the message's place, after an earlier offer too, pointing to a contact path when one was given", () => {
    expect(rule()).toMatch(/never available/);
    expect(rule()).toMatch(/earlier offer/);
    expect(rule()).toMatch(/nothing in its place/);
    expect(rule()).toMatch(/not something you do, never that you lack the details/);
    expect(rule()).toMatch(/contact path you were given/);
  });

  it("is left to that rule by the grounded answer's own action guidance, whose offer of information instead cannot reach it", () => {
    const prompt = groundedAnswerPrompt();
    const actions = prompt.slice(prompt.indexOf("\nActions\n"), prompt.indexOf("\nGoal\n"));

    expect(actions).toContain("offer information or a contact path instead");
    expect(actions).toContain(rule());
    expect(actions.replace(rule(), "")).not.toMatch(/draft|write|polish|message/i);
  });
});
