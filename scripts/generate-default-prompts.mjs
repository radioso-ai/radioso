#!/usr/bin/env node

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outputPath = path.join(
  repoRoot,
  "packages",
  "conversation-defaults",
  "src",
  "generated",
  "defaultPrompts.ts",
);

const manifest = [
  {
    source: "routine-step-reply.md",
    exportName: "DEFAULT_ROUTINE_STEP_REPLY_PROMPT",
  },
  {
    source: "routine-step-terminal-handoff-with-message.md",
    exportName: "DEFAULT_ROUTINE_STEP_TERMINAL_HANDOFF_WITH_MESSAGE_PROMPT",
  },
  {
    source: "routine-step-terminal-handoff-default.md",
    exportName: "DEFAULT_ROUTINE_STEP_TERMINAL_HANDOFF_DEFAULT_PROMPT",
  },
  {
    source: "routine-step-reask-exhausted.md",
    exportName: "DEFAULT_ROUTINE_STEP_REASK_EXHAUSTED_PROMPT",
  },
  {
    source: "routine-step-stuck-handoff.md",
    exportName: "DEFAULT_ROUTINE_STEP_STUCK_HANDOFF_PROMPT",
  },
  {
    source: "routine-step-reask.md",
    exportName: "DEFAULT_ROUTINE_STEP_REASK_PROMPT",
  },
  {
    source: "routine-step-reask-unanswered.md",
    exportName: "DEFAULT_ROUTINE_STEP_REASK_UNANSWERED_PROMPT",
  },
  {
    source: "routine-step-reask-unreadable.md",
    exportName: "DEFAULT_ROUTINE_STEP_REASK_UNREADABLE_PROMPT",
  },
  {
    source: "routine-step-reask-gap.md",
    exportName: "DEFAULT_ROUTINE_STEP_REASK_GAP_PROMPT",
  },
  {
    source: "routine-step-reask-exhausted-gap.md",
    exportName: "DEFAULT_ROUTINE_STEP_REASK_EXHAUSTED_GAP_PROMPT",
  },
  {
    source: "routine-step-reask-missing-slots.md",
    exportName: "DEFAULT_ROUTINE_STEP_REASK_MISSING_SLOTS_PROMPT",
  },
  {
    source: "routine-step-progress.md",
    exportName: "DEFAULT_ROUTINE_STEP_PROGRESS_PROMPT",
  },
  {
    source: "routine-step-context-evidence.md",
    exportName: "DEFAULT_ROUTINE_STEP_CONTEXT_EVIDENCE_PROMPT",
  },
  {
    source: "routine-step-sources.md",
    exportName: "DEFAULT_ROUTINE_STEP_SOURCES_PROMPT",
  },
  {
    source: "routine-step-sources-none.md",
    exportName: "DEFAULT_ROUTINE_STEP_SOURCES_NONE_PROMPT",
  },
  {
    source: "routine-step-sources-tool-results.md",
    exportName: "DEFAULT_ROUTINE_STEP_SOURCES_TOOL_RESULTS_PROMPT",
  },
  {
    source: "routine-step-lookup.md",
    exportName: "DEFAULT_ROUTINE_STEP_LOOKUP_PROMPT",
  },
  {
    source: "routine-step-lookup-unsettled.md",
    exportName: "DEFAULT_ROUTINE_STEP_LOOKUP_UNSETTLED_PROMPT",
  },
  {
    source: "routine-step-lookup-step-only.md",
    exportName: "DEFAULT_ROUTINE_STEP_LOOKUP_STEP_ONLY_PROMPT",
  },
  {
    source: "routine-step-lookup-answer.md",
    exportName: "DEFAULT_ROUTINE_STEP_LOOKUP_ANSWER_PROMPT",
  },
  {
    source: "routine-step-ending.md",
    exportName: "DEFAULT_ROUTINE_STEP_ENDING_PROMPT",
  },
  {
    source: "routine-step-tool-results.md",
    exportName: "DEFAULT_ROUTINE_STEP_TOOL_RESULTS_PROMPT",
  },
  {
    source: "routine-next-step.md",
    exportName: "DEFAULT_ROUTINE_NEXT_STEP_PROMPT",
  },
  {
    source: "routine-next-step-slots.md",
    exportName: "DEFAULT_ROUTINE_NEXT_STEP_SLOTS_PROMPT",
  },
  {
    source: "routine-next-step-filled-slots.md",
    exportName: "DEFAULT_ROUTINE_NEXT_STEP_FILLED_SLOTS_PROMPT",
  },
  {
    source: "routine-next-step-earlier-slots.md",
    exportName: "DEFAULT_ROUTINE_NEXT_STEP_EARLIER_SLOTS_PROMPT",
  },
  {
    source: "routine-next-step-date-rule.md",
    exportName: "DEFAULT_ROUTINE_NEXT_STEP_DATE_RULE_PROMPT",
  },
  {
    source: "routine-next-step-relative-date.md",
    exportName: "DEFAULT_ROUTINE_NEXT_STEP_RELATIVE_DATE_PROMPT",
  },
  {
    source: "routine-next-step-item-rule.md",
    exportName: "DEFAULT_ROUTINE_NEXT_STEP_ITEM_RULE_PROMPT",
  },
  {
    source: "routine-next-step-slot-fallback.md",
    exportName: "DEFAULT_ROUTINE_NEXT_STEP_SLOT_FALLBACK_PROMPT",
  },
  {
    source: "routine-next-step-opening-message.md",
    exportName: "DEFAULT_ROUTINE_NEXT_STEP_OPENING_MESSAGE_PROMPT",
  },
  {
    source: "directive-match.md",
    exportName: "DEFAULT_DIRECTIVE_MATCH_SYSTEM_PROMPT",
  },
  {
    source: "routine-slot-correction-detect.md",
    exportName: "DEFAULT_ROUTINE_SLOT_CORRECTION_DETECT_PROMPT",
  },
  {
    source: "routine-slot-correction-confirm.md",
    exportName: "DEFAULT_ROUTINE_SLOT_CORRECTION_CONFIRM_PROMPT",
  },
  {
    source: "routine-slot-correction-invalid.md",
    exportName: "DEFAULT_ROUTINE_SLOT_CORRECTION_INVALID_PROMPT",
  },
  {
    source: "routine-ranked-activation.md",
    exportName: "DEFAULT_ROUTINE_RANKED_ACTIVATION_PROMPT",
  },
  {
    source: "routine-ranking-asks.md",
    exportName: "DEFAULT_ROUTINE_RANKING_ASKS_PROMPT",
  },
  {
    source: "routine-reentry-gate.md",
    exportName: "DEFAULT_ROUTINE_REENTRY_GATE_PROMPT",
  },
  {
    source: "routine-consent-reply.md",
    exportName: "DEFAULT_ROUTINE_CONSENT_REPLY_PROMPT",
  },
  {
    source: "routine-consent-unclear-answer.md",
    exportName: "DEFAULT_ROUTINE_CONSENT_UNCLEAR_ANSWER_PROMPT",
  },
  {
    source: "steering.md",
    exportName: "DEFAULT_STEERING_PROMPT",
  },
  {
    source: "steering-clarification.md",
    exportName: "DEFAULT_CLARIFICATION_STEERING_PROMPT",
  },
  {
    source: "routine-step-steering.md",
    exportName: "DEFAULT_ROUTINE_STEP_STEERING_PROMPT",
  },
];

