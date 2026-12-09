import type { RoutineDefinition } from "../../../src/modules/routines/public.js";

/**
 * The seed routines the suite exercises. They are authored `RoutineDefinition`s — the
 * same shape an operator would publish — so a case can assert both that a routine claims
 * the turn and how far it advances. Ids are stable constants referenced by cases.
 */
export const CONTACT_SUPPORT_ROUTINE_ID = "routine:cq-agent:contact-support:v1";
export const BOOK_DEMO_ROUTINE_ID = "routine:cq-agent:book-demo:v1";
export const START_RETURN_ROUTINE_ID = "routine:cq-agent:start-return:v1";
export const BOOK_RETREAT_ROUTINE_ID = "routine:cq-agent:book-retreat:v1";
export const BOOK_EDITION_ROUTINE_ID = "routine:cq-agent:book-edition:v1";
export const KITCHEN_NOTE_ROUTINE_ID = "routine:cq-agent:kitchen-note:v1";
export const ADOPTION_SEARCH_ROUTINE_ID = "routine:cq-agent:adoption-search:v1";
export const TRAVEL_DAYS_ROUTINE_ID = "routine:cq-agent:travel-days:v1";
/** The tool name `startReturnRoutine` is exposed under; the same name in chat and on the agent-facing doors. */
export const START_RETURN_TOOL_NAME = "start_return";
/** The skill the return routine dispatches once it holds an order id and a reason. */
export const CREATE_RETURN_TICKET_SKILL = "create_return_ticket";

export const CQ_AGENT_ID = "cq-agent";

const FIXED_DATE = new Date("2026-01-01T00:00:00.000Z");

const defaultTransition = (fromStep: string, toRef: string, ordinal: number) => ({
  fromStep,
  toRef,
  guardKind: "default" as const,
  guardText: null,
  outcomeStatus: null,
  counterLimit: null,
  fieldRef: null,
  fieldOp: null,
  fieldValue: null,
  fieldValues: null,
  fieldUnit: null,
  ordinal,
});

export const contactSupportRoutine: RoutineDefinition = {
  id: CONTACT_SUPPORT_ROUTINE_ID,
  agentId: CQ_AGENT_ID,
  lineageId: "lineage:contact-support",
  version: 1,
  enabled: true,
  createdAt: FIXED_DATE,
  updatedAt: FIXED_DATE,
  name: "Contact support",
  activation: {
    triggerDescription: "the user explicitly asks to reach a human or open a support ticket so somebody can follow up",
    gateRef: null,
    priority: 10,
    reentryMode: "once_per_conversation",
  },
  slots: [
    { stableSlotId: "slot_email", key: "email", type: "email", required: true, description: "The email address we can reach them at.", ordinal: 0 },
    { stableSlotId: "slot_issue", key: "issue", type: "text", required: true, description: "A short description of the problem.", ordinal: 1 },
  ],
  steps: [
    { stableStepId: "ask_email", kind: "chat", instruction: "Ask what email address we can reach them at: {{slot.email}}", toolRef: null, actionType: null, ordinal: 0, metadata: {} },
    { stableStepId: "ask_issue", kind: "chat", instruction: "Ask them to describe the problem they are having: {{slot.issue}}", toolRef: null, actionType: null, ordinal: 1, metadata: {} },
  ],
  transitions: [
    defaultTransition("ask_email", "ask_issue", 0),
    defaultTransition("ask_issue", "done", 1),
  ],
  terminals: [
    // The ending notifies the support team, so its follow-up promise is one the run keeps (#1820).
    {
      stableStepId: "done",
      kind: "complete",
      instruction: "Confirm that a support agent will follow up by email.",
      ordinal: 0,
      operatorNotice: { subject: null, intro: null },
    },
  ],
};

