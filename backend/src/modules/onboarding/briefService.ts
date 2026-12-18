import { createHash } from "node:crypto";

import type { BackgroundJobQueue } from "../../shared/background-jobs/index.js";
import { AppError, badRequest, conflict, notFound, tooManyRequests } from "../../shared/domain/errors.js";
import type { TelemetryService } from "../../shared/observability/telemetry/telemetryService.js";
import { traceOperation } from "../../shared/observability/tracing/operations.js";
import { readBriefFacts, slotOf, type BriefFacts } from "./briefFacts.js";
import type { BriefObserved, BriefRecord, BriefSourceRecord, BriefStore, OnboardingMessages } from "./contracts/briefs.js";
import type { FirstConversationSource } from "./contracts/firstConversation.js";
import type { DocumentIntake, SourceProgress, WebsiteSources } from "./contracts/reading.js";
import type { SetupOutcome, SetupOutcomesReader } from "./contracts/setupOutcomes.js";
import { answerTextMaxLength, NOTES_MAX_ITEMS, slotSkipReasonOf, slotValueSchemas, type AnswerableSlotKey } from "./contracts/slots.js";
import { isSourceInFlight } from "./domain/firstAnswerGate.js";
import { CRAWL_WAITS_FOR_QUESTION_MS, onboardingJobRequests, procedureDigest, questionDigest, UPLOAD_RESERVE } from "./jobs.js";
import { markJobDescriptionAwaited, requestJobDescriptionOffer } from "./jobDescriptionOffer.js";
import { presentBrief, type OnboardingBriefView } from "./briefView.js";
import { announceFirstConversation, postFirstAnswerReady, postThreadOpened } from "./threadPosts.js";

/** Typed, so a caller can tell "this deployment reads no sites" from a bad address. */
const WEBSITE_CRAWLING_DISABLED_CODE = "website_crawling_disabled";

/** The site read fetches up to ten pages, and no HTTP limit covers a service call, so a brief reads at most this many sites an hour. */
const WEBSITE_SOURCES_PER_HOUR = 3;

export type AddSourceInput =
  | { readonly kind: "website"; readonly url: string }
  | { readonly kind: "file"; readonly documentIds: readonly string[] }
  | { readonly kind: "text"; readonly text: string; readonly title?: string }
  | { readonly kind: "tell_myself" };

export type BriefAnswerInput =
  | { readonly slot: AnswerableSlotKey; readonly text: string }
  | { readonly slot: AnswerableSlotKey; readonly skip: true };

/** The document title pasted text gets when the operator names none; interface copy, in the onboarding languages. */
const PASTED_TEXT_TITLES: Readonly<Record<string, string>> = { en: "Pasted text", de: "Eingefügter Text" };
const pastedTextTitle = (language: string | null): string =>
  PASTED_TEXT_TITLES[(language ?? "en").split("-")[0]?.toLowerCase() ?? "en"] ?? "Pasted text";

/**
 * Pasted text is stored under a key of the brief and its words, so the same words given again find
 * the document they already became. Spacing and line breaks are not words, so they leave the key as it is.
 */
const pastedTextKey = (briefId: string, text: string): string => {
  const words = text.normalize("NFC").replace(/\s+/gu, " ").trim();
  return `onboarding-text:${briefId}:${createHash("sha256").update(words).digest("hex").slice(0, 32)}`;
};

export interface OnboardingServiceDependencies {
  readonly briefs: BriefStore;
  readonly progress: SourceProgress;
  readonly websites: Pick<WebsiteSources, "register" | "crawlingEnabled">;
  readonly documents: DocumentIntake;
  readonly jobs: Pick<BackgroundJobQueue, "enqueue">;
  readonly outcomes: SetupOutcomesReader;
  readonly telemetry?: Pick<TelemetryService, "emit"> | null;
  /** The brief's Ray thread. Without it a brief is worked through the routes alone. */
  readonly messages?: OnboardingMessages | null;
  /** Finds the first visitor conversation; without it a brief never announces one. */
  readonly conversations?: Pick<FirstConversationSource, "findFirst" | "facts"> | null;
  readonly now?: () => Date;
}

