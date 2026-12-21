import { createHash } from "node:crypto";

import { validateExactContentItem, type ExactContentItem } from "../../../shared/domain/exactContent.js";
import { canonicalLocaleTagOf, DEFAULT_AGENT_LOCALE_FALLBACK, localeTagOfLanguage } from "../../../shared/domain/locale.js";
import type { BriefRecord, BriefSlotRecord } from "../contracts/briefs.js";
import type {
  JobDescriptionAgentState,
  JobDescriptionHandOff,
  JobDescriptionItem,
  JobDescriptionMembers,
  JobDescriptionPayload,
  JobDescriptionRefusal,
  JobDescriptionStaleReason,
  JobDescriptionWait,
  JobDescriptionWrites,
} from "../contracts/jobDescription.js";
import { readSlotValue, type SlotKey, type SlotOrigin, type SlotValue } from "../contracts/slots.js";

/**
 * What the job description holds, read from the brief: its items for the card, the writes signing
 * makes, the version token, and the unticked items signing leaves declined. Pure.
 */

interface JobDescriptionFacts {
  readonly brief: Pick<BriefRecord, "id" | "version" | "agentLanguage" | "operatorLanguage" | "signedAt">;
  readonly slots: readonly BriefSlotRecord[];
  readonly agent: Pick<JobDescriptionAgentState, "name" | "assistantDefaultLocale" | "published" | "members">;
  /** Where notices go and whether that is tested; absent when the reading is not for display. */
  readonly handOff?: JobDescriptionHandOff;
}

type Slot<K extends SlotKey> = { readonly record: BriefSlotRecord; readonly value: SlotValue<K> | null };
type Rule = SlotValue<"never_list">["items"][number];

/** Everything a signing writes before the operator unticks anything, with the slots it came from. */
export interface JobDescriptionContent {
  readonly payload: JobDescriptionPayload;
  readonly name: { readonly text: string; readonly origin: SlotOrigin; readonly assumed: boolean };
  readonly voice: { readonly value: SlotValue<"voice">; readonly origin: SlotOrigin; readonly assumed: boolean } | null;
  readonly language: string | null;
  readonly purpose: string;
  readonly instruction: string;
  readonly greeting: { readonly body: string; readonly exactContent: ExactContentItem } | null;
  readonly neverList: Slot<"never_list"> | null;
  readonly routine: Slot<"routine"> | null;
  readonly notes: Slot<"notes"> | null;
}

export type JobDescriptionReading =
  | { readonly state: "ready"; readonly payload: JobDescriptionPayload; readonly content: JobDescriptionContent }
  | { readonly state: "not_ready"; readonly waitingFor: readonly JobDescriptionWait[] }
  | { readonly state: "signed" };

const slotOf = <K extends SlotKey>(slots: readonly BriefSlotRecord[], key: K): Slot<K> | null => {
  const record = slots.find((slot) => slot.key === key);
  return record ? { record, value: readSlotValue(key, record.value) } : null;
};

/** The parts of the agent's instruction, joined with blank lines; each part's schema bounds it, so the sum fits by construction. */
export const composeInstruction = (parts: {
  readonly purpose: string;
  readonly voice: { readonly line: string; readonly style: string } | null;
  readonly adjustment: string | null;
}): string => [parts.purpose, parts.voice ? `${parts.voice.line}\n${parts.voice.style}` : null, parts.adjustment]
  .filter((part): part is string => part !== null && part.length > 0)
  .join("\n\n");

/** The name the operator gave, else the business's, else the first suggestion, else the agent's own. */
const nameOf = (slots: readonly BriefSlotRecord[], agentName: string): JobDescriptionContent["name"] | null => {
  const chosen = slotOf(slots, "name");
  if (chosen?.record.status === "settled" && chosen.value) return { text: chosen.value.text, origin: chosen.record.origin, assumed: false };
  const fallback = slotOf(slots, "business_name")?.value?.text
    ?? slotOf(slots, "voice_options")?.value?.names[0]?.text
    ?? (agentName.trim().length > 0 ? agentName : null);
  return fallback ? { text: fallback, origin: "assumed", assumed: true } : null;
};