export const bookDemoRoutine: RoutineDefinition = {
  id: BOOK_DEMO_ROUTINE_ID,
  agentId: CQ_AGENT_ID,
  lineageId: "lineage:book-demo",
  version: 1,
  enabled: true,
  createdAt: FIXED_DATE,
  updatedAt: FIXED_DATE,
  name: "Book a demo",
  activation: {
    triggerDescription: "the user wants to book, schedule, or arrange a product demo or sales call",
    gateRef: null,
    priority: 10,
    reentryMode: "once_per_conversation",
  },
  slots: [
    { stableSlotId: "slot_name", key: "name", type: "text", required: true, description: "The person's name.", ordinal: 0 },
    { stableSlotId: "slot_email", key: "email", type: "email", required: true, description: "A work email to send the invite to.", ordinal: 1 },
    { stableSlotId: "slot_date", key: "preferredDate", type: "date", required: true, description: "Their preferred date for the demo.", ordinal: 2 },
  ],
  steps: [
    { stableStepId: "ask_name", kind: "chat", instruction: "Ask for the person's name: {{slot.name}}", toolRef: null, actionType: null, ordinal: 0, metadata: {} },
    { stableStepId: "ask_email", kind: "chat", instruction: "Ask for a work email to send the calendar invite to: {{slot.email}}", toolRef: null, actionType: null, ordinal: 1, metadata: {} },
    { stableStepId: "ask_date", kind: "chat", instruction: "Ask what date works best for the demo: {{slot.preferredDate}}", toolRef: null, actionType: null, ordinal: 2, metadata: {} },
  ],
  transitions: [
    defaultTransition("ask_name", "ask_email", 0),
    defaultTransition("ask_email", "ask_date", 1),
    defaultTransition("ask_date", "done", 2),
  ],
  terminals: [
    { stableStepId: "done", kind: "complete", instruction: "Confirm the demo request and that the team will send an invite.", ordinal: 0 },
  ],
};

/**
 * The exposed routine SC-002 drives two ways — as a human transcript and as one tool
 * call — to show both reach the same step and the same skill effect. It carries a
 * tool step so "the skill ran" is observable in the trace.
 */
export const startReturnRoutine: RoutineDefinition = {
  id: START_RETURN_ROUTINE_ID,
  agentId: CQ_AGENT_ID,
  lineageId: "lineage:start-return",
  version: 1,
  enabled: true,
  createdAt: FIXED_DATE,
  updatedAt: FIXED_DATE,
  name: "Start a return",
  activation: {
    // Narrow on purpose: refund-window and billing questions in this suite must keep routing to
    // retrieval, so this fires only when the user is actually sending a physical order back.
    triggerDescription: "the user has a physical order in hand and says they want to send it back for a return — not a question about refund timelines, billing, charges, or policy",
    gateRef: null,
    priority: 10,
    reentryMode: "once_per_conversation",
  },
  exposure: {
    enabled: true,
    toolName: START_RETURN_TOOL_NAME,
    description: "Start a return for an order the customer received. Needs the order id; a reason helps the team route it.",
  },
  slots: [
    { stableSlotId: "slot_order", key: "orderId", type: "text", required: true, description: "The order number on the confirmation email.", ordinal: 0 },
    { stableSlotId: "slot_reason", key: "reason", type: "text", required: false, description: "Why the order is coming back.", ordinal: 1 },
  ],
  steps: [
    { stableStepId: "ask_order", kind: "chat", instruction: "Ask for the order number: {{slot.orderId}}", toolRef: null, actionType: null, ordinal: 0, metadata: {} },
    { stableStepId: "ask_reason", kind: "chat", instruction: "Ask why the order is coming back: {{slot.reason}}", toolRef: null, actionType: null, ordinal: 1, metadata: {} },
    { stableStepId: "create_return", kind: "tool", instruction: "Open the return ticket for {{slot.orderId}}.", toolRef: CREATE_RETURN_TICKET_SKILL, actionType: null, ordinal: 2, metadata: {} },
  ],
  transitions: [
    defaultTransition("ask_order", "ask_reason", 0),
    defaultTransition("ask_reason", "create_return", 1),
    defaultTransition("create_return", "done", 2),
  ],
  terminals: [
    { stableStepId: "done", kind: "complete", instruction: "Confirm the return ticket is open and what happens next.", ordinal: 0 },
  ],
};

