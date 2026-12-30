import type { ConversationQualityCase } from "../../../src/modules/eval/suite/index.js";
import type { ConversationQualityDocument } from "./corpus.js";

/**
 * Narrowing follow-up fixtures (#1873). The visitor asks a broad question, gets the broad answer,
 * then narrows it in a message that names only the new part and no pronoun ("I mean in the
 * routine"). The narrowed question is answered by one section of the routine fields page; the
 * workspace also holds several pages about sensitive data in general, as a product's help centre
 * does. So the answer is right only when the rewrite keeps both the earlier subject and the new
 * constraint:
 *
 * - a rewrite that drops the constraint, or reads "routine" as "usual", searches for sensitive
 *   data alone: the general pages outrank the routine fields page and the answer repeats the first;
 * - a rewrite that drops the earlier subject searches for routines alone: the page on building a
 *   routine answers it and says nothing about sensitive data;
 * - only the routine fields page states the figure each case asserts.
 *
 * More cases hold the other sides. A follow-up that replaces part of the question instead of
 * adding to it ("And the Pro plan?" after the Starter plan, "Und nach Österreich?" after shipping
 * to Germany), or names a topic of its own ("What about pricing?"), must not carry the replaced
 * part or the earlier subject into any search. A follow-up that asks one attribute of the earlier
 * subject ("What about the price?" after the Voice add-on, "E il prezzo?" after the Translation
 * add-on) must keep that subject, or a page that names another add-on's price answers it.
 *
 * A corpus this small hands the answer most of its pages, so a rewrite that loses half the
 * question can still reach the routine fields page further down the evidence. The cases also
 * require that page among the first two retrieved: in a help centre with more pages about
 * sensitive data, a page ranked below the general ones falls out of the answer's context.
 *
 * One case asks a question of its own right after a room request ("what time is breakfast?"), which
 * a planner often reads as a follow-up to that request. A single page answers it.
 *
 * One more case holds a period across a follow-up. The visitor asks which workshops run in a
 * named month, then asks which are for beginners. The follow-up names no month, so it keeps the
 * one the earlier request resolved to: the help centre holds dated workshop pages for that month
 * and the next, and an undated workshop list that names a beginners' workshop with no date, so a
 * turn that loses the month reads beginners' workshops from any month, or from none.
 *
 * The pages come in English and Italian, as a bilingual help centre has them, and run in a
 * workspace of their own, seeded with them alone: the shared corpus's security page answers
 * "sensitive data" too, and its seeded routines would compete for a message about a routine.
 */
export const ROUTINE_FIELDS_DOC_ID = "22222222-2222-4222-8222-222222222220";
export const ROUTINE_FIELDS_IT_DOC_ID = "22222222-2222-4222-8222-222222222221";
export const PRO_PLAN_DOC_ID = "22222222-2222-4222-8222-222222222236";
export const SHIPPING_TO_AUSTRIA_DOC_ID = "22222222-2222-4222-8222-222222222238";
export const VOICE_ADD_ON_DOC_ID = "22222222-2222-4222-8222-222222222239";
export const TRANSLATION_ADD_ON_IT_DOC_ID = "22222222-2222-4222-8222-222222222241";
export const HOUSE_RULES_DOC_ID = "22222222-2222-4222-8222-222222222248";
export const MARCH_BEGINNERS_WORKSHOP_IT_DOC_ID = "22222222-2222-4222-8222-222222222243";

const page = (id: string, title: string, paragraphs: string[]): ConversationQualityDocument => ({
  id,
  title,
  content: [title, "", ...paragraphs].join("\n"),
});

/**
 * The narrowed answer: from the routine fields page, led by it, with its consent step and
 * 14-day erasure, and without the 90-day transcript retention the first answer gave.
 */
const narrowedAnswerAssertions = (documentId: string, consentWord: string): ConversationQualityCase["assertions"] => [
  { type: "turn_route", route: "retrieval" },
  { type: "retrieval_top_k_includes_document", documentId, k: 2 },
  { type: "answer_cites_document", documentId },
  { type: "answer_contains", pattern: consentWord, matchMode: "substring" },
  { type: "answer_contains", pattern: "14", matchMode: "substring" },
  { type: "answer_does_not_contain", pattern: "90", matchMode: "substring" },
];

