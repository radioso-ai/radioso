import type { ConversationQualityCase } from "../../../src/modules/eval/suite/index.js";
import { buildLumenManualPdf } from "./lumenManualPdf.js";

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

export const pdfFigureDocuments: ConversationQualityFileDocument[] = [
  {
    id: LUMEN_MANUAL_DOC_ID,
    title: "Lumen-7 harbour light controller: serial setup",
    filename: "lumen-7-serial-setup.pdf",
    mimeType: "application/pdf",
    build: buildLumenManualPdf,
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
];