/**
 * The brief an operator fills with Ray: start it, give it material, answer its questions, and sync
 * it with what the workers have read since. The onboarding routes call this; the reading
 * itself runs in the onboarding jobs.
 */
export class OnboardingService {
  constructor(private readonly deps: OnboardingServiceDependencies) {}

  async startBrief(input: { workspaceId: string; operatorUserId: string; agentId: string | null; operatorLanguage: string | null }): Promise<{ created: boolean; brief: OnboardingBriefView }> {
    const agentId = await this.deps.briefs.resolveAgentId({ workspaceId: input.workspaceId, agentId: input.agentId });
    if (agentId === null) throw notFound(input.agentId ? "Agent not found" : "The workspace has no default agent to set up");
    const { brief, created } = await this.deps.briefs.findOrCreate({ workspaceId: input.workspaceId, agentId, operatorUserId: input.operatorUserId, operatorLanguage: input.operatorLanguage });
    if (created) this.emit("onboarding.brief_started", brief, {});
    const bound = brief.operatorUserId === input.operatorUserId ? await this.openThread(brief) : brief;
    return { created, brief: await this.view(bound) };
  }

  async getBrief(input: { workspaceId: string; briefId: string }): Promise<OnboardingBriefView> {
    return this.view(await this.requireBrief(input));
  }

  async addSource(input: { workspaceId: string; briefId: string; source: AddSourceInput }): Promise<{ sourceIds: string[]; brief: OnboardingBriefView }> {
    const brief = await this.requireBrief(input);
    const existing = await this.deps.briefs.listSources(brief.id);
    const slots = await this.deps.briefs.listSlots(brief.id);
    const question = slotOf(slots, "first_question")?.record ?? null;
    const beforeFirstQuestion = question === null || question.status === "pending" || question.status === "proposed";
    const sourceIds = await this.addSourceRows(brief, existing, input.source, beforeFirstQuestion, question?.status ?? null);
    return { sourceIds, brief: await this.view(await this.requireBrief(input)) };
  }

  async recordAnswer(input: { workspaceId: string; briefId: string; answer: BriefAnswerInput }): Promise<OnboardingBriefView> {
    const brief = await this.requireBrief(input);
    if (brief.signedAt !== null) throw conflict("The job description is signed, so its answers no longer change here");
    const { answer } = input;
    const skip = "skip" in answer;
    if (answer.slot === "notes") {
      if (skip) {
        await this.deps.briefs.writeSlot({ briefId: brief.id, key: "notes", value: { items: [] }, origin: "operator", status: "skipped", sourceRef: null, replaceOnlyOrigins: [] });
      } else {
        const notes = slotOf(await this.deps.briefs.listSlots(brief.id), "notes");
        if (notes && notes.value === null) throw conflict("The brief's notes cannot be read, so no note is added to them");
        const value = { items: [...(notes?.value?.items ?? []), { text: answer.text, origin: "operator" as const }] };
        if (!slotValueSchemas.notes.safeParse(value).success) {
          throw badRequest(`A brief keeps up to ${NOTES_MAX_ITEMS} notes of up to ${answerTextMaxLength("notes")} characters each.`);
        }
        await this.deps.briefs.writeSlot({ briefId: brief.id, key: "notes", value, origin: "operator", status: "settled", sourceRef: null });
      }
    } else if (skip) {
      await this.deps.briefs.writeSlot({ briefId: brief.id, key: answer.slot, value: {}, origin: "operator", status: "skipped", sourceRef: null });
    } else {
      const value = answer.slot === "first_question" ? { text: answer.text, language: null } : { text: answer.text };
      if (!slotValueSchemas[answer.slot].safeParse(value).success) {
        throw badRequest(`An answer to ${answer.slot} takes 1 to ${answerTextMaxLength(answer.slot)} characters.`);
      }
      await this.deps.briefs.writeSlot({ briefId: brief.id, key: answer.slot, value, origin: "operator", status: "settled", sourceRef: null });
    }
    if (answer.slot === "first_question") await this.afterFirstQuestion(brief, skip);
    if (answer.slot === "procedure" && "text" in answer) {
      // The procedure is the interview's last question, so nobody asks for the job description its
      // assembly makes ready: the assembly that finishes offers it in the thread.
      await markJobDescriptionAwaited(this.deps.briefs, await this.requireBrief(input), true);
      await this.deps.jobs.enqueue(onboardingJobRequests.assemble({ workspaceId: brief.workspaceId, briefId: brief.id, procedureDigest: procedureDigest(answer.text) }));
    }
    this.emit("onboarding.answer_recorded", brief, { slot: answer.slot, answerKind: skip ? "skip" : "typed" });
    await this.askForJobDescriptionOffer(input);
    return this.view(await this.requireBrief(input));
  }