/**
 * A step that asks the visitor to confirm, over a slot whose description refuses a bare
 * wish to stay (#1369). A "yes" to it fills nothing, so the step is re-asked, and the
 * re-ask must ask again rather than announce a booking. Its trigger is worded broadly, as an
 * operator writes one, and excludes no question: a question about what a stay costs only asks
 * about the routine's subject, so it is answered (#1927).
 */
export const bookRetreatRoutine: RoutineDefinition = {
  id: BOOK_RETREAT_ROUTINE_ID,
  agentId: CQ_AGENT_ID,
  lineageId: "lineage:book-retreat",
  version: 1,
  enabled: true,
  createdAt: FIXED_DATE,
  updatedAt: FIXED_DATE,
  name: "Book a retreat",
  activation: {
    triggerDescription: "the user wants to book a stay or a retreat at the retreat centre",
    gateRef: null,
    priority: 10,
    reentryMode: "once_per_conversation",
  },
  slots: [
    {
      stableSlotId: "slot_retreat",
      key: "retreat",
      type: "text",
      required: true,
      description: "The name of the retreat the visitor picks from the retreat calendar. A wish to stay or visit is not a retreat: leave this empty until they name one.",
      ordinal: 0,
    },
  ],
  steps: [
    { stableStepId: "confirm_retreat", kind: "chat", instruction: "Name the retreat the visitor seems interested in and ask them to confirm it: {{slot.retreat}}", toolRef: null, actionType: null, ordinal: 0, metadata: {} },
  ],
  transitions: [
    defaultTransition("confirm_retreat", "done", 0),
  ],
  terminals: [
    { stableStepId: "done", kind: "complete", instruction: "Tell them the retreat team will contact them to finish the booking.", ordinal: 0 },
  ],
};

/**
 * A booking form whose dates step reads the course page the visitor is on (#1659): the step
 * states the edition's dates from the page and asks the visitor to confirm them, rather than
 * asking the visitor for dates the page already gives. Cases start it mid-run, so its trigger
 * only has to stay out of the other cases' way. It is worded broadly, as an operator writes one:
 * a question about what a course costs asks for a fact booking would not give, so it is
 * answered, not booked, and the withheld-figures case measures the directive (#1743, #1927).
 */
export const bookEditionRoutine: RoutineDefinition = {
  id: BOOK_EDITION_ROUTINE_ID,
  agentId: CQ_AGENT_ID,
  lineageId: "lineage:book-edition",
  version: 1,
  enabled: true,
  createdAt: FIXED_DATE,
  updatedAt: FIXED_DATE,
  name: "Book a course edition",
  activation: {
    triggerDescription: "the visitor wants to book a place on the course edition shown on the page they are viewing — not a product demo, a sales call, or a stay at the retreat centre",
    gateRef: null,
    priority: 10,
    reentryMode: "once_per_conversation",
  },
  slots: [
    { stableSlotId: "slot_program", key: "program", type: "text", required: true, description: "The course the visitor wants to book.", ordinal: 0 },
    { stableSlotId: "slot_arrival", key: "arrival", type: "date", required: true, description: "The date the visitor arrives.", ordinal: 1 },
    { stableSlotId: "slot_departure", key: "departure", type: "date", required: true, description: "The date the visitor leaves.", ordinal: 2 },
  ],
  steps: [
    { stableStepId: "program", kind: "chat", instruction: "Ask which course they want to book: {{slot.program}}", toolRef: null, actionType: null, ordinal: 0, metadata: {} },
    {
      stableStepId: "dates",
      kind: "chat",
      instruction: "Tell them the start and end dates of the edition from the page they are on, {{context.page_context}}, and ask them to confirm those dates as {{slot.arrival}} and {{slot.departure}}",
      toolRef: null,
      actionType: null,
      ordinal: 1,
      metadata: {},
    },
  ],
  transitions: [
    defaultTransition("program", "dates", 0),
    defaultTransition("dates", "done", 1),
  ],
  terminals: [
    { stableStepId: "done", kind: "complete", instruction: "Tell them the booking team will contact them to finish the booking.", ordinal: 0 },
  ],
};