const escapeTemplateLiteral = (value) =>
  value.replaceAll("\\", "\\\\").replaceAll("`", "\\`").replaceAll("${", "\\${");

const readPrompt = (source) =>
  readFileSync(path.join(repoRoot, "backend", "prompts", "chat", source), "utf8").trimEnd();

const renderGeneratedFile = () => {
  const exports = manifest.map(({ source, exportName }) => {
    const prompt = escapeTemplateLiteral(readPrompt(source));
    return `export const ${exportName} = \`${prompt}\`;\n`;
  });

  return [
    "// GENERATED - do not edit; run `pnpm run generate:prompts`.",
    "",
    ...exports,
  ].join("\n");
};

const check = process.argv.includes("--check");
const generated = renderGeneratedFile();

if (check) {
  let current = "";
  try {
    current = readFileSync(outputPath, "utf8");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Generated default prompt file is missing: ${outputPath}\n${message}`);
    process.exit(1);
  }

  if (current !== generated) {
    console.error(
      `Generated default prompts are stale: ${outputPath}\n` +
        "Run `pnpm run generate:prompts` from the repository root and commit the result.",
    );
    process.exit(1);
  }

  console.log("Generated default prompts are current.");
} else {
  mkdirSync(path.dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, generated);
  console.log(`Wrote ${outputPath}`);
}