/** The voice the operator chose, else the first option, marked assumed. */
const voiceOf = (slots: readonly BriefSlotRecord[]): JobDescriptionContent["voice"] => {
  const chosen = slotOf(slots, "voice");
  if (chosen?.record.status === "settled" && chosen.value) return { value: chosen.value, origin: chosen.record.origin, assumed: false };
  const first = slotOf(slots, "voice_options")?.value?.voices[0];
  return first ? { value: { index: 0, ...first, adjustment: null, greetingKept: true }, origin: "assumed", assumed: true } : null;
};

const waitsOf = (slots: readonly BriefSlotRecord[], name: JobDescriptionContent["name"] | null): JobDescriptionWait[] => {
  const waits: JobDescriptionWait[] = [];
  // A skipped procedure is answered: the drafting that follows it writes the message-taking routine.
  const procedureStatus = slotOf(slots, "procedure")?.record.status;
  if (procedureStatus !== "settled" && procedureStatus !== "skipped") waits.push("procedure");
  else if ((["routine", "never_list", "purpose"] as const).some((key) => slotOf(slots, key) === null)) waits.push("assemble");
  else if (!slotOf(slots, "purpose")?.value) waits.push("purpose_missing");
  if (slotOf(slots, "voice_options") === null) waits.push("identity_options");
  if (name === null) waits.push("name");
  return waits;
};

const item = (fields: Pick<JobDescriptionItem, "itemKey" | "kind" | "lifecycle" | "excludable"> & Partial<JobDescriptionItem>): JobDescriptionItem =>
  ({ line: null, origin: null, sourceRef: null, exactText: null, nameTaken: false, ...fields });

/**
 * The voice's greeting as exact content for the visitors' language, offered only when it would
 * apply: kept by the operator, and valid under the exact-content rules for the agent's locale.
 */
const greetingOf = (voice: JobDescriptionContent["voice"], language: string | null): JobDescriptionContent["greeting"] => {
  if (!voice || !language || !voice.value.greetingKept) return null;
  const exactContent: ExactContentItem = { chips: [], variants: [{ locale: language, body: voice.value.greeting, chipLabels: {} }] };
  // Onboarding supplies no context variables, so every `{{…}}` in a greeting is unknown.
  const validation = validateExactContentItem(exactContent, { agentDefaultLocale: language, availableReferenceKeys: new Set() });
  return validation.ok ? { body: voice.value.greeting, exactContent } : null;
};

const ruleKey = (rule: Rule): string => `rule:${rule.itemKey}`;

const itemsOf = (content: Omit<JobDescriptionContent, "payload">, taken: JobDescriptionAgentState["members"], handOff: JobDescriptionHandOff | undefined): JobDescriptionItem[] => {
  const { voice, greeting, language, neverList, routine, notes } = content;
  const keptRules = (neverList?.value?.items ?? []).filter((rule) => rule.kept);
  const notesItems = notes?.record.status === "settled" ? notes.value?.items ?? [] : [];
  return [
    item({ itemKey: "name", kind: "name", lifecycle: "live", excludable: false, line: content.name.text, origin: content.name.origin }),
    item({ itemKey: "ai_disclosure", kind: "ai_disclosure", lifecycle: "fixed", excludable: false }),
    item({ itemKey: "instruction", kind: "instruction", lifecycle: "draft", excludable: false, line: content.purpose, origin: "generated", exactText: content.instruction }),
    ...(greeting && voice
      ? [item({ itemKey: "greeting", kind: "greeting", lifecycle: "draft", excludable: true, line: greeting.body, origin: voice.origin, sourceRef: voice.value.sourceRef, exactText: greeting.body })]
      : []),
    ...(language ? [item({ itemKey: "language", kind: "language", lifecycle: "live", excludable: false, line: language })] : []),
    ...keptRules.map((rule) => item({
      itemKey: ruleKey(rule), kind: "rule", lifecycle: "draft", excludable: true, line: rule.directive.action, origin: rule.origin,
      nameTaken: taken.directiveNames.includes(rule.directive.name),
    })),
    ...(routine?.value
      ? [item({
        itemKey: "routine", kind: "routine", lifecycle: "draft", excludable: true, line: routine.value.draft.name, origin: routine.record.origin,
        nameTaken: taken.routineNames.includes(routine.value.draft.name),
      })]
      : []),
    ...(notesItems.length > 0
      ? [item({ itemKey: "notes", kind: "notes", lifecycle: "live", excludable: true, origin: "operator", exactText: notesItems.map((note) => note.text).join("\n\n") })]
      : []),
    item({
      itemKey: "hand_off", kind: "hand_off", lifecycle: "fixed", excludable: false,
      line: handOff && handOff.places.length > 0 ? handOff.places.join(", ") : null,
      ...(handOff ? { handOffTested: handOff.tested, handOffCheckedAt: handOff.checkedAt.toISOString() } : {}),
    }),
  ];
};

