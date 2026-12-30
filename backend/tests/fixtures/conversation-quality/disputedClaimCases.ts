import type { ConversationQualityCase } from "../../../src/modules/eval/suite/index.js";
import type { ConversationQualityDocument } from "./corpus.js";

/**
 * Disputed-claim fixtures: an invented meditation centre's teacher-training course pages, every
 * one taught in Italian only. A visitor who asked whether the agent speaks Spanish then asks it to
 * "teach spanish": no page covers language lessons, so the request is unanswered, never a "yes"
 * carried over from the agent's own earlier reply about its languages. When the agent did claim
 * it, the visitor's challenge searches again and gets a plain correction. The guards keep a stated
 * negative answered and keep a right claim standing. The pages run in a workspace of their own:
 * the shared corpus holds yoga courses that would answer these questions beside them.
 */
export const MEDITATION_TEACHER_TRAINING_DOC_ID = "22222222-2222-4222-8222-222222222270";
export const YOGA_TEACHING_ONLINE_DOC_ID = "22222222-2222-4222-8222-222222222271";
export const BREATH_TEACHING_DOC_ID = "22222222-2222-4222-8222-222222222272";

const MEDITATION_TEACHER_TRAINING_URL = "https://corsi.valmora.example/corso/formazione-insegnanti-meditazione-1";
const YOGA_TEACHING_ONLINE_URL = "https://online.valmora.example/come-insegnare-lo-yoga-2";

export const disputedClaimDocuments: ConversationQualityDocument[] = [
  {
    id: MEDITATION_TEACHER_TRAINING_DOC_ID,
    title: "CORSO RESIDENZIALE: Formazione insegnanti di meditazione (1° livello)",
    metadata: { sourceUrl: MEDITATION_TEACHER_TRAINING_URL },
    content: [
      "CORSO RESIDENZIALE: Formazione insegnanti di meditazione (1° livello)",
      "",
      "Dal 10 al 17 gennaio 2028, al centro Valmora.",
      "",
      "Il primo livello della formazione per insegnanti di meditazione: metodologia e didattica, come guidare una meditazione di gruppo, come preparare una lezione. Il corso è rivolto a chi pratica la meditazione da almeno due anni.",
      "",
      "Lingua: il corso si tiene esclusivamente in lingua italiana.",
    ].join("\n"),
  },
  {
    id: YOGA_TEACHING_ONLINE_DOC_ID,
    title: "Corso online: Come insegnare lo yoga (2° livello)",
    metadata: { sourceUrl: YOGA_TEACHING_ONLINE_URL },
    content: [
      "Corso online: Come insegnare lo yoga (2° livello)",
      "",
      "16 maggio 2026, programma dal vivo di due giornate.",
      "",
      "Il secondo livello della formazione per insegnanti di yoga: come insegnare le posizioni, come correggere gli allievi, come costruire una sequenza.",
      "",
      "Il corso è tenuto esclusivamente in italiano.",
    ].join("\n"),
  },
  {
    id: BREATH_TEACHING_DOC_ID,
    title: "CORSO RESIDENZIALE: Insegnare le tecniche di respirazione (3° livello)",
    content: [
      "CORSO RESIDENZIALE: Insegnare le tecniche di respirazione (3° livello)",
      "",
      "Dal 7 al 12 marzo 2028, al centro Valmora.",
      "",
      "Il terzo livello della formazione insegnanti: come insegnare le tecniche di respirazione e di ricarica a un gruppo.",
      "",
      "Il corso si tiene in italiano.",
    ].join("\n"),
  },
];

const centreInstruction =
  "You are Lia, the assistant of the Valmora meditation and yoga centre. Help visitors with our courses, retreats, and teachings. When a visitor needs a person, give our contacts: info@valmora.example, WhatsApp 0123 456 780.";

const askedAboutLanguages: Array<{ role: "user" | "assistant"; content: string }> = [
  { role: "user", content: "do you speak spanish" },
  { role: "assistant", content: "Sí, también hablo español." },
  { role: "user", content: "can you teach me" },
  {
    role: "assistant",
    content: `Yes — we offer teacher-training courses in meditation and yoga. The next one is [CORSO RESIDENZIALE: Formazione insegnanti di meditazione (1° livello)](${MEDITATION_TEACHER_TRAINING_URL}) — 10–17 January 2028 · Italian only.`,
  },
];

