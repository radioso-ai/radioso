import { describe, expect, it, vi } from "vitest";

import type { BriefRecord, OnboardingMessages } from "../../../src/modules/onboarding/contracts/briefs.js";
import { createGoLiveJobHandler } from "../../../src/modules/onboarding/goLiveJob.js";
import { onboardingJobRequests } from "../../../src/modules/onboarding/jobs.js";
import { InMemoryBriefStore } from "../../support/inMemoryOnboarding.js";

const WORKSPACE = "6f1c2a8e-0b7d-4c55-9a3e-1d2f3a4b5c6d";
const AGENT = "0c9b8a7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const OPERATOR = "3a2b1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";
const THREAD = "8e7d6c5b-4a3f-4e2d-9c1b-0a9f8e7d6c5b";
const context = (attempt = 1) => ({ jobId: "job", attempt, signal: new AbortController().signal });

const world = async (patch: Partial<BriefRecord> = {}, published = false) => {
  const briefs = new InMemoryBriefStore();
  const { brief } = await briefs.findOrCreate({ workspaceId: WORKSPACE, agentId: AGENT, operatorUserId: OPERATOR, operatorLanguage: "de" });
  briefs.briefs.set(brief.id, { ...brief, copilotConversationId: THREAD, signedAt: new Date("2026-12-01T10:00:00Z"), ...patch });
  const messages = {
    openThread: vi.fn(),
    post: vi.fn<OnboardingMessages["post"]>(async () => undefined),
    offerJobDescription: vi.fn<OnboardingMessages["offerJobDescription"]>(async () => undefined),
  };
  const observability = { metrics: { incrementCounter: vi.fn(), observeHistogram: vi.fn() }, telemetry: { emit: vi.fn(async () => null) }, logger: { warn: vi.fn() } };
  const live = { read: vi.fn(async () => ({ published, hasPublicDoor: published })) };
  const handler = createGoLiveJobHandler({ ...observability, briefs, live, messages });
  return { briefs, brief, messages, live, run: () => handler.run({ workspaceId: WORKSPACE, briefId: brief.id }, context()) };
};

describe("onboarding.go_live", () => {
  it("posts the go-live card with Ray's line once the job description is signed, keyed by the brief", async () => {
    const w = await world();
    await expect(w.run()).resolves.toBeUndefined();
    expect(w.messages.post).toHaveBeenCalledWith({
      workspaceId: WORKSPACE,
      conversationId: THREAD,
      operatorUserId: OPERATOR,
      language: "de",
      eventId: `onboarding.go_live_ready:${w.brief.id}`,
      event: { kind: "onboarding.go_live_ready", facts: { published: false } },
      card: { cardType: "go_live", cardRef: { briefId: w.brief.id } },
    });
  });

  it("is one job per brief, so a repeated signing request asks once", () => {
    const request = onboardingJobRequests.goLive({ workspaceId: WORKSPACE, briefId: AGENT });
    expect(request).toMatchObject({ kind: "onboarding.go_live", idempotencyKey: AGENT });
  });

  it("posts nothing for a brief that is gone, unsigned, completed, already live, or without a thread", async () => {
    const unsigned = await world({ signedAt: null });
    await expect(unsigned.run()).resolves.toEqual({ skipped: "not_ready" });
    const completed = await world({ setupCompletedAt: new Date() });
    await expect(completed.run()).resolves.toEqual({ skipped: "already_done" });
    const live = await world({}, true);
    await expect(live.run()).resolves.toEqual({ skipped: "already_done" });
    const unthreaded = await world({ copilotConversationId: null });
    await expect(unthreaded.run()).resolves.toEqual({ skipped: "not_ready" });
    const gone = await world();
    gone.briefs.briefs.clear();
    await expect(gone.run()).resolves.toEqual({ skipped: "brief_gone" });
    for (const w of [unsigned, completed, live, unthreaded, gone]) expect(w.messages.post).not.toHaveBeenCalled();
  });

  it("fails the job when the post fails, so the retry posts it", async () => {
    const w = await world();
    w.messages.post.mockRejectedValueOnce(new Error("thread busy"));
    await expect(w.run()).rejects.toThrow("thread busy");
    await expect(w.run()).resolves.toBeUndefined();
  });
});