/** A language the brief stored, as its tag: an older detector stored the language's English name ("English"). */
const storedLanguageTag = (language: string | null | undefined): string | undefined =>
  typeof language === "string" ? canonicalLocaleTagOf(localeTagOfLanguage(language)) : undefined;

/**
 * The visitors' language, as the tag signing writes as the agent's locale: the material's, then the
 * agent's own, then the operator's. A stored value that names no language is passed over rather
 * than dropping the greeting or failing the signing, and a brief naming none falls back to the
 * locale exact content always has.
 */
const languageOf = (facts: JobDescriptionFacts): string =>
  [
    storedLanguageTag(facts.brief.agentLanguage),
    storedLanguageTag(slotOf(facts.slots, "agent_language")?.value?.tag),
    canonicalLocaleTagOf(facts.agent.assistantDefaultLocale),
    canonicalLocaleTagOf(facts.brief.operatorLanguage),
  ].find((tag) => tag !== undefined) ?? DEFAULT_AGENT_LOCALE_FALLBACK;

/** The job description the brief holds now, or what it still waits for. */
export const readJobDescription = (facts: JobDescriptionFacts): JobDescriptionReading => {
  if (facts.brief.signedAt !== null) return { state: "signed" };
  const { slots } = facts;
  const name = nameOf(slots, facts.agent.name);
  const waitingFor = waitsOf(slots, name);
  const purpose = slotOf(slots, "purpose")?.value?.text;
  if (waitingFor.length > 0 || !name || !purpose) return { state: "not_ready", waitingFor };

  const voice = voiceOf(slots);
  const language = languageOf(facts);
  const content: Omit<JobDescriptionContent, "payload"> = {
    name,
    voice,
    language,
    purpose,
    instruction: composeInstruction({ purpose, voice: voice?.value ?? null, adjustment: voice?.value.adjustment ?? null }),
    greeting: greetingOf(voice, language),
    neverList: slotOf(slots, "never_list"),
    routine: slotOf(slots, "routine"),
    notes: slotOf(slots, "notes"),
  };
  const payload: JobDescriptionPayload = {
    name: name.text,
    summary: purpose,
    presentation: { agentPublished: facts.agent.published, routineDrafted: content.routine?.value != null },
    briefId: facts.brief.id,
    briefVersion: facts.brief.version,
    items: itemsOf(content, facts.agent.members, facts.handOff),
  };
  return { state: "ready", payload, content: { ...content, payload } };
};

type SigningPlan =
  | { readonly outcome: "planned"; readonly writes: JobDescriptionWrites; readonly notes: boolean; readonly excluded: ReadonlySet<string> }
  | { readonly outcome: "refused"; readonly reason: JobDescriptionRefusal };

type SlotWrite = JobDescriptionWrites["slotWrites"][number];