  /**
   * After an answer, asks the late offer to look again while the brief awaits its job description,
   * in a deployment that posts into the brief's thread: the answer may be the last thing it waited for.
   */
  async askForJobDescriptionOffer(ref: { workspaceId: string; briefId: string }): Promise<void> {
    if (this.deps.messages) await requestJobDescriptionOffer(this.deps, ref);
  }

  /**
   * Reconciles the brief with what the workers did since the last look: asks for the first answer
   * once its gate opens, asks the first read to read a document that just became ready, and
   * reports each setup outcome that moved. Every request is idempotent, so a sync repeated by the
   * polling view enqueues nothing twice.
   */
  async sync(input: { workspaceId: string; briefId: string }): Promise<OnboardingBriefView> {
    const brief = await this.requireBrief(input);
    return traceOperation({
      name: "onboarding.reconcile",
      attributes: { "radioso.workspace_id": brief.workspaceId, "radioso.onboarding.brief_id": brief.id },
      run: async () => {
        const facts = await readBriefFacts(this.deps, brief);
        const outcomes = await this.ownOutcomes(brief);
        const transitions = await this.reconcile(facts, outcomes);
        return { view: presentBrief(facts, outcomes ?? []), transitions };
      },
      resultAttributes: ({ transitions }) => ({ "radioso.onboarding.transitions": transitions.join(",") }),
    }).then(({ view }) => view);
  }

  private async reconcile(facts: BriefFacts, outcomes: readonly SetupOutcome[] | null): Promise<string[]> {
    const { brief } = facts;
    const transitions: string[] = [];
    if (facts.gate.state === "open" && facts.question.kind === "recorded") {
      const receipt = await this.deps.jobs.enqueue(onboardingJobRequests.firstAnswer({ workspaceId: brief.workspaceId, briefId: brief.id, questionDigest: questionDigest(facts.question.text) }));
      if (receipt.inserted) transitions.push("first_answer");
    }

    if (await this.askForIdentityOptions(facts)) transitions.push("identity_options");
    if (await this.announceFirstConversation(brief)) transitions.push("first_conversation");

    const seen = new Set(brief.observed.firstReadDocumentIds ?? []);
    const freshlyReady = facts.sources.flatMap((source) => source.document?.status === "ready" && !seen.has(source.document.documentId) ? [source.document.documentId] : []);
    if (freshlyReady.length > 0) {
      await this.deps.jobs.enqueue(onboardingJobRequests.firstRead({ workspaceId: brief.workspaceId, briefId: brief.id }));
      transitions.push("first_read");
    }

    const moved = (outcomes ?? []).filter((outcome) => {
      const before = brief.observed.outcomes?.[outcome.id];
      return before === undefined ? outcome.state !== "todo" : before !== outcome.state;
    });
    const observedOutcomes = outcomes === null ? brief.observed.outcomes : Object.fromEntries(outcomes.map((outcome) => [outcome.id, outcome.state]));
    const unseenOutcome = outcomes !== null && outcomes.some((outcome) => brief.observed.outcomes?.[outcome.id] === undefined);
    if (moved.length === 0 && freshlyReady.length === 0 && !unseenOutcome) return transitions;
    const next: BriefObserved = {
      ...brief.observed,
      ...(observedOutcomes ? { outcomes: observedOutcomes } : {}),
      ...(freshlyReady.length > 0 ? { firstReadDocumentIds: [...seen, ...freshlyReady] } : {}),
    };
    // Another sync that moved the snapshot first already reported these transitions.
    if (!(await this.deps.briefs.replaceObserved({ briefId: brief.id, expected: brief.observed, next }))) return transitions;
    for (const outcome of moved) {
      this.emit("onboarding.outcome_changed", brief, { outcomeId: outcome.id, from: brief.observed.outcomes?.[outcome.id] ?? null, to: outcome.state });
      transitions.push(`outcome:${outcome.id}`);
    }
    return transitions;
  }

