import { describe, expect, it } from "vitest";
import {
  createToolLoopTracker,
  describeToolLoopStop,
  TOOL_LOOP_MAX_IDENTICAL_CALLS,
} from "./tool-loop.js";

const TOOL = "Bash";
const INPUT = { command: "gh pr view 1", description: "Check CI" };
const RESULT = [{ type: "text", text: "status: in_progress" }];

describe("createToolLoopTracker", () => {
  it("flags a run that repeats one identical call with identical results", () => {
    const tracker = createToolLoopTracker();
    for (let i = 0; i < TOOL_LOOP_MAX_IDENTICAL_CALLS; i += 1) {
      expect(tracker.loopDetected()).toBeNull();
      tracker.noteToolUse(TOOL, INPUT);
      tracker.noteToolResult(RESULT);
    }
    expect(tracker.loopDetected()).toEqual({
      tool: TOOL,
      repeats: TOOL_LOOP_MAX_IDENTICAL_CALLS,
    });
  });

  it("stays quiet for repeated calls below the threshold", () => {
    const tracker = createToolLoopTracker();
    for (let i = 0; i < TOOL_LOOP_MAX_IDENTICAL_CALLS - 1; i += 1) {
      tracker.noteToolUse(TOOL, INPUT);
      tracker.noteToolResult(RESULT);
    }
    expect(tracker.loopDetected()).toBeNull();
  });

  it("does not flag a repeated status check whose result changes", () => {
    const tracker = createToolLoopTracker();
    for (let i = 0; i < 40; i += 1) {
      tracker.noteToolUse(TOOL, INPUT);
      tracker.noteToolResult([{ type: "text", text: `status check ${i}: running` }]);
      expect(tracker.loopDetected()).toBeNull();
    }
  });

  it("does not flag repeated calls whose input changes", () => {
    const tracker = createToolLoopTracker();
    for (let i = 0; i < 40; i += 1) {
      tracker.noteToolUse(TOOL, { command: `gh run view 123 --log | tail -n ${i + 1}` });
      tracker.noteToolResult(RESULT);
      expect(tracker.loopDetected()).toBeNull();
    }
  });

  it("resets the count when a different call interleaves the repeats", () => {
    const tracker = createToolLoopTracker();
    for (let i = 0; i < 30; i += 1) {
      tracker.noteToolUse(TOOL, INPUT);
      tracker.noteToolResult(RESULT);
      tracker.noteToolUse("Read", { file_path: "/tmp/notes.md" });
      tracker.noteToolResult([{ type: "text", text: "notes" }]);
      expect(tracker.loopDetected()).toBeNull();
    }
  });

  it("treats a changed result as new information even after several identical rounds", () => {
    const tracker = createToolLoopTracker();
    for (let i = 0; i < TOOL_LOOP_MAX_IDENTICAL_CALLS - 1; i += 1) {
      tracker.noteToolUse(TOOL, INPUT);
      tracker.noteToolResult(RESULT);
    }
    expect(tracker.loopDetected()).toBeNull();
    // The 15th round returns something new — the model is polling, not looping.
    tracker.noteToolUse(TOOL, INPUT);
    tracker.noteToolResult([{ type: "text", text: "status: success" }]);
    expect(tracker.loopDetected()).toBeNull();
    // The count restarts from that round.
    tracker.noteToolUse(TOOL, INPUT);
    expect(tracker.loopDetected()).toBeNull();
  });

  it("keeps detecting after the threshold and reports the plain message", () => {
    const tracker = createToolLoopTracker();
    for (let i = 0; i < TOOL_LOOP_MAX_IDENTICAL_CALLS + 5; i += 1) {
      tracker.noteToolUse(TOOL, INPUT);
      tracker.noteToolResult(RESULT);
    }
    const detection = tracker.loopDetected();
    expect(detection).toEqual({ tool: TOOL, repeats: TOOL_LOOP_MAX_IDENTICAL_CALLS });
    expect(describeToolLoopStop(detection!)).toContain(
      `repeated ${TOOL_LOOP_MAX_IDENTICAL_CALLS} times in a row`,
    );
    expect(describeToolLoopStop(detection!)).toContain(TOOL);
  });
});
