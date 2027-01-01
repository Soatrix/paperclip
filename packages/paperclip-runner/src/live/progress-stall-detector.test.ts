import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ProgressStallDetector,
  type ProgressStallDecision,
} from "./progress-stall-detector.js";

const DEADLINE_MS = 60_000;

function makeDetector(overrides: {
  deadlineMs?: number;
  boundedProviderWaitMs?: number;
  backoffStepsMs?: readonly number[];
  maxBackoffMs?: number;
  now?: () => number;
  isWaitingForUser?: () => boolean;
  onStall?: (d: ProgressStallDecision) => void;
} = {}) {
  const stalls: ProgressStallDecision[] = [];
  const now = overrides.now ?? (() => baseTime);
  let baseTime = 0;
  const detector = new ProgressStallDetector({
    deadlineMs: overrides.deadlineMs ?? DEADLINE_MS,
    boundedProviderWaitMs: overrides.boundedProviderWaitMs ?? 30_000,
    backoffStepsMs: overrides.backoffStepsMs,
    maxBackoffMs: overrides.maxBackoffMs,
    now,
    isWaitingForUser: overrides.isWaitingForUser,
    onStall: (d) => { stalls.push(d); overrides.onStall?.(d); },
  });
  return { detector, stalls, setNow: (t: number) => { baseTime = t; }, advance: (ms: number) => { baseTime += ms; } };
}

