import { notFound } from "../../shared/domain/errors.js";
import type { TelemetryService } from "../../shared/observability/telemetry/telemetryService.js";
import type { BriefRecord, BriefStore } from "./contracts/briefs.js";
import type {
  JobDescriptionAgentFacts,
  JobDescriptionApplyResult,
  JobDescriptionDraft,
  JobDescriptionHandOffReader,
  JobDescriptionMembers,
  JobDescriptionUnitOfWork,
  OnboardingBundle,
} from "./contracts/jobDescription.js";
import { jobDescriptionStaleReason, jobDescriptionToken, planSigning, readJobDescription, type JobDescriptionReading } from "./domain/jobDescription.js";
import { onboardingJobRequests } from "./jobs.js";

interface JobDescriptionServiceDependencies {
  readonly briefs: Pick<BriefStore, "find" | "listSlots">;
  readonly agents: JobDescriptionAgentFacts;
  /** Where notices go and whether that is tested, shown on the hand-off item of a draft. */
  readonly handOff?: JobDescriptionHandOffReader;
  readonly unitOfWork: JobDescriptionUnitOfWork;
  readonly telemetry?: Pick<TelemetryService, "emit"> | null;
}

interface Read {
  readonly brief: BriefRecord;
  readonly members: JobDescriptionMembers;
  readonly reading: JobDescriptionReading;
}

/**
 * The job description Ray proposes and the operator signs: drafted from the brief, versioned by the
 * brief and the agent together, and signed in one transaction with the unticked items left out.
 */
export class JobDescriptionService implements OnboardingBundle {
  constructor(private readonly deps: JobDescriptionServiceDependencies) {}

  async draft(input: { workspaceId: string; briefId: string }): Promise<JobDescriptionDraft> {
    const read = await this.require(input, { forDisplay: true });
    if (read.reading.state !== "ready") return read.reading;
    return { state: "ready", payload: read.reading.payload, versionToken: jobDescriptionToken(read.members) };
  }

  async versionToken(input: { workspaceId: string; briefId: string }): Promise<string> {
    return jobDescriptionToken((await this.require(input)).members);
  }

  async apply(input: Parameters<OnboardingBundle["apply"]>[0]): Promise<JobDescriptionApplyResult> {
    // The brief cascades with its agent, so a brief that is gone means the agent is.
    const read = await this.read(input);
    if (!read) return { outcome: "refused", reason: "agent_gone" };
    // An apply that signed and stopped before Ray recorded it is retried; its signing stands.
    if (read.brief.signedAt !== null && read.brief.signedProposalId === input.proposalId) {
      return { outcome: "applied", appliedRef: { briefId: read.brief.id, agentId: read.brief.agentId, alreadySigned: true } };
    }
    const stale = jobDescriptionStaleReason(input.versionToken, jobDescriptionToken(read.members));
    if (stale) return { outcome: "stale", reason: stale };
    // The token holds the brief's version, so a brief signed or emptied since moved it.
    if (read.reading.state !== "ready") return { outcome: "stale", reason: "brief_changed" };

    const plan = planSigning(read.reading.content, input.excludedItemKeys);
    if (plan.outcome === "refused") return plan;
    const { brief } = read;
    const signed = await this.deps.unitOfWork.sign({
      workspaceId: brief.workspaceId,
      agentId: brief.agentId,
      briefId: brief.id,
      expectedBriefVersion: brief.version,
      proposalId: input.proposalId,
      signedByUserId: input.operatorUserId,
      accountId: input.accountId,
      writes: plan.writes,
      goLiveJob: onboardingJobRequests.goLive({ workspaceId: brief.workspaceId, briefId: brief.id }),
      notesJob: plan.notes ? onboardingJobRequests.notesIngest({ workspaceId: brief.workspaceId, briefId: brief.id }) : null,
      staleReason: (members) => jobDescriptionStaleReason(input.versionToken, jobDescriptionToken(members)),
    });
    if (signed.outcome !== "signed") return signed;

    const { payload, content } = read.reading;
    void this.deps.telemetry?.emit({
      eventType: "onboarding.bundle_applied",
      correlation: { workspaceId: brief.workspaceId },
      metadata: {
        briefId: brief.id,
        agentId: brief.agentId,
        itemsApplied: payload.items.filter((entry) => entry.lifecycle !== "fixed" && !plan.excluded.has(entry.itemKey) && !entry.nameTaken).length,
        itemsExcluded: plan.excluded.size,
        itemsNameTaken: payload.items.filter((entry) => entry.nameTaken).length,
        followUp: signed.followUp ?? null,
        routineOrigin: plan.writes.routine ? content.routine?.value?.origin ?? null : null,
      },
    }).catch(() => undefined);
    return {
      outcome: "applied",
      appliedRef: {
        briefId: brief.id,
        agentId: brief.agentId,
        directiveIds: signed.directiveIds,
        routineId: signed.routineId,
        excludedItemKeys: [...plan.excluded],
        notesQueued: plan.notes,
      },
      ...(signed.followUp ? { followUp: signed.followUp } : {}),
    };
  }

  private async require(input: { workspaceId: string; briefId: string }, options: { forDisplay?: boolean } = {}): Promise<Read> {
    const read = await this.read(input, options);
    if (!read) throw notFound("Onboarding brief not found");
    return read;
  }

  private async read(input: { workspaceId: string; briefId: string }, options: { forDisplay?: boolean } = {}): Promise<Read | null> {
    const brief = await this.deps.briefs.find(input);
    if (!brief) return null;
    const [slots, agent] = await Promise.all([
      this.deps.briefs.listSlots(brief.id),
      this.deps.agents.read({ workspaceId: brief.workspaceId, agentId: brief.agentId }),
    ]);
    if (!agent) return null;
    const handOff = options.forDisplay && this.deps.handOff ? await this.deps.handOff.read({ workspaceId: brief.workspaceId, agentId: brief.agentId }) : undefined;
    return {
      brief,
      members: { brief: { id: brief.id, version: brief.version, agentLanguage: brief.agentLanguage }, agent: agent.members },
      reading: readJobDescription({ brief, slots, agent, ...(handOff ? { handOff } : {}) }),
    };
  }
}
