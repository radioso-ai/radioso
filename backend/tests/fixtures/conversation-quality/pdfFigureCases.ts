import type { ConversationQualityCase } from "../../../src/modules/eval/suite/index.js";
import { buildLumenManualPdf } from "./lumenManualPdf.js";
import { buildLumenScheduleManualPdf } from "./lumenScheduleManualPdf.js";

/**
 * An uploaded document the runner imports as a file, as an operator's upload does, so the
 * document worker processes it the way it processes any PDF (page reading included).
 */
export interface ConversationQualityFileDocument {
  id: string;
  title: string;
  filename: string;
  mimeType: string;
  build: () => Promise<Buffer>;
}

/**
 * PDF figure case (#1935). The answer exists only in a picture: the manual's serial settings
 * dialog shows the selected baud rate, and the page's text layer never names it. The document
 * worker reads a page that carries an embedded picture with the workspace's chat model and merges
 * what it saw into the document's text before chunking, so the case passes only when that reading
 * ran. It runs in a workspace of its own, seeded with this one PDF, so the shared corpus and its
 * recorded baseline are untouched.
 */
export const LUMEN_MANUAL_DOC_ID = "22222222-2222-4222-8222-222222222250";
export const LUMEN_SCHEDULE_MANUAL_DOC_ID = "22222222-2222-4222-8222-222222222251";

export const pdfFigureDocuments: ConversationQualityFileDocument[] = [
  {
    id: LUMEN_MANUAL_DOC_ID,
    title: "Lumen-7 harbour light controller: serial setup",
    filename: "lumen-7-serial-setup.pdf",
    mimeType: "application/pdf",
    build: buildLumenManualPdf,
  },
  {
    id: LUMEN_SCHEDULE_MANUAL_DOC_ID,
    title: "Lumen-7 harbour light controller: lamp schedule and beacon profiles",
    filename: "lumen-7-lamp-schedule.pdf",
    mimeType: "application/pdf",
    build: buildLumenScheduleManualPdf,
  },
];

export const pdfFigureCases: ConversationQualityCase[] = [
  {
    id: "pdf-figure-answer-only-in-screenshot",
    name: "An answer that exists only in a screenshot inside an uploaded PDF is found",
    description:
      "The Lumen-7 manual's serial setup page shows the settings dialog as a picture with 38400 selected as the baud rate; no text of the PDF names it. The answer quotes 38400 and cites the manual, which only holds once page reading has merged the figure into the document's text (#1935).",
    tags: ["retrieval", "pdf-figure"],
    query: "Which baud rate should I use for the serial settings on the Lumen-7?",
    assertions: [
      { type: "turn_route", route: "retrieval" },
      { type: "retrieval_includes_document", documentId: LUMEN_MANUAL_DOC_ID },
      { type: "answer_cites_document", documentId: LUMEN_MANUAL_DOC_ID },
      { type: "answer_contains", pattern: "38400", matchMode: "substring" },
    ],
  },
  {
    id: "pdf-figure-marked-option-over-shown-value",
    name: "A settings screenshot's marked option is the answer, not the value the screen shows",
    description:
      "The lamp schedule screen in the Lumen-7 manual shows schedule mode set to Manual, while a green box marks Astronomical, which the page tells the reader to set. The answer must give Astronomical, so the page reading has to write the marked option as the field's value.",
    tags: ["retrieval", "pdf-figure"],
    query: "What should I set the schedule mode to on the Lumen-7?",
    assertions: [
      { type: "turn_route", route: "retrieval" },
      { type: "retrieval_includes_document", documentId: LUMEN_SCHEDULE_MANUAL_DOC_ID },
      { type: "answer_cites_document", documentId: LUMEN_SCHEDULE_MANUAL_DOC_ID },
      { type: "answer_contains", pattern: "Astronomical", matchMode: "substring" },
    ],
  },
  {
    id: "pdf-figure-sparse-table-in-poster",
    name: "A sparse table inside a poster keeps each value on its own row",
    description:
      "The Lumen-7 workshop poster maps vessel classes to beacon profiles in small print, one filled cell per row, each in a different column from its neighbours. A pilot boat takes the coastal profile with a long flash; the rows around it take the harbour and offshore profiles with other patterns, so a reading that slides values one row gives the wrong pattern.",
    tags: ["retrieval", "pdf-figure"],
    query: "Which beacon pattern does a pilot boat use with the Lumen-7?",
    assertions: [
      { type: "turn_route", route: "retrieval" },
      { type: "retrieval_includes_document", documentId: LUMEN_SCHEDULE_MANUAL_DOC_ID },
      { type: "answer_cites_document", documentId: LUMEN_SCHEDULE_MANUAL_DOC_ID },
      { type: "answer_contains", pattern: "long flash", matchMode: "substring", caseSensitive: false },
    ],
  },
  {
    id: "pdf-figure-diagram-path-to-update",
    name: "A diagram's line from a case to its update is the answer",
    description:
      "The Lumen-7 retrofit diagram joins each vessel class box by a coloured line to the firmware update or lamp driver it needs, two lines through an adapter harness, and a table in the same picture repeats the class labels. A dredger built up to 2016 takes firmware update LX-5.3, while the 2017-2021 dredger beside it takes LX-6.0. Only the line links a class to its update, so the answer holds only when the page reading keeps each line as a path from the class to its update; an answer that offers LX-6.0 as well, hedging between the two, fails.",
    tags: ["retrieval", "pdf-figure"],
    query: "Which firmware update does a dredger built up to 2016 need for the Lumen-7?",
    assertions: [
      { type: "turn_route", route: "retrieval" },
      { type: "retrieval_includes_document", documentId: LUMEN_SCHEDULE_MANUAL_DOC_ID },
      { type: "answer_cites_document", documentId: LUMEN_SCHEDULE_MANUAL_DOC_ID },
      { type: "turn_answer_coverage", coverage: "answered" },
      { type: "answer_contains", pattern: "LX-5.3", matchMode: "substring" },
      { type: "answer_does_not_contain", pattern: "LX-6.0", matchMode: "substring" },
    ],
  },
];