describe("ProgressStallDetector", () => {
  it("does not stall a slow healthy runner that keeps completing calls within the deadline", () => {
    const { detector, setNow, advance } = makeDetector();
    setNow(0);
    // Dispatch and complete a call well within the deadline.
    detector.recordDispatchedCall();
    advance(10_000);
    detector.recordCompletedCall();
    // Stream output also counts as durable progress.
    advance(20_000);
    detector.recordStreamOutput();

    const decision = detector.evaluate();
    expect(decision.stalled).toBe(false);
    expect(decision.code).toBe("runner_recovered");
    expect(decision.completedCalls).toBe(1);
    expect(decision.discoveryEvents).toBe(0);
    expect(detector.tripped).toBe(false);
  });

  it("stalls when no durable progress occurs within the progress deadline", () => {
    const { detector, setNow, advance } = makeDetector();
    setNow(0);
    // No dispatched or completed call: silence runs past the deadline.
    advance(DEADLINE_MS + 1_000);

    const decision = detector.evaluate();
    expect(decision.stalled).toBe(true);
    expect(decision.code).toBe("runner_stalled_no_durable_progress");
    expect(decision.reason).toContain("No durable progress");
    expect(decision.silentMs).toBeGreaterThanOrEqual(DEADLINE_MS);
    expect(decision.lastProgressAt).toBe(0);
    expect(decision.nextBackoffMs).toBeGreaterThan(0);
    expect(detector.tripped).toBe(true);
    expect(detector.persistedState().code).toBe("runner_stalled_no_durable_progress");
    expect(typeof detector.persistedState().lastProgressAt).toBe("number");
  });

  it("does not let repeated discovery alone reset the progress deadline", () => {
    const { detector, setNow, advance } = makeDetector();
    setNow(0);
    // Many discovery events, no dispatched or completed call.
    for (let i = 0; i < 50; i += 1) {
      detector.recordDiscovery();
      advance(2_000);
    }

    const decision = detector.evaluate();
    expect(decision.stalled).toBe(true);
    expect(decision.code).toBe("runner_stalled_discovery_outpaces_completion");
    expect(decision.reason).toContain("discovery event(s)");
    expect(decision.reason).toContain("0 call(s) completed");
    expect(decision.discoveryEvents).toBe(50);
    expect(decision.completedCalls).toBe(0);
    // Discovery alone did not move lastProgressAt.
    expect(decision.lastProgressAt).toBe(0);
  });

  it("holds the deadline open while a tool is in flight (active subprocess)", () => {
    const { detector, setNow, advance } = makeDetector();
    setNow(0);
    detector.recordDispatchedCall(); // one pending tool
    // Silence far beyond the deadline while a tool is active must not stall.
    advance(DEADLINE_MS * 2);

    const decision = detector.evaluate();
    expect(decision.stalled).toBe(false);
    expect(decision.code).toBe("runner_recovered");
    expect(decision.reason).toContain("in flight");
    expect(decision.pendingTools).toBe(1);
    expect(detector.tripped).toBe(false);
  });

  it("respects a bounded provider wait within the window as legitimate", () => {
    const { detector, setNow, advance } = makeDetector();
    setNow(0);
    detector.recordProviderWaitStart();
    // 20s of provider wait within a 30s bounded window: not a stall.
    advance(20_000);

    const decision = detector.evaluate();
    expect(decision.stalled).toBe(false);
    expect(decision.code).toBe("runner_recovered");
    expect(decision.reason).toContain("bounded window");
  });

  it("trips when the provider wait exceeds the bounded window with no progress", () => {
    const { detector, setNow, advance } = makeDetector();
    setNow(0);
    detector.recordProviderWaitStart();
    // 45s of provider wait beyond a 30s bounded window, no durable progress.
    advance(45_000);

    const decision = detector.evaluate();
    expect(decision.stalled).toBe(true);
    expect(decision.code).toBe("runner_stalled_provider_wait_exceeded");
    expect(decision.reason).toContain("exceeded bounded window");
    expect(decision.silentMs).toBeGreaterThanOrEqual(45_000);
    expect(decision.nextBackoffMs).toBeGreaterThan(0);
  });

  it("defers the deadline while waiting for user input without resetting it", () => {
    const { detector, setNow, advance } = makeDetector({
      isWaitingForUser: () => true,
    });
    setNow(0);
    advance(DEADLINE_MS * 3);

    const decision = detector.evaluate();
    expect(decision.stalled).toBe(false);
    expect(decision.code).toBe("runner_recovered");
    expect(decision.reason).toContain("Waiting for user input");
    expect(decision.silentMs).toBeGreaterThanOrEqual(DEADLINE_MS * 3);
    expect(detector.tripped).toBe(false);
  });

  it("recovers on one wake that produces progress after a stall", () => {
    const { detector, setNow, advance } = makeDetector();
    setNow(0);
    // Stall first.
    advance(DEADLINE_MS + 1_000);
    expect(detector.evaluate().stalled).toBe(true);
    expect(detector.tripped).toBe(true);

    // One wake: stream output recovers, clearing the trip and resetting backoff.
    detector.recordStreamOutput();
    expect(detector.tripped).toBe(false);
    expect(detector.recovered).toBe(true);

    const after = detector.evaluate();
    expect(after.stalled).toBe(false);
    expect(after.code).toBe("runner_recovered");
    expect(detector.persistedState().code).toBe("runner_recovered");
  });

  it("applies bounded backoff that escalates on repeated stall evaluations without recovery", () => {
    const { detector, setNow, advance } = makeDetector({
      backoffStepsMs: [2_000, 5_000, 10_000],
      maxBackoffMs: 10_000,
    });
    setNow(0);
    advance(DEADLINE_MS + 1_000);

    const first = detector.evaluate();
    expect(first.stalled).toBe(true);
    expect(first.nextBackoffMs).toBe(2_000);

    // Re-evaluate without recovering: backoff advances.
    const second = detector.evaluate();
    expect(second.stalled).toBe(true);
    expect(second.nextBackoffMs).toBe(5_000);

    const third = detector.evaluate();
    expect(third.stalled).toBe(true);
    expect(third.nextBackoffMs).toBe(10_000);

    // Capped at maxBackoffMs, never beyond.
    const fourth = detector.evaluate();
    expect(fourth.stalled).toBe(true);
    expect(fourth.nextBackoffMs).toBe(10_000);
    expect(detector.tripped).toBe(true);
  });

  it("reports unchanged state as a stall with reason and last progress persisted", () => {
    const { detector, setNow, advance } = makeDetector();
    setNow(0);
    detector.recordStreamOutput(); // some progress at t=0
    advance(DEADLINE_MS + 5_000); // then state unchanged past deadline

    const decision = detector.evaluate();
    expect(decision.stalled).toBe(true);
    expect(decision.reason).toContain("No durable progress");
    expect(decision.lastProgressAt).toBe(0);
    const persisted = detector.persistedState();
    expect(persisted.reason).toContain("No durable progress");
    expect(persisted.lastProgressAt).toBe(0);
    expect(typeof persisted.silentMs).toBe("number");
  });

  it("treats a fresh detector (restart) as a new progress baseline", () => {
    let baseTime = 0;
    const now = () => baseTime;
    const before = new ProgressStallDetector({
      deadlineMs: DEADLINE_MS,
      boundedProviderWaitMs: 30_000,
      now,
    });
    baseTime = DEADLINE_MS * 2;
    expect(before.evaluate().stalled).toBe(true);

    // A restart constructs a fresh detector whose baseline starts at restart time.
    baseTime = DEADLINE_MS * 2;
    const after = new ProgressStallDetector({
      deadlineMs: DEADLINE_MS,
      boundedProviderWaitMs: 30_000,
      now,
    });
    expect(after.evaluate().stalled).toBe(false);
    expect(after.lastProgressAt).toBe(DEADLINE_MS * 2);
  });

  it("does not re-trip after recovery once progress resumes", () => {
    const { detector, setNow, advance } = makeDetector();
    setNow(0);
    advance(DEADLINE_MS + 1_000);
    expect(detector.evaluate().stalled).toBe(true);

    detector.markRecovered();
    expect(detector.tripped).toBe(false);
    expect(detector.recovered).toBe(true);

    // Silence again but within deadline after recovery: not re-tripped immediately.
    advance(10_000);
    const decision = detector.evaluate();
    expect(decision.stalled).toBe(false);
    expect(decision.code).toBe("runner_recovered");
  });

  it("disposes cleanly and reports recovered after disposal", () => {
    const { detector, setNow } = makeDetector();
    setNow(0);
    detector.dispose();
    expect(detector.disposed).toBe(true);
    const decision = detector.evaluate();
    expect(decision.stalled).toBe(false);
    expect(decision.code).toBe("runner_recovered");
    expect(decision.reason).toContain("disposed");
  });
});