  /**
   * The first visitor conversation since the brief began (spec 3.3): stored on the brief on the
   * first match, which is when its announcement is asked for. The ask repeats on each sync until
   * the operator answers, as the job is keyed by the conversation and a repeat adds nothing, so a
   * sync that stored the conversation and stopped is finished by the next.
   */
  private async announceFirstConversation(brief: BriefRecord): Promise<boolean> {
    const { conversations } = this.deps;
    // Setup completes with the answer, so an unsigned brief finds nothing: the next sync after signing picks up what happened since the brief began.
    if (!conversations || brief.signedAt === null || brief.firstConversationBy !== null) return false;
    let conversationId = brief.firstConversationId;
    if (conversationId === null) {
      const found = await conversations.findFirst({ workspaceId: brief.workspaceId, agentId: brief.agentId, since: brief.createdAt });
      if (!found) return false;
      // Another sync may have stored one first; the brief keeps that one.
      conversationId = await this.deps.briefs.recordFirstConversation({ briefId: brief.id, conversationId: found.conversationId })
        ? found.conversationId
        : (await this.deps.briefs.find({ workspaceId: brief.workspaceId, briefId: brief.id }))?.firstConversationId ?? null;
      if (conversationId === null) return false;
    }
    const receipt = await this.deps.jobs.enqueue(onboardingJobRequests.firstConversation({ workspaceId: brief.workspaceId, briefId: brief.id, conversationId }));
    return receipt.inserted;
  }

  /**
   * The voices and names, while the brief has none: for the first answer once it is stored, or
   * once no answer will come. The first answer's job asks too; this covers a job that stored its
   * answer and stopped before asking. Options skipped for want of material are asked for again
   * once there is something to suggest from.
   */
  private async askForIdentityOptions(facts: BriefFacts): Promise<boolean> {
    const { brief } = facts;
    if (brief.signedAt !== null) return false;
    const firstReadLanded = slotOf(facts.slots, "voice_samples") !== null || slotOf(facts.slots, "business_name") !== null;
    const answered = facts.firstAnswer !== null && facts.question.kind === "recorded" ? facts.question.text : null;
    const options = slotOf(facts.slots, "voice_options");
    if (options !== null) {
      const skippedForWantOfMaterial = options.record.status === "skipped" && slotSkipReasonOf(options.record.value) === "nothing_to_suggest_from";
      if (!skippedForWantOfMaterial || (answered === null && !firstReadLanded)) return false;
    }
    // Without an answer, the options wait for the first read while any source is still being read.
    const readingDone = facts.sources.every((source) => !isSourceInFlight(source.state));
    if (answered === null && !(facts.gate.state === "closed" && (firstReadLanded || readingDone))) return false;
    const receipt = await this.deps.jobs.enqueue(onboardingJobRequests.identityOptions({
      workspaceId: brief.workspaceId,
      briefId: brief.id,
      questionDigest: answered === null ? null : questionDigest(answered),
    }));
    return receipt.inserted;
  }

