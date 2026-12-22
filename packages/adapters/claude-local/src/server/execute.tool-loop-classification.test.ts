import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RunProcessResult } from "@paperclipai/adapter-utils/server-utils";
import { TOOL_LOOP_MAX_IDENTICAL_CALLS } from "./tool-loop.js";

const { runAdapterExecutionTargetProcess } = vi.hoisted(() => ({
  runAdapterExecutionTargetProcess: vi.fn(),
}));

vi.mock("./acp.js", () => ({
  createClaudeAcpExecutor: () => vi.fn(),
  resolveClaudeExecutionEngineForRun: async () => ({ engine: "cli", explicit: true }),
}));

vi.mock("@paperclipai/adapter-utils/execution-target", async () => {
  const actual = await vi.importActual<typeof import("@paperclipai/adapter-utils/execution-target")>(
    "@paperclipai/adapter-utils/execution-target",
  );
  return {
    ...actual,
    ensureAdapterExecutionTargetCommandResolvable: vi.fn(async () => undefined),
    ensureAdapterExecutionTargetRuntimeCommandInstalled: vi.fn(async () => undefined),
    resolveAdapterExecutionTargetCommandForLogs: vi.fn(async () => "claude"),
    runAdapterExecutionTargetProcess,
  };
});

import { execute } from "./execute.js";

const SESSION = "claude-session-1";

function toolUseLine(name: string, input: unknown): string {
  return JSON.stringify({
    type: "assistant",
    session_id: SESSION,
    message: { content: [{ type: "tool_use", id: "tu_1", name, input }] },
  });
}

function toolResultLine(result: unknown): string {
  return JSON.stringify({
    type: "user",
    session_id: SESSION,
    message: { content: [{ type: "tool_result", tool_use_id: "tu_1", content: result }] },
  });
}

function resultLine(event: Record<string, unknown>): string {
  return JSON.stringify({ type: "result", session_id: SESSION, ...event });
}

/** Streams the given stdout lines through the adapter's onLog seam (as the CLI
 * process pump would) and returns the process outcome for execute() to parse. */
function mockStreamedRun(lines: string[], procOverrides: Partial<RunProcessResult> = {}) {
  runAdapterExecutionTargetProcess.mockImplementation(
    async (
      _runId: string,
      _target: unknown,
      _command: string,
      args: string[],
      opts: { onLog?: (stream: "stdout" | "stderr", chunk: string) => Promise<void> },
    ) => {
      if (args.includes("--version")) {
        return { exitCode: 0, stdout: "2.1.284 (Claude Code)" } as RunProcessResult;
      }
      if (opts.onLog) {
        for (const line of lines) {
          await opts.onLog("stdout", `${line}\n`);
        }
      }
      return {
        exitCode: null,
        signal: "SIGTERM",
        timedOut: false,
        stdout: lines.join("\n"),
        stderr: "",
        pid: 321,
        startedAt: new Date().toISOString(),
        ...procOverrides,
      } as RunProcessResult;
    },
  );
}

function buildContext() {
  return {
    runId: "run-1",
    agent: {
      id: "agent-1",
      companyId: "company-1",
      name: "Claude Coder",
      adapterType: "claude_local",
      adapterConfig: {},
    },
    runtime: { sessionId: null, sessionParams: null, sessionDisplayId: null, taskKey: null },
    config: { engine: "cli" },
    context: {},
    onLog: vi.fn(async () => {}),
    onUsage: vi.fn(async () => {}),
  };
}

describe("claude_local tool-call loop guard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("stops a run that repeats one identical tool call and reports claude_tool_loop without a retry window", async () => {
    const identical = { command: "gh pr view 1", description: "Check CI" };
    const lines: string[] = [];
    for (let i = 0; i < TOOL_LOOP_MAX_IDENTICAL_CALLS; i += 1) {
      lines.push(toolUseLine("Bash", identical));
      lines.push(toolResultLine([{ type: "text", text: "status: in_progress" }]));
    }
    mockStreamedRun(lines);

    const result = await execute(buildContext() as never);

    expect(result.errorCode).toBe("claude_tool_loop");
    expect(result.errorFamily ?? null).toBeNull();
    expect(result.retryNotBefore ?? null).toBeNull();
    expect(result.errorMessage).toContain("Bash");
    expect(result.errorMessage).toContain(
      `repeated ${TOOL_LOOP_MAX_IDENTICAL_CALLS} times in a row`,
    );
  });

  it("lets a run finish normally when repeated calls stay below the threshold", async () => {
    const identical = { command: "gh pr view 1", description: "Check CI" };
    const lines: string[] = [];
    for (let i = 0; i < TOOL_LOOP_MAX_IDENTICAL_CALLS - 1; i += 1) {
      lines.push(toolUseLine("Bash", identical));
      lines.push(toolResultLine([{ type: "text", text: "status: in_progress" }]));
    }
    lines.push(resultLine({ subtype: "success", is_error: false, result: "done" }));
    mockStreamedRun(lines, { exitCode: 0, signal: null });

    const result = await execute(buildContext() as never);

    expect(result.errorCode ?? null).toBeNull();
  });

  it("does not stop a run whose repeated calls change their input", async () => {
    const lines: string[] = [];
    for (let i = 0; i < 30; i += 1) {
      lines.push(toolUseLine("Bash", { command: `gh run view 123 --log | tail -n ${i + 1}` }));
      lines.push(toolResultLine([{ type: "text", text: "log tail" }]));
    }
    lines.push(resultLine({ subtype: "success", is_error: false, result: "done" }));
    mockStreamedRun(lines, { exitCode: 0, signal: null });

    const result = await execute(buildContext() as never);

    expect(result.errorCode ?? null).toBeNull();
  });

  it("does not stop a repeated status check whose result changes", async () => {
    const identical = { command: "gh pr checks 1", description: "Watch CI" };
    const lines: string[] = [];
    for (let i = 0; i < 30; i += 1) {
      lines.push(toolUseLine("Bash", identical));
      lines.push(toolResultLine([{ type: "text", text: `poll ${i}: in_progress` }]));
    }
    lines.push(resultLine({ subtype: "success", is_error: false, result: "done" }));
    mockStreamedRun(lines, { exitCode: 0, signal: null });

    const result = await execute(buildContext() as never);

    expect(result.errorCode ?? null).toBeNull();
  });

  it("reports the plain loop message even when the CLI streamed its own error result", async () => {
    const identical = { command: "gh pr view 1", description: "Check CI" };
    const lines: string[] = [];
    for (let i = 0; i < TOOL_LOOP_MAX_IDENTICAL_CALLS; i += 1) {
      lines.push(toolUseLine("Bash", identical));
      lines.push(toolResultLine([{ type: "text", text: "status: in_progress" }]));
    }
    lines.push(
      resultLine({ subtype: "error_during_execution", is_error: true, result: "Turn limit reached" }),
    );
    mockStreamedRun(lines, { exitCode: 1, signal: null });

    const result = await execute(buildContext() as never);

    expect(result.errorCode).toBe("claude_tool_loop");
    expect(result.errorFamily ?? null).toBeNull();
    expect(result.retryNotBefore ?? null).toBeNull();
    expect(result.errorMessage).toContain(
      `repeated ${TOOL_LOOP_MAX_IDENTICAL_CALLS} times in a row`,
    );
  });
});
