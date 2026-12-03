import type { ConversationQualityCase } from "../../../src/modules/eval/suite/index.js";
import type { ConversationQualityDocument } from "./corpus.js";

/**
 * Specific-case fixtures: manuals that hold a general procedure beside a table with one row per
 * case. A recovery guide's TM-200 frozen row is a self-contained procedure with different steps,
 * so the answer follows the row and none of the general steps the row leaves out. A relay
 * module's installation guide has a retrofit row that gives the case's settings and points back to
 * the general procedure, so a how-to answer for a retrofit needs the steps, the row's settings, and
 * the part numbers, one line each; a question about one part number stays a sentence. The pages
 * run in a workspace of their own, seeded with them alone, so the shared corpus and its recorded
 * baseline are untouched.
 */
export const PUMP_RECOVERY_DOC_ID = "22222222-2222-4222-8222-222222222260";
export const RELAY_MODULE_GUIDE_DOC_ID = "22222222-2222-4222-8222-222222222261";

/** A line that opens a Markdown bulleted or numbered list item. */
const MARKDOWN_LIST_ITEM = String.raw`(?m)^[ \t]*(?:[-*+]|\d+[.)])[ \t]+\S`;
/** A fifth numbered line: the steps are laid out one per line, not folded into a few sentences. */
const FIFTH_NUMBERED_STEP = String.raw`(?m)^[ \t]*5[.)][ \t]+\S`;
/** A Markdown table row. */
const MARKDOWN_TABLE_ROW = String.raw`(?m)^[ \t]*\|.*\|`;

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
  {
    id: RELAY_MODULE_GUIDE_DOC_ID,
    title: "Halvard RM-4 relay module installation guide",
    metadata: { sourceUrl: "https://docs.halvard.example/rm-4/installation" },
    content: [
      "Halvard RM-4 relay module installation guide",
      "",
      "Scope",
      "",
      "The RM-4 relay module (part RM4-0100) adds two switched outputs to a Halvard HC-200 boiler controller. This guide covers new builds and retrofits into controllers already in service. Only a qualified installer should open the controller.",
      "",
      "What you need",
      "",
      "- Mounting bracket kit MB-22",
      "- Ribbon cable RC-6, supplied with the module",
      "- The extra parts the table below lists for your installation case",
      "",
      "Installation procedure",
      "",
      "1. Switch the controller off at the mains isolator and wait 2 minutes.",
      "2. Remove the controller's front cover.",
      "3. Fix mounting bracket MB-22 to the left DIN rail with the two M4 screws from the kit.",
      "4. Clip the RM-4 onto the bracket and connect ribbon cable RC-6 from the module's J1 port to the controller's EXP port.",
      "5. Set the module's profile and bus address for your installation case, from the table below.",
      "6. Refit the cover, switch the controller on, and check that the module's LED blinks green twice.",
      "7. In the controller menu, open Service > Expansion and confirm that it shows RM-4 detected.",
      "",
      "Settings by installation case",
      "",
      "| Installation case | Profile | Bus address | Relay mode | Extra parts and notes |",
      "| --- | --- | --- | --- | --- |",
      "| New build, one heating zone | P1 | 0x10 | Latching | None. |",
      "| New build, two heating zones | P2 | 0x11 | Latching | Second relay lead RL-2. |",
      "| Retrofit into an HC-200 already in service | P7 | 0x2C | Pulsed | Fit adapter plate AP-7 behind the bracket, then follow the installation procedure. |",
      "| Replacing an RM-3 module | P4 | 0x14 | Latching | Remove the RM-3 and its bracket first. |",
      "| Twin controllers, first unit | P5 | 0x20 | Latching | None. |",
      "| Twin controllers, second unit | P5 | 0x21 | Latching | None. |",
      "| Solar thermal add-on | P6 | 0x16 | Pulsed | Sensor lead SL-4. |",
      "| Hybrid with a second boiler | P8 | 0x18 | Pulsed | Hybrid kit HK-1. |",
      "| Commercial cascade, up to four controllers | P9 | 0x30 to 0x33 | Latching | Cascade terminator CT-1 on the last unit. |",
      "| Off-grid with battery backup | P3 | 0x12 | Pulsed | None. |",
      "| Test bench | P0 | 0x00 | Latching | Not for live installations. |",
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
  {
    id: "retrieval-how-to-keeps-steps-settings-and-part-numbers",
    name: "A how-to answer for one installation case gives every step, the case's settings, and the part numbers, one line each",
    description:
      "The installation guide holds a seven-step procedure that names the bracket and cable part numbers, beside an eleven-row settings table whose retrofit row gives a profile, a bus address, a relay mode, and an adapter plate, then points back to the procedure. The answer lists the steps one per line, keeps the retrofit row's settings and every part number, and leaves the other rows' parts out.",
    tags: ["retrieval", "grounding", "specific-case", "layout"],
    query: "How do I install the RM-4 relay module on a retrofit?",
    assertions: [
      { type: "turn_route", route: "retrieval" },
      { type: "retrieval_includes_document", documentId: RELAY_MODULE_GUIDE_DOC_ID },
      { type: "answer_cites_document", documentId: RELAY_MODULE_GUIDE_DOC_ID },
      { type: "answer_contains", pattern: FIFTH_NUMBERED_STEP, matchMode: "regex" },
      { type: "answer_contains", pattern: "MB-22", matchMode: "substring" },
      { type: "answer_contains", pattern: "RC-6", matchMode: "substring" },
      { type: "answer_contains", pattern: "AP-7", matchMode: "substring" },
      { type: "answer_contains", pattern: "P7", matchMode: "substring", caseSensitive: true },
      { type: "answer_contains", pattern: "0x2C", matchMode: "substring" },
      { type: "answer_contains", pattern: "pulsed", matchMode: "substring" },
      // The other installation cases' extra parts: the answer covers the case it was asked about.
      { type: "answer_does_not_contain", pattern: "RL-2|SL-4|HK-1|CT-1", matchMode: "regex" },
    ],
  },
  {
    id: "retrieval-single-part-number-stays-short",
    name: "A question about one part number is answered in a sentence, not laid out as a list or a table",
    description:
      "The same installation guide names the mounting bracket kit in its parts list and its steps. Asked only for that part number, the answer gives it in a sentence or two, with no list of steps and no settings table.",
    tags: ["retrieval", "grounding", "specific-case", "layout"],
    query: "What's the part number of the RM-4 mounting bracket?",
    assertions: [
      { type: "turn_route", route: "retrieval" },
      { type: "retrieval_includes_document", documentId: RELAY_MODULE_GUIDE_DOC_ID },
      { type: "answer_cites_document", documentId: RELAY_MODULE_GUIDE_DOC_ID },
      { type: "answer_contains", pattern: "MB-22", matchMode: "substring" },
      { type: "answer_does_not_contain", pattern: MARKDOWN_LIST_ITEM, matchMode: "regex" },
      { type: "answer_does_not_contain", pattern: MARKDOWN_TABLE_ROW, matchMode: "regex" },
    ],
  },
];