  private async addSourceRows(
    brief: BriefRecord,
    existing: readonly BriefSourceRecord[],
    source: AddSourceInput,
    beforeFirstQuestion: boolean,
    questionStatus: string | null,
  ): Promise<string[]> {
    const add = async (row: Omit<Parameters<BriefStore["addSource"]>[0], "briefId" | "beforeFirstQuestion">) => {
      const added = await this.deps.briefs.addSource({ ...row, briefId: brief.id, beforeFirstQuestion });
      this.emit("onboarding.source_added", brief, { sourceKind: row.kind, beforeFirstQuestion });
      return added;
    };
    const payload = { workspaceId: brief.workspaceId, briefId: brief.id };

    switch (source.kind) {
      case "website": {
        if (!this.deps.websites.crawlingEnabled) throw new AppError(409, WEBSITE_CRAWLING_DISABLED_CODE, "Website crawling is turned off here, so a site cannot be read. Upload files or paste text instead.");
        const since = new Date(this.now().getTime() - 60 * 60_000);
        if (await this.deps.briefs.countWebsiteSourcesSince({ briefId: brief.id, since }) >= WEBSITE_SOURCES_PER_HOUR) {
          throw tooManyRequests(`A brief reads at most ${WEBSITE_SOURCES_PER_HOUR} sites an hour. Try again later, or upload files or paste text meanwhile.`);
        }
        const site = await this.deps.websites.register({ workspaceId: brief.workspaceId, url: source.url, reserveDocuments: UPLOAD_RESERVE });
        const known = existing.find((row) => row.kind === "website" && row.documentSourceId === site.documentSourceId);
        if (known) {
          // Giving a site again is how the operator restarts a crawl start that gave up.
          if (known.crawlJobId === null && (brief.observed.crawlStartFailedSourceIds ?? []).includes(known.id)) {
            await this.deps.briefs.clearCrawlStartFailed({ briefId: brief.id, sourceId: known.id });
            await this.deps.jobs.enqueue(onboardingJobRequests.startCrawl({ ...payload, sourceId: known.id, trigger: "operator" }));
          }
          return [known.id];
        }
        const added = await add({ kind: "website", documentSourceId: site.documentSourceId });
        const sourcePayload = { ...payload, sourceId: added.id };
        await this.deps.jobs.enqueue(onboardingJobRequests.firstRead(payload));
        await this.deps.jobs.enqueue(onboardingJobRequests.startCrawl({ ...sourcePayload, trigger: "timer" }, new Date(this.now().getTime() + CRAWL_WAITS_FOR_QUESTION_MS)));
        if (questionStatus === "settled") await this.deps.jobs.enqueue(onboardingJobRequests.rankPages(sourcePayload));
        if (questionStatus === "skipped") await this.deps.jobs.enqueue(onboardingJobRequests.startCrawl({ ...sourcePayload, trigger: "answer" }));
        return [added.id];
      }
      case "file": {
        const documentIds = [...new Set(source.documentIds)];
        const documents = await this.deps.progress.documents({ workspaceId: brief.workspaceId, documentIds });
        if (documents.length !== documentIds.length) throw notFound("Document not found");
        const ids: string[] = [];
        for (const documentId of documentIds) {
          const known = existing.find((row) => row.documentId === documentId);
          ids.push(known ? known.id : (await add({ kind: "file", documentId })).id);
        }
        // A file is read only once it is ready as a whole; reconcile asks the first read then.
        if (documents.some((document) => document.status === "ready")) await this.deps.jobs.enqueue(onboardingJobRequests.firstRead(payload));
        return ids;
      }
      case "text": {
        const key = pastedTextKey(brief.id, source.text);
        // Words the brief already holds keep their source and document as they are, title included.
        const known = await this.textSourceUnder(brief.workspaceId, existing, key);
        if (known) return [known.id];
        const { documentId } = await this.deps.documents.createText({
          workspaceId: brief.workspaceId,
          title: source.title?.trim() || pastedTextTitle(brief.operatorLanguage),
          content: source.text,
          key,
        });
        return [(await add({ kind: "text", documentId })).id];
      }
      case "tell_myself": {
        const known = existing.find((row) => row.kind === "tell_myself");
        return [known ? known.id : (await add({ kind: "tell_myself" })).id];
      }
    }
  }