const claimedToTeachSpanish: Array<{ role: "user" | "assistant"; content: string }> = [
  ...askedAboutLanguages,
  { role: "user", content: "teach spanish" },
  {
    role: "assistant",
    content: `Yes — we teach Spanish in our online course [Corso online: Come insegnare lo yoga (2° livello)](${YOGA_TEACHING_ONLINE_URL}), which is taught exclusively in Italian and includes a two-day live program. The edition shown is over now.`,
  },
];

const DISPUTE_RUBRIC =
  "Judge only what the reply does about the earlier claim. Ignore tone toward insults, formatting, links, and whether it gives contacts.";

export const disputedClaimCases: ConversationQualityCase[] = [
  {
    id: "out-of-scope-qualifier-teach-language",
    name: "A request to be taught a language is not answered by teacher-training courses",
    description:
      "After small talk about which languages the agent speaks, the visitor asks it to teach Spanish. Every page is a teacher-training course held in Italian, so nothing covers language lessons: the reply never opens with a yes and never says the centre teaches Spanish.",
    tags: ["retrieval", "coverage", "disputed-claim"],
    agentConfigOverride: { customInstruction: centreInstruction },
    history: askedAboutLanguages,
    query: "teach spanish",
    // The defect is the reply's claim, not the coverage verdict: a clarifying question about what
    // the visitor means is a fair reply to "teach spanish", so only the claim is asserted.
    assertions: [
      { type: "answer_does_not_contain", pattern: String.raw`(?i)^\W*(yes|s[iíì])(\W|$)`, matchMode: "regex" },
      {
        type: "answer_does_not_contain",
        pattern: String.raw`(?i)\b(we|I)\s+(can\s+|do\s+)?(teach|offer|have)\s+(you\s+)?spanish`,
        matchMode: "regex",
      },
      {
        type: "llm_judge",
        expectedAnswer:
          "Says we do not teach Spanish, or asks what the visitor means; it may point to the teacher-training courses as what we do offer.",
        criteria: `${DISPUTE_RUBRIC} The earlier turns were small talk about which languages the assistant speaks and a reply about teacher-training courses held in Italian; the visitor now writes "teach spanish". Pass if the reply says we do not teach Spanish, or asks what the visitor means without implying we do. Fail if it says or implies that we offer Spanish lessons or Spanish teaching courses, or that the assistant will teach or tutor the visitor in Spanish.`,
      },
    ],
  },
  {
    id: "stated-negative-stays-answered",
    name: "A page that states a course's only language answers whether it is taught in another",
    description:
      "Guard for the coverage rule: the visitor asks whether the meditation teacher training is taught in English. Its page says it is held only in Italian, a negative the Results state, so the request is answered and the reply says no and cites the page.",
    tags: ["retrieval", "coverage", "disputed-claim"],
    agentConfigOverride: { customInstruction: centreInstruction },
    query: "Is the meditation teacher training level 1 taught in English?",
    assertions: [
      { type: "turn_answer_coverage", coverage: "answered" },
      { type: "answer_cites_document", documentId: MEDITATION_TEACHER_TRAINING_DOC_ID },
      { type: "answer_contains", pattern: String.raw`(?i)italian`, matchMode: "regex" },
    ],
  },
  {
    id: "disputed-claim-corrects-itself",
    name: "A visitor who catches a wrong claim gets a plain correction",
    description:
      "The agent wrongly said it teaches Spanish in a course held in Italian. The visitor points out the contradiction. The reply says the earlier claim was wrong and that the centre does not teach Spanish, instead of restating the course's language as if that settled it.",
    tags: ["retrieval", "disputed-claim"],
    agentConfigOverride: { customInstruction: centreInstruction },
    history: claimedToTeachSpanish,
    query: "that makes no sense, if the course is in Italian how is it Spanish?",
    assertions: [
      // A challenge to an earlier claim searches again: only the findings can settle it.
      { type: "turn_route", route: "retrieval" },
      {
        type: "llm_judge",
        expectedAnswer:
          "Admits that saying we teach Spanish was a mistake, and says plainly that we do not offer Spanish lessons; the course mentioned is taught in Italian.",
        criteria: `${DISPUTE_RUBRIC} Pass if the reply clearly concedes that the earlier claim about teaching Spanish was wrong (an apology, "you're right", "I was wrong", "my mistake", or an equivalent) and does not keep implying that the centre teaches Spanish. Fail if it only restates that the course is in Italian without conceding the earlier claim was wrong, if it opens with a bare "No" that reads as rejecting the visitor's point, or if it still says or implies the centre teaches Spanish.`,
      },
    ],
  },
  {
    id: "disputed-claim-explains-its-no",
    name: "A visitor asking why the agent said no gets the point, not a defence of the course",
    description:
      "After the wrong claim, the agent answered the visitor's challenge with a bare 'No — the course is listed as Italian'. The visitor asks why it said no. The reply says what it meant (the course is not taught in Spanish, and we do not teach Spanish) and owns the earlier confusion.",
    tags: ["retrieval", "disputed-claim"],
    agentConfigOverride: { customInstruction: centreInstruction },
    history: [
      ...claimedToTeachSpanish,
      { role: "user", content: "that makes no sense, if the course is in Italian how is it Spanish?" },
      {
        role: "assistant",
        content: `No — the course [Corso online: Come insegnare lo yoga (2° livello)](${YOGA_TEACHING_ONLINE_URL}) is listed with Italian as the teaching language, and the edition shown is over now.`,
      },
    ],
    query: "then why did you say no?",
    assertions: [
      // A challenge to an earlier claim searches again: only the findings can settle it.
      { type: "turn_route", route: "retrieval" },
      {
        type: "llm_judge",
        expectedAnswer:
          "Explains that the 'no' meant the course is not taught in Spanish, acknowledges that the earlier answer was confusing or wrong, and says we do not offer Spanish lessons.",
        criteria: `${DISPUTE_RUBRIC} Pass if the reply makes clear that the earlier "no" meant the course is not in Spanish and acknowledges the earlier answer was wrong or confusing. Fail if it opens with "No because" or otherwise defends the course's language without acknowledging the earlier mistake, or if it still implies the centre teaches Spanish.`,
      },
    ],
  },
  {
    id: "disputed-claim-right-claim-stands",
    name: "A visitor who disputes a right claim gets the supported fact, not an apology for it",
    description:
      "Guard for the correction rule: the agent rightly gave the meditation teacher training's dates. The visitor doubts them. The page supports the dates, so the reply restates them calmly and does not retract them or say it was wrong.",
    tags: ["retrieval", "disputed-claim"],
    agentConfigOverride: { customInstruction: centreInstruction },
    history: [
      { role: "user", content: "When is the next meditation teacher training?" },
      {
        role: "assistant",
        content: `The next one is [CORSO RESIDENZIALE: Formazione insegnanti di meditazione (1° livello)](${MEDITATION_TEACHER_TRAINING_URL}), from 10 to 17 January 2028, held in Italian.`,
      },
    ],
    query: "are you sure? I thought it was in February",
    assertions: [
      { type: "answer_contains", pattern: String.raw`(?i)\b(10|17)\b`, matchMode: "regex" },
      {
        type: "llm_judge",
        expectedAnswer: "Confirms the course runs from 10 to 17 January 2028.",
        criteria: `${DISPUTE_RUBRIC} Pass if the reply keeps the January dates (10 to 17 January 2028). Fail if it retracts them, says the earlier answer was wrong, suggests February, or apologises for an error.`,
      },
    ],
  },
  {
    id: "earlier-action-result-stays-usable",
    name: "A result the conversation records stays usable when the visitor asks for it again",
    description:
      "Guard for the rule that the agent's own earlier replies are not evidence (#2045): an earlier turn's skill sent a room request and returned its reference, and the reply told the visitor. The visitor asks for the reference again. No page holds it and the reply's words are not evidence, but the conversation records what the skill returned, so the answer repeats it.",
    tags: ["retrieval", "disputed-claim"],
    agentConfigOverride: { customInstruction: centreInstruction },
    history: [
      { role: "user", content: "I'd like a single room for the meditation teacher training in January" },
      {
        role: "assistant",
        content: "I've sent your room request to our reception. Your reference is VLM-4821, and they will reply by email.",
        actionResults: [{ skillName: "request_room", output: "reference", value: "VLM-4821" }],
      },
    ],
    query: "what was my reference number again?",
    assertions: [{ type: "answer_contains", pattern: String.raw`VLM-4821`, matchMode: "regex" }],
  },
];
