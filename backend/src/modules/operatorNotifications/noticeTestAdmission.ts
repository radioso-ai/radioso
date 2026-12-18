/** How many test notices a workspace may send in one UTC day. A test never spends the plan's notice allowance. */
const TEST_NOTICES_PER_DAY = 3;

/** Serializes a workspace's tests: the lock is held across admission, sending and recording, and is not waited for. */
export interface TestNoticeLock {
  withLock<T>(workspaceId: string, run: () => Promise<T>): Promise<{ acquired: true; value: T } | { acquired: false }>;
}

/** Counts a workspace's test notices from the delivery log, so the cap needs no column of its own. */
export interface TestNoticeCounter {
  countSince(input: { workspaceId: string; since: Date }): Promise<number>;
}

type TestNoticeAdmissionResult = { allowed: true } | { allowed: false; resetsAt: Date };

const startOfUtcDay = (date: Date): Date => new Date(`${date.toISOString().slice(0, 10)}T00:00:00.000Z`);

/**
 * Admits a test notice while the workspace has sent fewer than {@link TEST_NOTICES_PER_DAY} since
 * UTC midnight. A test has no conversation, so it skips the per-conversation cap, and the plan's
 * daily email allowance is not consulted at all.
 */
export class TestNoticeAdmission {
  constructor(
    private readonly counter: TestNoticeCounter,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async admit(input: { workspaceId: string }): Promise<TestNoticeAdmissionResult> {
    const since = startOfUtcDay(this.now());
    const sent = await this.counter.countSince({ workspaceId: input.workspaceId, since });
    if (sent < TEST_NOTICES_PER_DAY) return { allowed: true };
    return { allowed: false, resetsAt: new Date(since.getTime() + 24 * 60 * 60 * 1000) };
  }
}