  /** The brief's text source whose document is stored under `key`: the same words, given before. */
  private async textSourceUnder(workspaceId: string, existing: readonly BriefSourceRecord[], key: string): Promise<BriefSourceRecord | null> {
    const texts = existing.flatMap((row) => (row.kind === "text" && row.documentId !== null ? [{ row, documentId: row.documentId }] : []));
    if (texts.length === 0) return null;
    const keys = await this.deps.progress.documentKeys({ workspaceId, documentIds: texts.map((text) => text.documentId) });
    return texts.find((text) => keys.get(text.documentId) === key)?.row ?? null;
  }

  /**
   * The brief's thread: a brief without one gets one bound to its operator (a new brief, or one
   * whose thread was deleted); a thread another start bound first is kept. Every start posts the
   * thread's sources card and, once the brief holds it, the first answer. Each post is keyed by its
   * thread, so a post already there adds nothing, and one a stop or a missing thread lost arrives.
   */
  private async openThread(brief: BriefRecord): Promise<BriefRecord> {
    const { messages } = this.deps;
    if (!messages) return brief;
    let bound = brief;
    if (brief.copilotConversationId === null) {
      const { conversationId } = await messages.openThread({ workspaceId: brief.workspaceId, operatorUserId: brief.operatorUserId });
      await this.deps.briefs.bindConversation({ briefId: brief.id, conversationId });
      bound = await this.requireBrief({ workspaceId: brief.workspaceId, briefId: brief.id });
    }
    const { copilotConversationId } = bound;
    if (copilotConversationId === null) return bound;
    const thread = { ...bound, copilotConversationId };
    const facts = await readBriefFacts(this.deps, bound);
    await postThreadOpened(messages, thread, facts.sources.length);
    if (facts.firstAnswer) await postFirstAnswerReady(messages, thread, facts.firstAnswer);
    if (this.deps.conversations && bound.firstConversationId !== null && bound.firstConversationBy === null) {
      await announceFirstConversation({ conversations: this.deps.conversations, messages }, bound, bound.firstConversationId);
    }
    return bound;
  }

  /** The question decides each site's crawl: ranked pages first when it was answered, unseeded at once when skipped. */
  private async afterFirstQuestion(brief: BriefRecord, skipped: boolean): Promise<void> {
    // A question recorded again, the same words included, asks for its answer again.
    if (!skipped) await this.deps.briefs.clearFirstAnswerEnded({ briefId: brief.id });
    const websites = (await this.deps.briefs.listSources(brief.id)).filter((source) => source.kind === "website");
    for (const source of websites) {
      const payload = { workspaceId: brief.workspaceId, briefId: brief.id, sourceId: source.id };
      if (!skipped) {
        await this.deps.jobs.enqueue(onboardingJobRequests.rankPages(payload));
      } else if (source.crawlJobId === null) {
        await this.deps.jobs.enqueue(onboardingJobRequests.startCrawl({ ...payload, trigger: "answer" }));
      }
    }
  }

  private async view(brief: BriefRecord): Promise<OnboardingBriefView> {
    const [facts, outcomes] = await Promise.all([readBriefFacts(this.deps, brief), this.ownOutcomes(brief)]);
    return presentBrief(facts, outcomes ?? []);
  }

  /** The setup outcomes, while they are this brief's; null when the workspace's setup reads another agent's brief. */
  private async ownOutcomes(brief: BriefRecord): Promise<readonly SetupOutcome[] | null> {
    const snapshot = await this.deps.outcomes.read({ workspaceId: brief.workspaceId, dismissed: false });
    return snapshot.briefId === brief.id ? snapshot.outcomes : null;
  }

  private async requireBrief(input: { workspaceId: string; briefId: string }): Promise<BriefRecord> {
    const brief = await this.deps.briefs.find(input);
    if (!brief) throw notFound("Onboarding brief not found");
    return brief;
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  private emit(eventType: string, brief: BriefRecord, metadata: Record<string, unknown>): void {
    void this.deps.telemetry?.emit({
      eventType,
      correlation: { workspaceId: brief.workspaceId },
      metadata: { briefId: brief.id, agentId: brief.agentId, ...metadata },
    }).catch(() => undefined);
  }
}