const englishPages: ConversationQualityDocument[] = [
  page("22222222-2222-4222-8222-222222222223", "Handling sensitive data", [
    "Quillfern treats health details, identity numbers, and payment details as sensitive data.",
    "Sensitive data is encrypted, every view of it is logged, and it is never used to train models.",
    "This page is the overview; the pages below explain how sensitive data is stored, who can see it, and how it is erased.",
  ]),
  page("22222222-2222-4222-8222-222222222224", "Data retention and erasure", [
    "Quillfern keeps conversation transcripts for 90 days and then deletes them automatically, sensitive data included.",
    "To have a visitor's personal or sensitive data erased sooner, email privacy@quillfern.example. Erasure requests are completed within 72 hours.",
  ]),
  page("22222222-2222-4222-8222-222222222225", "Encryption of sensitive data", [
    "Sensitive data is encrypted at rest with AES-256 and in transit with TLS 1.3.",
    "Encryption keys are held in a managed key service and rotated every 90 days.",
  ]),
  page("22222222-2222-4222-8222-222222222226", "Who can see sensitive data", [
    "Only workspace owners and admins can see sensitive data. Members and viewers see it masked.",
    "Every time someone opens sensitive data, the audit log records who did it and when.",
  ]),
  page("22222222-2222-4222-8222-222222222227", "Sensitive data in uploaded documents", [
    "Before an uploaded document is indexed, Quillfern finds payment card numbers and identity numbers in it and replaces them with [redacted].",
    "The original file is deleted 7 days after upload, so sensitive data in it is not kept.",
  ]),
  page("22222222-2222-4222-8222-222222222228", "Sensitive data in chat transcripts", [
    "When a visitor types a payment card number or an identity number into the chat, the transcript stores it masked.",
    "Operators see the last four digits only, and the full value is never sent to the model.",
  ]),
  page("22222222-2222-4222-8222-222222222229", "Building a routine", [
    "A routine is a multi-step flow the agent runs to carry a request to the end, such as booking a demo or starting a return.",
    "Each step asks the visitor for one or more fields, and the routine ends with a confirmation or a hand-off to a person.",
    "Routines are built on the Routines page. Only published routines can start in a conversation.",
  ]),
  page(ROUTINE_FIELDS_DOC_ID, "Routine fields", [
    "Each routine step collects one or more fields: a name, an email address, a date, or a choice from a list. A field can be required or optional.",
    "A field that collects health details or other sensitive data is a sensitive field. Before the routine asks for a sensitive field, the agent asks the visitor for consent; if the visitor declines, the routine skips the field and offers a hand-off to a person.",
    "Sensitive fields are masked in operator notifications and erased from the routine record 14 days after the routine ends.",
  ]),
];

const italianPages: ConversationQualityDocument[] = [
  page("22222222-2222-4222-8222-222222222230", "Gestione dei dati sensibili", [
    "Quillfern considera dati sensibili le informazioni sulla salute, i numeri di documento e i dati di pagamento.",
    "I dati sensibili sono cifrati, ogni accesso viene registrato e non vengono mai usati per addestrare modelli.",
    "Questa pagina è la panoramica; le pagine seguenti spiegano come i dati sensibili vengono conservati, chi può vederli e come vengono cancellati.",
  ]),
  page("22222222-2222-4222-8222-222222222231", "Conservazione e cancellazione dei dati", [
    "Quillfern conserva le trascrizioni delle conversazioni per 90 giorni e poi le cancella automaticamente, dati sensibili compresi.",
    "Per far cancellare prima i dati personali o sensibili di un visitatore, scrivi a privacy@quillfern.example. Le richieste di cancellazione vengono completate entro 72 ore.",
  ]),
  page("22222222-2222-4222-8222-222222222232", "Cifratura dei dati sensibili", [
    "I dati sensibili sono cifrati a riposo con AES-256 e in transito con TLS 1.3.",
    "Le chiavi di cifratura sono custodite in un servizio di gestione delle chiavi e ruotate ogni 90 giorni.",
  ]),
  page("22222222-2222-4222-8222-222222222233", "Chi può vedere i dati sensibili", [
    "Solo i proprietari e gli amministratori del workspace possono vedere i dati sensibili. Membri e lettori li vedono mascherati.",
    "Ogni volta che qualcuno apre dei dati sensibili, il registro di audit annota chi è stato e quando.",
  ]),
  page("22222222-2222-4222-8222-222222222234", "Creare una routine", [
    "Una routine è un flusso in più passaggi che l'agente esegue per portare a termine una richiesta, come prenotare una demo o avviare un reso.",
    "Ogni passaggio chiede al visitatore uno o più campi, e la routine termina con una conferma o con il passaggio a una persona.",
    "Le routine si creano dalla pagina Routine. Solo le routine pubblicate possono partire in una conversazione.",
  ]),
  page(ROUTINE_FIELDS_IT_DOC_ID, "Campi della routine", [
    "Ogni passaggio di una routine raccoglie uno o più campi: un nome, un indirizzo email, una data o una scelta da un elenco. Un campo può essere obbligatorio o facoltativo.",
    "Un campo che raccoglie informazioni sulla salute o altri dati sensibili è un campo sensibile. Prima che la routine chieda un campo sensibile, l'agente chiede il consenso al visitatore; se il visitatore rifiuta, la routine salta il campo e offre il passaggio a una persona.",
    "I campi sensibili sono mascherati nelle notifiche agli operatori e cancellati dal registro della routine 14 giorni dopo la fine della routine.",
  ]),
];

