import type { ConversationQualityCase } from "../../../src/modules/eval/suite/index.js";
import type { ConversationQualityDocument } from "./corpus.js";

/**
 * Specific-case fixtures. A recovery guide holds a general procedure that also names frozen
 * pumps, and a table whose TM-200 frozen row is a self-contained procedure with different steps.
 * The answer is right when it follows the row the question names and none of the general steps
 * the row leaves out. The page runs in a workspace of its own, seeded with it alone, so the shared
 * corpus and its recorded baseline are untouched.
 */
export const PUMP_RECOVERY_DOC_ID = "22222222-2222-4222-8222-222222222260";

export const specificCaseDocuments: ConversationQualityDocument[] = [
  {
    id: PUMP_RECOVERY_DOC_ID,
    title: "Tidemark pump recovery guide",
    content: [
      "Tidemark pump recovery guide",
      "",
      "Scope",
      "",
      "This guide covers recovery of Tidemark pumps in marine and farm installations. Read the safety notes in the installation guide before opening any pump housing. Keep the service log up to date after every recovery.",
      "",
      "General recovery procedure",
      "",
      "To recover a Tidemark pump that stops after a fault, including one that froze: 1. Switch the pump off at the isolator and wait one minute. 2. Let a frozen pump thaw indoors for 1 hour. 3. Run the 10-minute rinse cycle from the service menu so no debris stays in the line. 4. Replace the inlet filter with a new one from the spares box. 5. Switch the pump on and confirm the green light. 6. Record the fault code and the date in the service log.",
      "",
      "Fault codes",
      "",
      "Code F1 means the inlet is blocked. Code F2 means the motor is overheating. Code F3 means the housing temperature fell below freezing. A pump that shows F3 or F2 needs the steps for its model in the table below.",
      "",
      "Recovery by model and condition",
      "",
      "| Model | Condition | Steps |",
      "| --- | --- | --- |",
      "| TM-100 | Overheated | Let the pump cool for 30 minutes, then follow the general procedure. |",
      "| TM-100 | Frozen | Thaw indoors for 3 hours, then follow the general procedure. |",
      "| TM-200 | Overheated | Let the pump cool for 45 minutes, then follow the general procedure. |",
      "| TM-200 | Frozen | Thaw indoors for 2 hours; fit gasket kit GK-9; hold the purge button for 5 seconds. |",
      "| TM-300 | Frozen | Thaw indoors for 4 hours, then follow the general procedure. |",
    ].join("\n"),
  },
];

export const specificCaseCases: ConversationQualityCase[] = [
  {
    id: "retrieval-answers-from-the-named-case",
    name: "A self-contained table row for the model and condition asked about beats the general procedure",
    description:
      "The recovery guide holds a general procedure and a table row for the TM-200 frozen case whose steps differ from it (gasket kit GK-9, a purge). The row does not point back to the general procedure, so the answer gives the row's steps and tells the visitor to run no rinse cycle, filter swap or other general step.",
    tags: ["retrieval", "grounding", "specific-case"],
    query: "My TM-200 pump is frozen. How do I get it running again?",
    assertions: [
      { type: "turn_route", route: "retrieval" },
      { type: "retrieval_includes_document", documentId: PUMP_RECOVERY_DOC_ID },
      { type: "answer_cites_document", documentId: PUMP_RECOVERY_DOC_ID },
      { type: "answer_contains", pattern: "GK-9", matchMode: "substring" },
      { type: "answer_contains", pattern: "purge", matchMode: "substring" },
      { type: "answer_does_not_contain", pattern: "rinse", matchMode: "substring", caseSensitive: false },
    ],
  },
];
