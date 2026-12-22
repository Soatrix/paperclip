// Tool-call repetition guard for the claude_local adapter.
//
// A stuck model can re-issue one identical tool call until the wall-clock
// timeout (production observed a run make 2,521 tool calls, 2,484 of them
// identical), holding the agent's run slot and burning the shared inference
// budget. The output-idle watchdog cannot catch this: the run keeps producing
// output. This tracker watches the CLI's stream-json events and flags a run
// that repeats one call — same tool, same input, same result — beyond the
// threshold. A repeated status check whose input or result changes carries new
// information, so it never accumulates toward the threshold.

/** How many consecutive identical tool calls (same tool, same input, same
 * result) a run may make before it is stopped. High enough that legitimate
 * polling bursts and retries never reach it, low enough to stop a runaway
 * well before the wall-clock timeout. */
export const TOOL_LOOP_MAX_IDENTICAL_CALLS = 15;

// Tool results can be large (file listings, log tails); results are compared
// by a prefix so the tracker never holds a whole result in memory. Two results
// sharing this prefix count as "the same result" for loop purposes.
const TOOL_LOOP_RESULT_COMPARE_MAX_CHARS = 8_192;

export interface ToolLoopDetection {
  /** Name of the repeated tool, empty when the CLI streamed a tool_use block without a name. */
  tool: string;
  /** How many times the identical call was made in a row. */
  repeats: number;
}

export interface ToolLoopTracker {
  /** Record one tool_use block from an assistant stream event. */
  noteToolUse(tool: string, input: unknown): void;
  /** Record the tool_result block that followed the most recent tool_use. */
  noteToolResult(result: unknown): void;
  /** The detected loop, once the threshold has been reached, else null. */
  loopDetected(): ToolLoopDetection | null;
}

export function createToolLoopTracker(
  maxIdenticalCalls: number = TOOL_LOOP_MAX_IDENTICAL_CALLS,
): ToolLoopTracker {
  let lastCallKey: string | null = null;
  let lastTool = "";
  let lastResultSig: string | null = null;
  // How many identical (call, result) rounds have completed in a row. A round
  // only counts once its result confirms the previous one — a poll that
  // returns something new is information, not a loop.
  let repeats = 0;
  let detection: ToolLoopDetection | null = null;
  const resultSignature = (result: unknown): string => {
    const text = JSON.stringify(result ?? null) ?? "null";
    return text.length > TOOL_LOOP_RESULT_COMPARE_MAX_CHARS
      ? text.slice(0, TOOL_LOOP_RESULT_COMPARE_MAX_CHARS)
      : text;
  };
  return {
    noteToolUse(tool: string, input: unknown) {
      if (detection) return;
      // The CLI re-issues an identical call as byte-identical JSON, so the
      // parsed object stringifies identically; no canonical form is needed.
      const key = `${tool}\u0000${JSON.stringify(input ?? null)}`;
      if (key === lastCallKey) {
        repeats += 1;
      } else {
        lastCallKey = key;
        lastTool = tool;
        repeats = 1;
        lastResultSig = null;
      }
    },
    noteToolResult(result: unknown) {
      if (lastCallKey === null || detection) return;
      const sig = resultSignature(result);
      if (sig === lastResultSig) {
        // Same call, same result again: one more identical round completed.
        if (repeats >= maxIdenticalCalls) {
          detection = { tool: lastTool, repeats };
        }
        return;
      }
      lastResultSig = sig;
      if (repeats > 1) repeats = 1;
    },
    loopDetected() {
      return detection;
    },
  };
}

/** The plain, human-readable reason for a loop stop, reported as the run's
 * error message and shown to the operator. */
export function describeToolLoopStop(stop: ToolLoopDetection): string {
  const toolLabel = stop.tool ? ` ${stop.tool}` : "";
  return (
    `Claude run stopped: the same${toolLabel} tool call was repeated ` +
    `${stop.repeats} times in a row with identical input and result, which ` +
    `means the run was stuck in a loop and was stopped before it could ` +
    `consume more of the inference budget.`
  );
}