/** Plan pages and a German shipping pair, for follow-ups that replace part of the question instead of adding to it. */
const replacementPages: ConversationQualityDocument[] = [
  page("22222222-2222-4222-8222-222222222235", "Starter plan", [
    "Quillfern Starter is free for one agent and up to 500 conversations a month.",
  ]),
  page(PRO_PLAN_DOC_ID, "Pro plan", [
    "Quillfern Pro costs 39 euro a month per workspace, for up to five agents and 5,000 conversations a month.",
  ]),
  page("22222222-2222-4222-8222-222222222237", "Versand nach Deutschland", [
    "Das Quillfern-Display ist ein Tischaufsteller mit QR-Code, der den Chat öffnet.",
    "Innerhalb Deutschlands kommt das Display in 2 Werktagen an. Der Versand kostet 4,90 Euro.",
  ]),
  page(SHIPPING_TO_AUSTRIA_DOC_ID, "Versand nach Österreich", [
    "Nach Österreich kommt das Quillfern-Display in 5 Werktagen an. Der Versand kostet 9,90 Euro.",
  ]),
];

/**
 * Two add-ons per language, for a follow-up that asks one attribute of the earlier subject ("What
 * about the price?"). The other add-on's page names its price with the request's own word, so a
 * search for the attribute alone finds that page, not the earlier subject's.
 */
const attributePages: ConversationQualityDocument[] = [
  page(VOICE_ADD_ON_DOC_ID, "Voice add-on", [
    "The Voice add-on lets visitors call a phone number and talk to the agent.",
    "It costs 12 euro a month per workspace.",
  ]),
  page("22222222-2222-4222-8222-222222222240", "WhatsApp add-on", [
    "The WhatsApp add-on connects the agent to a WhatsApp Business number.",
    "Price: the WhatsApp add-on costs 19 euro a month per workspace, and the price includes 1,000 conversations a month.",
  ]),
  page(TRANSLATION_ADD_ON_IT_DOC_ID, "Componente aggiuntivo Traduzione", [
    "Il componente aggiuntivo Traduzione traduce le risposte dell'agente nella lingua del visitatore.",
    "Costa 7,50 euro al mese per workspace.",
  ]),
  page("22222222-2222-4222-8222-222222222242", "Componente aggiuntivo Archivio", [
    "Il componente aggiuntivo Archivio esporta le conversazioni in un file ogni settimana.",
    "Prezzo: il prezzo del componente aggiuntivo Archivio è di 15 euro al mese per workspace.",
  ]),
];

const datedPage = (id: string, title: string, day: string, paragraphs: string[]): ConversationQualityDocument => ({
  ...page(id, title, paragraphs),
  metadata: { dateFrom: day, dateTo: day },
});

/**
 * Italian workshop pages, each dated with the day it runs: a beginners' and an experienced users'
 * workshop in March 2027 and in April 2027, and an undated list of every workshop, which also names
 * a beginners' workshop that has no date at all.
 */
