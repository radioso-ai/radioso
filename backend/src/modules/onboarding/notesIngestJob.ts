import { backgroundJobHandler, type BackgroundJobHandlerRegistration } from "../../shared/background-jobs/index.js";
import { isUsageLimitExceededError } from "../../shared/domain/usageLimitPolicy.js";
import { slotOf } from "./briefFacts.js";
import type { BriefStore } from "./contracts/briefs.js";
import type { DocumentIntake } from "./contracts/reading.js";
import { notesIngestJob } from "./jobs.js";
import { completed, runOnboardingJob, skipped, type OnboardingJobResult, type OnboardingObservability } from "./observability.js";

interface NotesIngestJobDependencies extends OnboardingObservability {
  readonly briefs: Pick<BriefStore, "find" | "listSlots" | "recordNotesIngestEnded">;
  readonly documents: DocumentIntake;
}

/** The notes document's title; interface copy, in the onboarding languages. */
const NOTES_TITLES: Readonly<Record<string, string>> = { en: "Notes from you", de: "Notizen von dir" };
const notesTitle = (language: string | null): string =>
  NOTES_TITLES[(language ?? "en").split("-")[0]?.toLowerCase() ?? "en"] ?? "Notes from you";

/** One document per brief: signing again stores the notes under the same key. */
const notesDocumentKey = (briefId: string): string => `onboarding-notes:${briefId}`;

const ingestNotes = async (deps: NotesIngestJobDependencies, payload: { workspaceId: string; briefId: string }): Promise<OnboardingJobResult> => {
  const brief = await deps.briefs.find(payload);
  if (!brief) return skipped("brief_gone");
  if (brief.signedAt === null) return skipped("not_ready");
  const notes = slotOf(await deps.briefs.listSlots(brief.id), "notes");
  // Unticked on the job description, the notes stay on the brief and become no document.
  const items = notes?.record.status === "settled" ? notes.value?.items ?? [] : [];
  if (items.length === 0) return skipped("not_ready");
  try {
    await deps.documents.createText({
      workspaceId: brief.workspaceId,
      title: notesTitle(brief.operatorLanguage),
      content: items.map((note) => note.text).join("\n\n"),
      key: notesDocumentKey(brief.id),
    });
  } catch (error) {
    // The plan has no room for another document: retrying cannot help, and the brief says so.
    if (!isUsageLimitExceededError(error)) throw error;
    await deps.briefs.recordNotesIngestEnded({ briefId: brief.id, reason: "limited_by_plan" });
    return skipped("limited_by_plan");
  }
  return completed;
};

/** `onboarding.notes_ingest`: the signed brief's notes become the "Notes from you" document, read like any other. */
export const createNotesIngestJobHandler = (deps: NotesIngestJobDependencies): BackgroundJobHandlerRegistration =>
  backgroundJobHandler(
    notesIngestJob,
    (payload, context) => runOnboardingJob(deps, { kind: notesIngestJob.kind, ...payload }, context, () => ingestNotes(deps, payload)),
    {
      // Notes that never became a document say so on the brief, committed with the park.
      onDeadLetter: async (payload, context) => {
        if (!payload || !(await deps.briefs.find(payload))) return;
        await deps.briefs.recordNotesIngestEnded({ briefId: payload.briefId, reason: "failed" }, context.transaction);
      },
    },
  );