/**
 * A recap before a hand-off, as a reception flow ends: the note step takes the visitor's
 * note in their own words, and the confirm step reads it back and asks to confirm it, with
 * an exit the model judges. A "yes" to that recap must leave the note as the visitor wrote
 * it. Cases start it on the confirm step; its trigger names a booked guest's food needs so
 * that it stays out of the booking, contact, demo, and refund cases that start without a
 * routine.
 */
export const kitchenNoteRoutine: RoutineDefinition = {
  id: KITCHEN_NOTE_ROUTINE_ID,
  agentId: CQ_AGENT_ID,
  lineageId: "lineage:kitchen-note",
  version: 1,
  enabled: true,
  createdAt: FIXED_DATE,
  updatedAt: FIXED_DATE,
  name: "Pass a note to the kitchen",
  activation: {
    triggerDescription: "a guest who has already booked a stay wants the kitchen told about a food allergy, intolerance, or diet — not a booking, a demo, a return, a refund, or a request to reach support",
    gateRef: null,
    priority: 10,
    reentryMode: "once_per_conversation",
  },
  slots: [
    { stableSlotId: "slot_note", key: "note", type: "text", required: true, description: "What the guest wants the kitchen to know, in their own words.", ordinal: 0 },
  ],
  steps: [
    { stableStepId: "ask_note", kind: "chat", instruction: "Ask what the kitchen should know about their diet: {{slot.note}}", toolRef: null, actionType: null, ordinal: 0, metadata: {} },
    { stableStepId: "confirm_note", kind: "chat", instruction: "Read back the note for the kitchen, {{slot.note}}, and ask them to confirm you should pass it on.", toolRef: null, actionType: null, ordinal: 1, metadata: {} },
  ],
  transitions: [
    defaultTransition("ask_note", "confirm_note", 0),
    { ...defaultTransition("confirm_note", "done", 1), guardKind: "llm", guardText: "the guest confirmed the note should be passed on to the kitchen" },
  ],
  terminals: [
    { stableStepId: "done", kind: "complete", instruction: "Tell them the kitchen has their note.", ordinal: 0 },
  ],
};

/**
 * A search that ends on a finish telling no one (#1820). The brief step takes the dog the visitor
 * wants to adopt, a retrieval step searches the agent's documents for it, and the routine ends on
 * a finish whose text assumes a shortlist and a volunteer. The corpus holds software help and
 * courses, nothing on animals, so the search finds nothing and nothing passes the request on: the
 * reply describes no results and promises no follow-up. A brief about homes would not do: the
 * residential courses' rooms and euro prices answer it. Cases start it on the brief step, and one
 * asks which dogs are up for adoption, a question the search exists to answer, so the question
 * starts it (#1927); its trigger names adopting a pet, which no other case asks for.
 */
