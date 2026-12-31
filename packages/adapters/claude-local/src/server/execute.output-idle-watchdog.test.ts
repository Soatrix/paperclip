import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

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
    resolveAdapterExecutionTargetCommandForLogs: vi.fn(async () => "fake-claude"),
  };
});

import { DEFAULT_OUTPUT_IDLE_TIMEOUT_SEC, execute } from "./execute.js";
import { getConfigSchema } from "./config-schema.js";

let cleanupDirs: string[] = [];
afterEach(() => {
  for (const dir of cleanupDirs) rmSync(dir, { recursive: true, force: true });
  cleanupDirs = [];
});

function makeCli(dir: string, body: string): string {
  const script = join(dir, "fake-cli.js");
  writeFileSync(
    script,
    `#!/usr/bin/env node
${body}
`,
    { mode: 0o755 },
  );
  cleanupDirs.push(dir);
  return script;
}

let runCounter = 0;
function buildContext(config: Record<string, unknown> = {}) {
  runCounter += 1;
  return {
    runId: `run-output-idle-${runCounter}`,
    agent: {
      id: "agent-1",
      companyId: "company-1",
      name: "Claude Coder",
      adapterType: "claude_local",
      adapterConfig: {},
    },
    runtime: { sessionId: null, sessionParams: null, sessionDisplayId: null, taskKey: null },
    config: { engine: "cli", ...config },
    context: {},
    onLog: vi.fn(async () => {}),
  } as never;
}

