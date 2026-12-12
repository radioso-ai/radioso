import type { RoutineDefinition } from "@radioso/routine-definition";
import { routineStepTitle } from "@radioso/routine-document";

import type {
  AudiencePulseRoutineCatalog,
  AudiencePulseRoutineDescription,
} from "../contracts/routines.js";

/** What naming a routine's steps reads of a routine version. */
export type DescribedRoutine = Pick<RoutineDefinition, "id" | "name" | "steps" | "terminals">;

/** The agent's releases as they froze the named routines, and which release is published now. */
export interface RoutineReleaseReader {
  readRoutineReleases(input: {
    workspaceId: string;
    agentId: string;
    revisionIds: readonly string[];
    routineIds: readonly string[];
  }): Promise<{ currentRevisionId: string | null; routinesByRevision: ReadonlyMap<string, readonly DescribedRoutine[]> }>;
}

/** The routine as its author last saved it, for runs pinned to no release. */
export interface LiveRoutineReader {
  findById(agentId: string, id: string): Promise<DescribedRoutine | null>;
}

type CatalogRequest = Parameters<AudiencePulseRoutineCatalog["describe"]>[0]["routines"][number];

const stepLabel = (step: { stableStepId: string; metadata?: Record<string, unknown> | null }): string =>
  routineStepTitle(step) ?? step.stableStepId;

/**
 * One routine named from its versions. The version its steps come from is the published one, else
 * the latest release its runs used, else the live routine. A walked id that version lacks is a
 * former step, named from the first version that has it, unless some version ends on it.
 */
const describeRoutine = (input: {
  routineId: string;
  current: DescribedRoutine | null;
  released: readonly DescribedRoutine[];
  live: DescribedRoutine | null;
  stepIds: readonly string[];
}): AudiencePulseRoutineDescription => {
  const versions = [input.current, ...input.released, input.live].filter((version): version is DescribedRoutine => version !== null);
  const reference = versions[0] ?? null;
  const steps = [...(reference?.steps ?? [])]
    .sort((left, right) => left.ordinal - right.ordinal)
    .map((step) => ({ stepId: step.stableStepId, label: stepLabel(step) }));
  const listed = new Set(steps.map((step) => step.stepId));
  const endings = new Set(versions.flatMap((version) => version.terminals.map((terminal) => terminal.stableStepId)));
  const formerSteps = input.stepIds
    .filter((stepId) => !listed.has(stepId) && !endings.has(stepId))
    .map((stepId) => {
      const step = versions.flatMap((version) => version.steps).find((candidate) => candidate.stableStepId === stepId);
      return { stepId, label: stepLabel(step ?? { stableStepId: stepId }) };
    });
  return {
    name: reference?.name ?? input.routineId,
    inCurrentVersion: input.current !== null,
    steps,
    formerSteps,
  };
};

/**
 * Names the routines Audience Pulse reports from the releases their runs were pinned to (#2032).
 * It reads routine versions through the shared routine-definition contract, not the routines
 * module, which sits below Pulse.
 * Reads each agent's releases once, only the named routines of them, and the live routine only
 * when a run was pinned to none or no release holds the routine.
 */
export const createAudiencePulseRoutineCatalog = (deps: {
  releases: RoutineReleaseReader;
  liveRoutines: LiveRoutineReader;
}): AudiencePulseRoutineCatalog => ({
  async describe({ workspaceId, routines }) {
    const byAgent = new Map<string, CatalogRequest[]>();
    const described = new Map<string, AudiencePulseRoutineDescription>();
    for (const request of routines) {
      if (request.agentId === null) {
        described.set(request.routineId, describeRoutine({ ...request, current: null, released: [], live: null }));
        continue;
      }
      byAgent.set(request.agentId, [...(byAgent.get(request.agentId) ?? []), request]);
    }
    for (const [agentId, requests] of byAgent) {
      const { currentRevisionId, routinesByRevision } = await deps.releases.readRoutineReleases({
        workspaceId,
        agentId,
        revisionIds: [...new Set(requests.flatMap((request) => request.revisionIds))],
        routineIds: requests.map((request) => request.routineId),
      });
      const inRelease = (revisionId: string | null, routineId: string): DescribedRoutine | null =>
        (revisionId ? routinesByRevision.get(revisionId) : undefined)?.find((routine) => routine.id === routineId) ?? null;
      for (const request of requests) {
        const current = inRelease(currentRevisionId, request.routineId);
        const released = request.revisionIds.flatMap((revisionId) => inRelease(revisionId, request.routineId) ?? []);
        const needsLive = request.ranWithoutRevision || (current === null && released.length === 0);
        const live = needsLive ? await deps.liveRoutines.findById(agentId, request.routineId) : null;
        described.set(request.routineId, describeRoutine({ ...request, current, released, live }));
      }
    }
    return described;
  },
});
