import { describe, expect, it } from "vitest";
import { isServerReplacementInterruptionRun } from "./task-interruption-presentation.js";

// A server shutdown or restart ends runs without the attempt failing: the
// server-restart lane continues them (server-replacement-interruption.ts).
// The task-interruption failure report must not count them as
// "Couldn't finish this attempt" — one restart would otherwise report one
// failed attempt per interrupted task.
describe("isServerReplacementInterruptionRun", () => {
  it("recognizes a graceful shutdown interruption as a server replacement", () => {
    expect(isServerReplacementInterruptionRun({
      status: "interrupted",
      errorCode: "server_shutdown_interrupted",
      resultJson: { cancellation: { source: "shutdown", expected: true } },
    })).toBe(true);
  });

  it("recognizes a process-lost run the reaper charged to a replaced server boot", () => {
    expect(isServerReplacementInterruptionRun({
      status: "failed",
      errorCode: "process_lost",
      resultJson: { processLossDiagnostic: { controllerReplaced: true } },
    })).toBe(true);
  });

  it("still reports a process-lost run without positive restart evidence", () => {
    expect(isServerReplacementInterruptionRun({
      status: "failed",
      errorCode: "process_lost",
      resultJson: null,
    })).toBe(false);
    expect(isServerReplacementInterruptionRun({
      status: "failed",
      errorCode: "process_lost",
      resultJson: {},
    })).toBe(false);
    expect(isServerReplacementInterruptionRun({
      status: "failed",
      errorCode: "process_lost",
      resultJson: { processLossDiagnostic: { controllerReplaced: false } },
    })).toBe(false);
  });

  it("does not treat ordinary failures or timeouts as server replacements", () => {
    expect(isServerReplacementInterruptionRun({
      status: "failed",
      errorCode: "native_provider_terminal_failed",
      resultJson: null,
    })).toBe(false);
    expect(isServerReplacementInterruptionRun({
      status: "timed_out",
      errorCode: "timeout",
      resultJson: null,
    })).toBe(false);
    expect(isServerReplacementInterruptionRun({
      status: "interrupted",
      errorCode: "other_interrupt_code",
      resultJson: null,
    })).toBe(false);
  });
});
