import { describe, expect, it, vi } from "vitest";
import type { ConversationRoutineStore, Routine, RoutineState } from "@radioso/conversation-contract";

import { DeferredRoutineStore } from "../../src/modules/chat/services/routines/deferredRoutineStore.js";

const state = (overrides: Partial<RoutineState> = {}): RoutineState => ({
  sessionId: "conv_1",
  routineId: "contact.request",
  path: ["ask_email"],
  variables: {},
  status: "active",
  ...overrides,
});

const innerStore = (): ConversationRoutineStore & {
  loadActive: ReturnType<typeof vi.fn>;
  save: ReturnType<typeof vi.fn>;
  clear: ReturnType<typeof vi.fn>;
} => ({
  loadActive: vi.fn(async () => null),
  save: vi.fn(async () => {}),
  clear: vi.fn(async () => {}),
});

describe("DeferredRoutineStore", () => {
  it("records the state the turn started on beside the transition it captures (#1543)", async () => {
    const inner = innerStore();
    const started = state({ path: ["ask_injury"] });
    inner.loadActive.mockResolvedValue(started);
    const store = new DeferredRoutineStore(inner);

    await store.loadActive({ sessionId: "conv_1" });
    // A later read in the same turn is not where it started.
    inner.loadActive.mockResolvedValue(state({ path: ["ask_injury", "confirm"] }));
    await store.loadActive({ sessionId: "conv_1" });
    await store.save(state({ path: ["ask_injury", "confirm"] }));

    expect(store.getTransition()).toMatchObject({ kind: "save", startedFrom: started });
    await store.clear({ sessionId: "conv_1" });
    expect(store.getTransition()).toEqual({ kind: "clear", sessionId: "conv_1", startedFrom: started });
  });

  it("seeds a fresh execution with its activation message and preserves an existing execution's anchor", async () => {
    const inner = innerStore();
    const fresh = new DeferredRoutineStore(inner, "activation-message");
    await fresh.save(state({ executionId: "execution-new" }));
    expect(fresh.getTransition()).toMatchObject({
      kind: "save",
      state: { executionId: "execution-new", startedMessageId: "activation-message" },
    });

    const resumed = new DeferredRoutineStore(inner, "current-message");
    await resumed.save(state({ executionId: "execution-existing", startedMessageId: "original-message" }));
    expect(resumed.getTransition()).toMatchObject({
      kind: "save",
      state: { executionId: "execution-existing", startedMessageId: "original-message" },
    });
  });

  it("tells persistence whether the routine it saves asks consent, so only one that does pays for the withdrawal guard (#1544)", async () => {
    const plain: Routine = { id: "contact.request", rootStepId: "ask_email", steps: [], transitions: [] };
    const intake: Routine = { ...plain, id: "intake", consents: [{ key: "health", slotKeys: ["pregnant"], onDecline: "continue" }] };
    const store = new DeferredRoutineStore(innerStore(), undefined, [plain, intake]);

    await store.save(state());
    expect(store.getTransition()).toMatchObject({ kind: "save", asksConsent: false });
    await store.save(state({ routineId: "intake" }));
    expect(store.getTransition()).toMatchObject({ kind: "save", asksConsent: true });
    // A routine the turn does not know, or a store told no routines, cannot say: persistence guards it.
    await store.save(state({ routineId: "unknown" }));
    expect(store.getTransition()).not.toHaveProperty("asksConsent");
    const unaware = new DeferredRoutineStore(innerStore());
    await unaware.save(state());
    expect(unaware.getTransition()).not.toHaveProperty("asksConsent");
  });

  it("captures an ended run for the workspace event log, its sensitive slots masked (#1851)", async () => {
    const booking: Routine = {
      id: "booking",
      rootStepId: "ask_name",
      steps: [],
      transitions: [],
      slots: [
        { id: "slot-name", key: "name", type: "text", required: true },
        { id: "slot-phone", key: "phone", type: "text", required: true, sensitivity: "sensitive" },
      ],
    };
    const store = new DeferredRoutineStore(innerStore(), undefined, [booking]);
    const variables = { name: "Ada", phone: "+44 20 7946 0000", toolOutput: { score: 7 } };

    await store.save(state({ routineId: "booking", executionId: "run-1", variables, status: "completed", metadata: { terminalKind: "handoff" } }));
    expect(store.getTransition()).toMatchObject({
      ending: {
        routineId: "booking",
        executionId: "run-1",
        outcome: "handoff",
        values: { name: "Ada", phone: "[redacted]" },
        sensitiveSlotKeys: ["phone"],
      },
      declaredSlotKeys: ["name", "phone"],
    });

    // A run still going, or a routine the turn does not know, ends nothing the log can describe.
    await store.save(state({ routineId: "booking", variables }));
    expect(store.getTransition()).not.toHaveProperty("ending");
    await store.save(state({ routineId: "unknown", status: "completed" }));
    expect(store.getTransition()).not.toHaveProperty("ending");
  });

  it("saves only the fields a correction to an ended run changed, by the run it read as ended (#1884)", async () => {
    const booking: Routine = {
      id: "booking",
      rootStepId: "ask_guests",
      steps: [],
      transitions: [],
      slots: [
        { id: "s1", key: "guests", type: "number", required: true, saveTo: { contextVariable: "party_size", scope: "conversation" } },
        { id: "s2", key: "email", type: "email", required: true, saveTo: { contextVariable: "contact_email", scope: "person" } },
      ],
    } as unknown as Routine;
    const ended = state({ routineId: "booking", executionId: "execution-1", status: "completed", metadata: { terminalKind: "complete" }, variables: { guests: 4, email: "ada@guests.example" } });
    const inner = { ...innerStore(), loadCompleted: vi.fn(async () => [ended]) };
    const store = new DeferredRoutineStore(inner, undefined, [booking]);

    await store.loadCompleted({ sessionId: "conv_1" });
    await store.save({ ...ended, variables: { guests: 4, email: "ada.two@guests.example" } });

    expect(store.getTransition()).toMatchObject({ kind: "save", slotSaves: [{ slotKey: "email", value: "ada.two@guests.example" }] });
    expect(store.getTransition()).not.toMatchObject({ slotSaves: [{ slotKey: "guests" }] });
  });

  it("reads through loadActive but defers save until commit", async () => {
    const inner = innerStore();
    const deferred = new DeferredRoutineStore(inner);

    await deferred.loadActive({ sessionId: "conv_1" });
    expect(inner.loadActive).toHaveBeenCalledWith({ sessionId: "conv_1" });

    const next = state({ path: ["ask_email", "ask_message"] });
    await deferred.save(next);
    expect(inner.save).not.toHaveBeenCalled(); // not yet written

    await deferred.commit();
    expect(inner.save).toHaveBeenCalledWith(next);
  });

  it("defers clear until commit", async () => {
    const inner = innerStore();
    const deferred = new DeferredRoutineStore(inner);

    await deferred.clear({ sessionId: "conv_1" });
    expect(inner.clear).not.toHaveBeenCalled();

    await deferred.commit();
    expect(inner.clear).toHaveBeenCalledWith({ sessionId: "conv_1" });
  });

  it("carries the start source the host gave it onto a save the engine says starts a run (#2031)", async () => {
    const started = new DeferredRoutineStore(innerStore(), undefined, undefined, "no_answer");
    await started.save(state({ executionId: "execution-new" }), "activator");
    expect(started.getTransition()).toMatchObject({ kind: "save", runStartSource: "no_answer" });

    // Resuming the run it loaded, the engine says nothing of a start.
    const resumed = new DeferredRoutineStore(innerStore(), undefined, undefined, "visitor_request");
    await resumed.save(state({ executionId: "execution-existing" }));
    expect(resumed.getTransition()).not.toHaveProperty("runStartSource");

    // A turn that keeps no run history (a probe) gives the store no source to record.
    const probe = new DeferredRoutineStore(innerStore());
    await probe.save(state({ executionId: "execution-probe" }), "reentry_gate");
    expect(probe.getTransition()).not.toHaveProperty("runStartSource");
  });

  it("only flushes the latest transition, and is a no-op when nothing was captured", async () => {
    const inner = innerStore();
    const deferred = new DeferredRoutineStore(inner);

    // Nothing captured → commit writes nothing (recoverability: never advanced).
    await deferred.commit();
    expect(inner.save).not.toHaveBeenCalled();
    expect(inner.clear).not.toHaveBeenCalled();

    // The final transition wins (the engine walks to a terminal → clear).
    await deferred.save(state());
    await deferred.clear({ sessionId: "conv_1" });
    await deferred.commit();
    expect(inner.save).not.toHaveBeenCalled();
    expect(inner.clear).toHaveBeenCalledTimes(1);

    // Already flushed → a second commit is a no-op.
    inner.clear.mockClear();
    await deferred.commit();
    expect(inner.clear).not.toHaveBeenCalled();
  });
});