/** The slots signing writes: the choices it assumed, settled, and every unticked item marked declined so it can be reopened. */
const slotWritesOf = (content: JobDescriptionContent, excluded: ReadonlySet<string>): SlotWrite[] => {
  const writes: SlotWrite[] = [];
  if (content.name.assumed) writes.push({ key: "name", value: { text: content.name.text }, origin: "assumed", status: "settled" });
  const greetingKept = (content.voice?.value.greetingKept ?? true) && !excluded.has("greeting");
  if (content.voice && (content.voice.assumed || !greetingKept)) {
    writes.push({ key: "voice", value: { ...content.voice.value, greetingKept }, origin: content.voice.origin, status: "settled" });
  }
  const rules = content.neverList?.value?.items ?? [];
  if (content.neverList && rules.some((rule) => excluded.has(ruleKey(rule)))) {
    const items = rules.map((rule) => (excluded.has(ruleKey(rule)) ? { ...rule, kept: false } : rule));
    writes.push({ key: "never_list", value: { items }, origin: "operator_kept", status: items.some((rule) => rule.kept) ? "settled" : "declined" });
  }
  if (content.routine?.value && excluded.has("routine")) {
    writes.push({ key: "routine", value: content.routine.value, origin: content.routine.record.origin, status: "declined" });
  }
  if (content.notes?.value && excluded.has("notes")) {
    writes.push({ key: "notes", value: content.notes.value, origin: content.notes.record.origin, status: "declined" });
  }
  return writes;
};

/** What signing writes once the unticked items are left out; refused for an item it does not hold or that cannot be unticked. */
export const planSigning = (content: JobDescriptionContent, excludedItemKeys: readonly string[]): SigningPlan => {
  const items = new Map(content.payload.items.map((entry) => [entry.itemKey, entry]));
  for (const key of excludedItemKeys) {
    const entry = items.get(key);
    if (!entry) return { outcome: "refused", reason: "unknown_item" };
    if (!entry.excludable) return { outcome: "refused", reason: "item_not_excludable" };
  }
  const excluded = new Set(excludedItemKeys);
  // A rule or routine the agent already has by name stays on the card, marked, and is not created.
  const signs = (itemKey: string): boolean => !excluded.has(itemKey) && items.get(itemKey)?.nameTaken !== true;
  const writes: JobDescriptionWrites = {
    name: content.name.text,
    assistantDefaultLocale: content.language,
    customInstruction: content.instruction,
    greeting: content.greeting && !excluded.has("greeting") ? content.greeting.exactContent : null,
    directives: (content.neverList?.value?.items ?? [])
      .filter((rule) => rule.kept && signs(ruleKey(rule)))
      .map((rule) => ({ itemKey: rule.itemKey, directive: rule.directive })),
    routine: content.routine?.value && signs("routine") ? { itemKey: "routine", draft: content.routine.value.draft } : null,
    setupPurpose: content.purpose,
    slotWrites: slotWritesOf(content, excluded),
  };
  return { outcome: "planned", writes, notes: items.has("notes") && !excluded.has("notes"), excluded };
};

const TOKEN_VERSION = "jd1";
const digest = (...values: unknown[]): string => createHash("sha256").update(JSON.stringify(values)).digest("hex").slice(0, 16);
const sorted = (names: readonly string[]): string[] => [...names].sort();

/**
 * The version token: one digest per member, so a stale apply can name the member that moved. The
 * brief's version moves with every slot or source write; the agent's draft generation and its
 * directive and routine names move with every draft write; `updated_at` and the name move with a live write.
 */
export const jobDescriptionToken = (members: JobDescriptionMembers): string => [
  TOKEN_VERSION,
  digest(members.brief.id, members.brief.version, members.brief.agentLanguage),
  digest(members.agent.draftGeneration, sorted(members.agent.directiveNames), sorted(members.agent.routineNames)),
  digest(members.agent.updatedAt.toISOString(), members.agent.name),
].join(".");

/** Which member moved between the signed token and the current one; null when none did. */
export const jobDescriptionStaleReason = (signed: string, current: string): JobDescriptionStaleReason | null => {
  const [version, brief, draft, agent] = signed.split(".");
  const [, currentBrief, currentDraft, currentAgent] = current.split(".");
  if (version !== TOKEN_VERSION || brief !== currentBrief) return "brief_changed";
  if (draft !== currentDraft) return "agent_draft_changed";
  if (agent !== currentAgent) return "agent_changed";
  return null;
};