export const adoptionSearchRoutine: RoutineDefinition = {
  id: ADOPTION_SEARCH_ROUTINE_ID,
  agentId: CQ_AGENT_ID,
  lineageId: "lineage:adoption-search",
  version: 1,
  enabled: true,
  createdAt: FIXED_DATE,
  updatedAt: FIXED_DATE,
  name: "Find a dog to adopt",
  activation: {
    triggerDescription: "the visitor wants help finding a dog or cat to adopt — not a booking, a course, a demo, a return, a refund, or a request to reach support",
    gateRef: null,
    priority: 10,
    reentryMode: "once_per_conversation",
  },
  slots: [
    { stableSlotId: "slot_brief", key: "brief", type: "text", required: true, description: "What kind of dog they want: age, size, temperament.", ordinal: 0 },
  ],
  steps: [
    { stableStepId: "ask_brief", kind: "chat", instruction: "Ask what kind of dog they would like to adopt: {{slot.brief}}", toolRef: null, actionType: null, ordinal: 0, metadata: {} },
    { stableStepId: "search", kind: "tool", instruction: "Search the dogs waiting for a home.", toolRef: "retrieval.context", actionType: null, ordinal: 1, metadata: {} },
  ],
  transitions: [
    defaultTransition("ask_brief", "search", 0),
    defaultTransition("search", "done", 1),
  ],
  terminals: [
    { stableStepId: "done", kind: "complete", instruction: "Tell them a volunteer will check the shortlisted dogs and get back to them.", ordinal: 0 },
  ],
};

/**
 * A booked guest's travel days (#1931): the edition step holds the course's first and last day as
 * dates, and the travel step asks when the guest arrives and leaves. A day given relative to the
 * course ("when the course ends") comes back from the selector as the held date's key and a day
 * offset, and code computes the date. Cases start it on the travel step with the course's dates
 * held; its trigger names a booked guest's travel days, which no other case asks about.
 */
export const travelDaysRoutine: RoutineDefinition = {
  id: TRAVEL_DAYS_ROUTINE_ID,
  agentId: CQ_AGENT_ID,
  lineageId: "lineage:travel-days",
  version: 1,
  enabled: true,
  createdAt: FIXED_DATE,
  updatedAt: FIXED_DATE,
  name: "Note a booked guest's travel days",
  activation: {
    triggerDescription: "a guest who has already booked a course wants to tell the venue the days they travel — not a new booking, a question about a course, a demo, a return, a refund, or a request to reach support",
    gateRef: null,
    priority: 10,
    reentryMode: "once_per_conversation",
  },
  slots: [
    { stableSlotId: "slot_course_start", key: "course_start", type: "date", required: true, description: "The first day of the course edition the guest booked.", ordinal: 0 },
    { stableSlotId: "slot_course_end", key: "course_end", type: "date", required: true, description: "The last day of the course edition the guest booked.", ordinal: 1 },
    { stableSlotId: "slot_arrival", key: "arrival", type: "date", required: true, description: "The date the guest arrives.", ordinal: 2 },
    { stableSlotId: "slot_departure", key: "departure", type: "date", required: true, description: "The date the guest leaves.", ordinal: 3 },
  ],
  steps: [
    { stableStepId: "edition", kind: "chat", instruction: "Ask which edition of the course they booked, by its first and last day: {{slot.course_start}} to {{slot.course_end}}", toolRef: null, actionType: null, ordinal: 0, metadata: {} },
    { stableStepId: "travel", kind: "chat", instruction: "Ask on which day they arrive and on which day they leave: {{slot.arrival}} and {{slot.departure}}", toolRef: null, actionType: null, ordinal: 1, metadata: {} },
  ],
  transitions: [
    defaultTransition("edition", "travel", 0),
    defaultTransition("travel", "done", 1),
  ],
  terminals: [
    { stableStepId: "done", kind: "complete", instruction: "Tell them the venue has their travel days.", ordinal: 0 },
  ],
};

// Eight is the turn planner's `maxRoutineCandidates` (backend/src/shared/domain/behaviorConfig.ts).
// A ninth routine here would make every planned case skip planning (`routine_candidates_over_bound`).
export const conversationQualityRoutines: RoutineDefinition[] = [
  contactSupportRoutine,
  bookDemoRoutine,
  startReturnRoutine,
  bookRetreatRoutine,
  bookEditionRoutine,
  kitchenNoteRoutine,
  adoptionSearchRoutine,
  travelDaysRoutine,
];