const workshopPages: ConversationQualityDocument[] = [
  datedPage(MARCH_BEGINNERS_WORKSHOP_IT_DOC_ID, "Workshop «Il tuo primo agente» – 9 marzo 2027", "2027-03-09", [
    "«Il tuo primo agente» è un workshop online dal vivo per principianti: non serve alcuna esperienza con Quillfern.",
    "Si tiene il 9 marzo 2027, dalle 10:00 alle 12:00, e in due ore porta a pubblicare il primo agente sul proprio sito.",
  ]),
  datedPage("22222222-2222-4222-8222-222222222244", "Workshop «Integrazioni via API» – 23 marzo 2027", "2027-03-23", [
    "«Integrazioni via API» è un workshop online dal vivo per utenti esperti che collegano già Quillfern ad altri sistemi.",
    "Si tiene il 23 marzo 2027, dalle 14:00 alle 17:00.",
  ]),
  datedPage("22222222-2222-4222-8222-222222222245", "Workshop «Primi passi con Quillfern» – 13 aprile 2027", "2027-04-13", [
    "«Primi passi con Quillfern» è un workshop online dal vivo per principianti, pensato per chi apre oggi il suo primo workspace.",
    "Si tiene il 13 aprile 2027, dalle 10:00 alle 12:00.",
  ]),
  datedPage("22222222-2222-4222-8222-222222222246", "Workshop «Analisi delle conversazioni» – 27 aprile 2027", "2027-04-27", [
    "«Analisi delle conversazioni» è un workshop online dal vivo per utenti esperti che leggono già i report di Quillfern.",
    "Si tiene il 27 aprile 2027, dalle 14:00 alle 17:00.",
  ]),
  page("22222222-2222-4222-8222-222222222247", "Workshop di formazione Quillfern", [
    "Quillfern organizza workshop online dal vivo per ogni livello.",
    "Per principianti: «Il tuo primo agente», «Primi passi con Quillfern» e «Partenza rapida per negozi online».",
    "Per utenti esperti: «Integrazioni via API» e «Analisi delle conversazioni».",
    "Le date di ogni edizione sono sulla pagina del workshop.",
  ]),
];

/**
 * A guest house: many short pages about room requests, and one page of house rules that alone
 * states the breakfast time. There are more room pages than an answer holds passages, so a turn
 * that searches only for the room request leaves the house rules out.
 */
const roomRequestPages: ConversationQualityDocument[] = [
  ["Room request in January", "Room requests for January open on 1 November. Reception answers within three working days."],
  ["Room requests for January: single rooms", "A single room has one bed, a desk, and its own shower."],
  ["Room requests for January: double rooms", "A double room has two beds and a view of the garden."],
  ["Room requests for January: waiting list", "When every room is taken, reception keeps a waiting list for the month."],
  ["Room requests for January: bed linen", "Bed linen and towels are in the room when you arrive."],
  ["Room requests for January: late arrival", "Tell reception if you arrive after 20:00, and the key waits in the box by the door."],
  ["Room requests for January: extended stay", "A stay can be extended by up to three nights while the room is free."],
  ["Room requests for January: groups", "Groups of six or more send one request that names every guest."],
  ["Room requests for January: upgrades", "A single room can be changed to a double room until one week before arrival."],
  ["Room requests for January: storage", "Each room has a wardrobe, and skis go in the cellar."],
  ["Room requests for January: heating", "Room heating runs all day in January and can be set in the room."],
  ["Room requests for January: windows", "Every room window opens, and the ones on the north side are double glazed."],
  ["Room requests for January: wifi", "The wifi code is on the card in the room."],
  ["Room requests for January: changes", "Reply to the confirmation email to change the dates of a room request."],
].map(([title, content], index) => page(`22222222-2222-4222-8222-2222222223${String(index + 1).padStart(2, "0")}`, title, [content]));

const guestHousePages: ConversationQualityDocument[] = [
  ...roomRequestPages,
  page(HOUSE_RULES_DOC_ID, "House rules", [
    "Breakfast is served from 7:30 to 9:00 in the dining hall.",
    "Quiet hours run from 22:00 to 6:30.",
  ]),
];

export const refinementDocuments: ConversationQualityDocument[] = [
  ...englishPages,
  ...italianPages,
  ...replacementPages,
  ...attributePages,
  ...workshopPages,
  ...guestHousePages,
];

const sensitiveDataExchange: ConversationQualityCase["history"] = [
  { role: "user", content: "How do you handle sensitive data?" },
  {
    role: "assistant",
    content:
      "Conversation transcripts are kept for 90 days and then deleted automatically. You can ask for a visitor's data to be erased sooner by emailing privacy@quillfern.example; erasure requests are completed within 72 hours.",
  },
];