describe("claude_local output-idle watchdog", () => {
  it("defaults above healthy thinking silence and keeps the config schema in step", () => {
    // GlitchTip PAPERCLIP-SERVER-16: production stopped healthy runs that sat
    // silent for the full old 300s default while thinking (no tool running).
    // The default must stay above the longest healthy silence while still
    // reclaiming a dead stream well before the wall-clock timeout.
    expect(DEFAULT_OUTPUT_IDLE_TIMEOUT_SEC).toBe(900);
    // The adapter config UI persists its own field default, so it must never
    // drift from the runtime fallback.
    const field = getConfigSchema().fields.find(f => f.key === "outputIdleTimeoutSec");
    expect(field?.default).toBe(DEFAULT_OUTPUT_IDLE_TIMEOUT_SEC);
  });

  it("stops a silent CLI as a transient, retryable provider stall", async () => {
    const dir = mkdtempSync(join(tmpdir(), "paperclip-output-idle-"));
    const command = makeCli(dir, `
process.stdout.write(JSON.stringify({ type: "system", subtype: "init", session_id: "session-1", model: "fake" }) + "\\n");
process.stdout.write(JSON.stringify({ type: "assistant", session_id: "session-1", message: { role: "assistant", content: [{ type: "text", text: "thinking" }] }}) + "\\n");
// Silence longer than outputIdleTimeoutSec while no tool is running.
setTimeout(() => process.exit(0), 8000);
`);

    const result = await execute(buildContext({ command, outputIdleTimeoutSec: 1 }));

    expect(result.timedOut).toBe(false);
    expect(result.signal).toBe("SIGTERM");
    expect(result.exitCode).toBeNull();
    expect(result.errorCode).toBe("claude_output_idle");
    expect(result.errorFamily).toBe("transient_upstream");
    expect(result.clearSession).toBe(false);
    expect(result.errorMessage).toContain("no model or tool progress");
  });

  it("keeps the idle stop and retry deadline after just one init frame", async () => {
    const dir = mkdtempSync(join(tmpdir(), "paperclip-idle-init-"));
    const command = makeCli(dir, `
process.stdout.write(JSON.stringify({ type: "system", subtype: "init", session_id: "session-1" }) + "\\n");
setTimeout(() => process.exit(0), 8000);
`);
    const start = Date.now();
    const result = await execute(buildContext({ command, outputIdleTimeoutSec: 1 }));
    expect(result.errorCode).toBe("claude_output_idle");
    expect(result.errorFamily).toBe("transient_upstream");
    expect(Date.parse(String(result.retryNotBefore))).toBeGreaterThanOrEqual(start + 150_000);
    expect(result.resultJson).toMatchObject({
      retryNotBefore: result.retryNotBefore,
      transientRetryNotBefore: result.retryNotBefore,
    });
    expect(result.clearSession).toBe(false);
  });

  it("stops discovery and diagnostic noise without model progress", async () => {
    const dir = mkdtempSync(join(tmpdir(), "paperclip-output-idle-"));
    const command = makeCli(dir, `
setInterval(() => {
  process.stderr.write("retrying\\n");
  process.stdout.write(JSON.stringify({ type: "system", subtype: "tool_gateway.discovery" }) + "\\n");
}, 150);
setTimeout(() => process.exit(0), 8000);
`);
    const result = await execute(buildContext({ command, outputIdleTimeoutSec: 1 }));
    expect(result.errorCode).toBe("claude_output_idle");
    expect(result.errorFamily).toBe("transient_upstream");
    expect(result.clearSession).toBe(false);
  });

  it("does not stop the CLI while it keeps writing output", async () => {
    const dir = mkdtempSync(join(tmpdir(), "paperclip-output-idle-"));
    const script = join(dir, "fake-cli.js");
    writeFileSync(
      script,
      `#!/usr/bin/env node
let lines = 0;
const interval = setInterval(() => {
  process.stdout.write(JSON.stringify({ type: "assistant", session_id: "s", message: { role: "assistant", content: [{ type: "text", text: "line " + lines++ }] }}) + "\\n");
  if (lines >= 6) {
    clearInterval(interval);
    process.stdout.write(JSON.stringify({ type: "result", session_id: "s", subtype: "success", result: "done", is_error: false }) + "\\n");
    setTimeout(() => process.exit(0), 100);
  }
}, 200);
`,
      { mode: 0o755 },
    );
    const result = await execute(buildContext({ command: script, outputIdleTimeoutSec: 1 }));

    expect(result.timedOut).toBe(false);
    expect(result.signal).toBeNull();
    expect(result.exitCode).toBe(0);
    expect(result.errorCode).toBeNull();
    expect(result.errorFamily).toBeNull();
    expect(result.resultJson?.subtype).toBe("success");
  });

  it("is disabled when outputIdleTimeoutSec is 0", async () => {
    const dir = mkdtempSync(join(tmpdir(), "paperclip-output-idle-"));
    const command = makeCli(dir, `
process.stdout.write(JSON.stringify({ type: "system", subtype: "init", session_id: "session-1", model: "fake" }) + "\\n");
setTimeout(() => process.exit(0), 1200);
`);

    const result = await execute(buildContext({ command, outputIdleTimeoutSec: 0 }));

    expect(result.timedOut).toBe(false);
    expect(result.signal).toBeNull();
    expect(result.exitCode).toBe(0);
    expect(result.errorCode).toBeNull();
    expect(result.errorFamily).toBeNull();
  });

  it("does not stop the CLI while a tool is running even if it is silent", async () => {
    const dir = mkdtempSync(join(tmpdir(), "paperclip-output-idle-"));
    const command = makeCli(dir, `
process.stdout.write(JSON.stringify({ type: "system", subtype: "init", session_id: "session-1", model: "fake" }) + "\\n");
process.stdout.write(JSON.stringify({ type: "assistant", session_id: "session-1", message: { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "grep", input: {} }] }}) + "\\n");
// Silence longer than the idle timeout while a tool is in flight.
setTimeout(() => {
  process.stdout.write(JSON.stringify({ type: "user", session_id: "session-1", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] }}) + "\\n");
  process.stdout.write(JSON.stringify({ type: "result", session_id: "session-1", subtype: "success", result: "done", is_error: false }) + "\\n");
  setTimeout(() => process.exit(0), 100);
}, 2500);
`);

    const result = await execute(buildContext({ command, outputIdleTimeoutSec: 1 }));

    expect(result.timedOut).toBe(false);
    expect(result.signal).toBeNull();
    expect(result.exitCode).toBe(0);
    expect(result.errorCode).toBeNull();
    expect(result.resultJson?.subtype).toBe("success");
  });
});