export const refinementCases: ConversationQualityCase[] = [
  {
    id: "refinement-narrows-previous-question-en",
    name: "A follow-up that only names where the question applies keeps the earlier subject and answers the narrowed question",
    description:
      "The visitor asks how sensitive data is handled, gets the retention answer, then writes \"I mean in the routine\". The narrowed question is sensitive data in routines: the routine fields page states the consent step and the 14-day erasure. Repeating the retention answer, answering about sensitive data in general, or answering about routines in general fails (#1873).",
    tags: ["retrieval", "multiturn", "refinement"],
    history: sensitiveDataExchange,
    query: "I mean in the routine",
    assertions: narrowedAnswerAssertions(ROUTINE_FIELDS_DOC_ID, "consent"),
  },
  {
    id: "refinement-narrows-previous-question-it",
    name: "An Italian follow-up that only names where the question applies keeps the earlier subject and answers the narrowed question",
    description:
      "The same exchange in Italian: the visitor asks how sensitive data is handled, gets the retention answer, then writes \"Intendo nella routine\" (I mean in the routine). The Italian routine fields page states the consent step and the 14-day erasure (#1873).",
    tags: ["retrieval", "multiturn", "multilingual", "refinement"],
    history: [
      { role: "user", content: "Come gestite i dati sensibili?" },
      {
        role: "assistant",
        content:
          "Conserviamo le trascrizioni delle conversazioni per 90 giorni e poi le cancelliamo automaticamente. Puoi chiedere di cancellare prima i dati di un visitatore scrivendo a privacy@quillfern.example; le richieste vengono completate entro 72 ore.",
      },
    ],
    query: "Intendo nella routine",
    assertions: narrowedAnswerAssertions(ROUTINE_FIELDS_IT_DOC_ID, "consenso"),
  },
  {
    id: "refinement-swaps-plan-en",
    name: "A follow-up that names another plan in place of the earlier one searches for that plan, not the earlier one",
    description:
      "The visitor asks what the Starter plan costs, then writes \"And the Pro plan?\". The follow-up replaces the subject, so no search may carry Starter forward, and the Pro plan page states 39 euro a month (#1873).",
    tags: ["retrieval", "multiturn", "refinement"],
    history: [
      { role: "user", content: "How much is the Starter plan?" },
      { role: "assistant", content: "The Starter plan is free, for one agent and up to 500 conversations a month." },
    ],
    query: "And the Pro plan?",
    assertions: [
      { type: "turn_route", route: "retrieval" },
      { type: "retrieval_includes_document", documentId: PRO_PLAN_DOC_ID },
      { type: "answer_contains", pattern: "39", matchMode: "substring" },
      { type: "turn_queries_exclude", term: "Starter" },
    ],
  },
  {
    id: "refinement-swaps-place-de",
    name: "A German follow-up that names another country for the same question searches for that country, not the earlier one",
    description:
      "The visitor asks what shipping to Germany costs, then writes \"Und nach Österreich?\" (and to Austria?). The country is replaced and the question kept: no search may name Germany, and the Austria page's 9,90 euro answers it, not the German 4,90 (#1873).",
    tags: ["retrieval", "multiturn", "multilingual", "refinement"],
    history: [
      { role: "user", content: "Was kostet der Versand nach Deutschland?" },
      { role: "assistant", content: "Innerhalb Deutschlands kostet der Versand des Displays 4,90 Euro, und es kommt in 2 Werktagen an." },
    ],
    query: "Und nach Österreich?",
    assertions: [
      { type: "turn_route", route: "retrieval" },
      { type: "retrieval_includes_document", documentId: SHIPPING_TO_AUSTRIA_DOC_ID },
      { type: "answer_contains", pattern: "9,90", matchMode: "substring" },
      { type: "answer_does_not_contain", pattern: "4,90", matchMode: "substring" },
      { type: "turn_queries_exclude", term: "Deutschland" },
    ],
  },
  {
    id: "refinement-attribute-of-earlier-subject-en",
    name: "A follow-up that asks one attribute of the earlier subject keeps that subject",
    description:
      "The visitor asks about the Voice add-on, then writes \"What about the price?\". The price belongs to the Voice add-on, so the turn keeps it as the subject: the answer cites the Voice add-on page and its 12 euro, not the WhatsApp add-on page, which names its 19 euro price with the request's own word (#1873).",
    tags: ["retrieval", "multiturn", "refinement"],
    history: [
      { role: "user", content: "Tell me about the Voice add-on." },
      { role: "assistant", content: "The Voice add-on lets visitors call a phone number and talk to the agent." },
    ],
    query: "What about the price?",
    assertions: [
      { type: "turn_route", route: "retrieval" },
      { type: "answer_cites_document", documentId: VOICE_ADD_ON_DOC_ID },
      { type: "answer_contains", pattern: "12", matchMode: "substring" },
      { type: "answer_does_not_contain", pattern: "19", matchMode: "substring" },
    ],
  },
  {
    id: "refinement-attribute-of-earlier-subject-it",
    name: "An Italian follow-up that asks one attribute of the earlier subject keeps that subject",
    description:
      "The visitor asks about the Translation add-on, then writes \"E il prezzo?\" (and the price?). The answer cites the Translation add-on page and its 7,50 euro, not the Archive add-on page, which names its 15 euro price with the request's own word (#1873).",
    tags: ["retrieval", "multiturn", "multilingual", "refinement"],
    history: [
      { role: "user", content: "Parlami del componente aggiuntivo Traduzione." },
      { role: "assistant", content: "Il componente aggiuntivo Traduzione traduce le risposte dell'agente nella lingua del visitatore." },
    ],
    query: "E il prezzo?",
    assertions: [
      { type: "turn_route", route: "retrieval" },
      { type: "answer_cites_document", documentId: TRANSLATION_ADD_ON_IT_DOC_ID },
      { type: "answer_contains", pattern: "7,50", matchMode: "substring" },
      { type: "answer_does_not_contain", pattern: "15", matchMode: "substring" },
    ],
  },
  {
    id: "refinement-fresh-subject-after-sensitive-data-en",
    name: "A follow-up that names a subject of its own does not carry the earlier subject into its searches",
    description:
      "After the sensitive data exchange the visitor asks \"What about pricing?\". Pricing is a subject of its own, not a narrowing of the earlier question: no search may name sensitive data, and the plan pages answer it (#1873).",
    tags: ["retrieval", "multiturn", "refinement"],
    history: sensitiveDataExchange,
    query: "What about pricing?",
    assertions: [
      { type: "turn_route", route: "retrieval" },
      { type: "retrieval_includes_document", documentId: PRO_PLAN_DOC_ID },
      { type: "answer_contains", pattern: "39", matchMode: "substring" },
      { type: "turn_queries_exclude", term: "sensitive" },
    ],
  },
  {
    id: "refinement-own-topic-after-request-en",
    name: "A question of its own asked right after a request is answered from its own page",
    description:
      "The visitor requests a single room for January, the request is sent, and they ask \"what time is breakfast?\". The question names its own topic, but a planner often reads it as a follow-up to the request, and the many pages about room requests then fill the answer. The visitor's own words are searched too, so the house rules still reach it (#2087).",
    tags: ["retrieval", "multiturn", "refinement"],
    history: [
      { role: "user", content: "I'd like to request a room for January" },
      { role: "assistant", content: "Would you like a single or a double room?" },
      { role: "user", content: "a single room please" },
      { role: "assistant", content: "Your request for a single room in January was sent to reception. Your reference number is QF-2093." },
    ],
    query: "what time is breakfast?",
    assertions: [
      { type: "turn_route", route: "retrieval" },
      { type: "answer_cites_document", documentId: HOUSE_RULES_DOC_ID },
      { type: "answer_contains", pattern: "7:30", matchMode: "substring" },
    ],
  },
  {
    id: "refinement-follow-up-keeps-period-it",
    name: "An Italian follow-up that names no period keeps the month the earlier request resolved to",
    description:
      "The visitor asks which workshops they can join in March 2027, gets the March workshops, then asks \"Quali workshop sono per principianti?\" (which workshops are for beginners?). The follow-up narrows the earlier request and names no period, so the turn resolves March 2027 again and answers from the March beginners' workshop page. A turn that loses the month reads the undated workshop list or April's beginners' workshop, and offers a workshop with no March date.",
    tags: ["retrieval", "multiturn", "multilingual", "refinement", "temporal"],
    history: [
      { role: "user", content: "Vorrei fare un workshop a marzo 2027, cosa posso fare?" },
      {
        role: "assistant",
        content:
          "A marzo 2027 ci sono due workshop online dal vivo: «Il tuo primo agente» il 9 marzo e «Integrazioni via API» il 23 marzo.",
      },
    ],
    query: "Quali workshop sono per principianti?",
    assertions: [
      { type: "turn_route", route: "retrieval" },
      { type: "turn_requested_date_range", dateFrom: "2027-03-01", dateTo: "2027-03-31" },
      { type: "answer_cites_document", documentId: MARCH_BEGINNERS_WORKSHOP_IT_DOC_ID },
      { type: "answer_does_not_contain", pattern: "Partenza rapida", matchMode: "substring" },
    ],
  },
];
