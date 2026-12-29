import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseJson } from "@paperclipai/adapter-utils/server-utils";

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
import {
  detectClaudeLoginRequired,
  isClaudeProviderQuotaError,
  isClaudeTransientUpstreamError,
  parseClaudeStreamJson,
} from "./parse.js";

type Event = Record<string, unknown>;

const SESSION = "00000000-0000-4000-8000-000000000001";
const jsonl = (...events: Event[]) => events.map((event) => JSON.stringify(event)).join("\n") + "\n";
const init: Event = { type: "system", subtype: "init", session_id: SESSION, model: "claude-sonnet" };
const toolUse = (id: string, command: string): Event => ({
  type: "assistant",
  session_id: SESSION,
  message: { id: `msg_${id}`, content: [{ type: "tool_use", id: `toolu_${id}`, name: "Bash", input: { command } }] },
});
const toolResult = (id: string, content: string): Event => ({
  type: "user",
  session_id: SESSION,
  message: { content: [{ type: "tool_result", tool_use_id: `toolu_${id}`, content }] },
});
const assistantText = (id: string, text: string): Event => ({
  type: "assistant",
  session_id: SESSION,
  message: { id: `msg_${id}`, content: [{ type: "text", text }] },
});
const result = (fields: Event): Event => ({ type: "result", session_id: SESSION, ...fields });
const success = (text = "Done."): Event => result({ subtype: "success", is_error: false, result: text });
const failure = (text: string, status?: number): Event =>
  result({ subtype: "success", is_error: true, result: text, ...(status ? { api_error_status: status } : {}) });

const CLEANUP = {
  kind: "terminal_result_cleanup",
  stopped: true,
  stopReason: "unmanaged_background_task_stopped",
  reason: "unmanaged background task stopped; no durable live path",
  terminalResultSeen: true,
  signal: "SIGTERM",
  forceKilled: false,
};

const SKILL_TEXT = "The server rejects unknown or unauthorized recipients.";
const GH_TEXT = "You are not logged into any GitHub hosts. To log in, run: gh auth login";
const NOISY_TOOLS = [
  toolUse("n1", "cat skills/messaging/SKILL.md"),
  toolResult("n1", SKILL_TEXT),
  toolUse("n2", "curl -s https://api.example.test/v1/items"),
  toolResult("n2", "HTTP/1.1 401 Unauthorized\nauthentication required"),
  toolUse("n3", "gh auth status"),
  toolResult("n3", GH_TEXT),
];

// Tool output from a task whose own tests and fixtures name provider limits.
const QUOTA_NOISY_TOOLS = [
  toolUse("q1", "pnpm vitest run provider-limit"),
  toolResult("q1", "✓ parks the run when Claude usage limit reached\n✓ weekly limit reached holds work\n✓ HTTP 429 Too Many Requests is transient"),
  toolUse("q2", "grep -rn 'out of extra usage' src"),
  toolResult("q2", "src/parse.ts: /out of extra usage|5-hour limit reached|rate_limit_error/"),
];
const syntheticError = (text: string, error: string): Event => ({
  type: "assistant",
  session_id: SESSION,
  error,
  message: { id: "msg_synthetic", model: "<synthetic>", content: [{ type: "text", text }] },
});

const LONG_TOOL_LINE = JSON.stringify(
  toolResult("t1", "HTTP 401 Unauthorized from internal service; please log in again. " + "x".repeat(400)),
);
const headCut = (text: string) => text.slice(text.indexOf("Unauthorized") - 4);
const tailCut = (line: string) => line.slice(0, line.indexOf("Unauthorized") + 30);

const AUTH_401 =
  'Failed to authenticate. API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"Invalid authentication credentials"}}';
const AUTH_EXPIRED =
  'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"OAuth token has expired. Please obtain a new token or refresh your existing token."}}';
const AUTH_REVOKED_403 =
  'API Error: 403 {"type":"error","error":{"type":"permission_error","message":"OAuth token has been revoked"}}';

type Expect =
  | { code: string | null }
  | { notAuth: true };

interface Case {
  id: string;
  title: string;
  stdout: string;
  stderr?: string;
  exitCode?: number | null;
  signal?: string | null;
  cleanup?: boolean;
  auth?: boolean;
  transient?: boolean;
  quota?: boolean;
  execute: Expect;
}

const cases: Case[] = [
  {
    id: "S1",
    title: "success, skill text 'unauthorized recipients' in tool output",
    stdout: jsonl(init, toolUse("a", "cat SKILL.md"), toolResult("a", SKILL_TEXT), success()),
    exitCode: 0,
    auth: false,
    execute: { code: null },
  },
  {
    id: "S2",
    title: "success, 'authentication required' and 401 Unauthorized in tool output",
    stdout: jsonl(init, toolUse("a", "curl"), toolResult("a", "HTTP/1.1 401 Unauthorized\nauthentication required"), success()),
    exitCode: 0,
    auth: false,
    execute: { code: null },
  },
  {
    id: "S3",
    title: "success, 'not logged into any GitHub hosts' in tool output",
    stdout: jsonl(init, toolUse("a", "gh auth status"), toolResult("a", GH_TEXT), success()),
    exitCode: 0,
    auth: false,
    execute: { code: null },
  },
  {
    id: "S4",
    title: "success, assistant prose 'Please log in'",
    stdout: jsonl(init, assistantText("a", "Please log in to the dashboard to see the report."), success()),
    exitCode: 0,
    auth: false,
    execute: { code: null },
  },
  {
    id: "S5",
    title: "success, final answer text quotes 'unauthorized'",
    stdout: jsonl(init, success("Fixed the 401 Unauthorized handler in the API client.")),
    exitCode: 0,
    auth: false,
    execute: { code: null },
  },
  {
    id: "S6",
    title: "success exit 0, stderr carries '401 Unauthorized' from a hook",
    stdout: jsonl(init, success()),
    stderr: "hook: upstream returned 401 Unauthorized",
    exitCode: 0,
    execute: { code: null },
  },
  {
    id: "A1",
    title: "failed result 'Not logged in · Please run /login'",
    stdout: jsonl(init, failure("Not logged in · Please run /login")),
    exitCode: 1,
    auth: true,
    transient: false,
    execute: { code: "claude_auth_required" },
  },
  {
    id: "A2",
    title: "failed result 401 authentication_error",
    stdout: jsonl(init, ...NOISY_TOOLS, failure(AUTH_401, 401)),
    exitCode: 1,
    auth: true,
    transient: false,
    execute: { code: "claude_auth_required" },
  },
  {
    id: "A3",
    title: "failed result 401 OAuth token has expired",
    stdout: jsonl(init, failure(AUTH_EXPIRED, 401)),
    exitCode: 1,
    auth: true,
    transient: false,
    execute: { code: "claude_auth_required" },
  },
  {
    id: "A4",
    title: "failed result 403 OAuth token has been revoked",
    stdout: jsonl(init, failure(AUTH_REVOKED_403, 403)),
    exitCode: 1,
    auth: true,
    transient: false,
    execute: { code: "claude_auth_required" },
  },
  {
    id: "A5",
    title: "no result, stderr 'Invalid API key · Please run /login'",
    stdout: "",
    stderr: "Invalid API key · Please run /login",
    exitCode: 1,
    auth: true,
    execute: { code: "claude_auth_required" },
  },
  {
    id: "A6",
    title: "no result, plain stdout 'Not logged in · Please run /login'",
    stdout: "Not logged in · Please run /login\n",
    exitCode: 1,
    auth: true,
    execute: { code: "claude_auth_required" },
  },
  {
    id: "A7",
    title: "failed generic result, stderr 'Not logged in · Please run /login'",
    stdout: jsonl(init, failure("Claude exited unexpectedly")),
    stderr: "Not logged in · Please run /login",
    exitCode: 1,
    auth: true,
    execute: { code: "claude_auth_required" },
  },
  {
    id: "M1",
    title: "success, truncated first stdout line cut inside tool text",
    stdout: headCut(LONG_TOOL_LINE + "\n" + jsonl(success())),
    exitCode: 0,
    auth: false,
    execute: { code: null },
  },
  {
    id: "M2",
    title: "failed non-auth result, truncated first stdout line cut inside tool text",
    stdout: headCut(LONG_TOOL_LINE + "\n" + jsonl(failure("API Error: 500 Internal server error"))),
    exitCode: 1,
    auth: false,
    execute: { notAuth: true },
  },
  {
    id: "M3",
    title: "no result, partial last line of a killed process (starts with '{')",
    stdout: jsonl(init, toolUse("a", "curl")) + tailCut(LONG_TOOL_LINE),
    exitCode: 1,
    signal: "SIGKILL",
    auth: false,
    execute: { notAuth: true },
  },
  {
    id: "M6",
    title: "no result, empty stdout and stderr, exit 1",
    stdout: "",
    exitCode: 1,
    auth: false,
    execute: { notAuth: true },
  },
  {
    id: "T1",
    title: "error_max_turns with auth words in tool output",
    stdout: jsonl(init, ...NOISY_TOOLS, result({ subtype: "error_max_turns", is_error: true })),
    exitCode: 1,
    auth: false,
    execute: { code: "max_turns_exhausted" },
  },
  {
    id: "T2",
    title: "error_max_turns whose result carries model prose 'please log in'",
    stdout: jsonl(init, result({ subtype: "error_max_turns", is_error: true, result: "Next step: please log in to the admin console." })),
    exitCode: 1,
    auth: false,
    execute: { code: "max_turns_exhausted" },
  },
  {
    id: "T3",
    title: "session limit with auth words in tool output",
    stdout: jsonl(init, ...NOISY_TOOLS, failure("You've hit your session limit · resets 5pm (UTC)")),
    exitCode: 1,
    auth: false,
    quota: true,
    execute: { code: "provider_quota" },
  },
  {
    id: "T4",
    title: "usage limit, no noise (control)",
    stdout: jsonl(init, failure("Claude usage limit reached. Your limit will reset at 5pm.")),
    exitCode: 1,
    auth: false,
    quota: true,
    execute: { code: "provider_quota" },
  },
  {
    id: "Q1",
    title: "non-quota failure, quota and 429 words only in tool output",
    stdout: jsonl(init, ...QUOTA_NOISY_TOOLS, failure("API Error: 500 Internal server error")),
    exitCode: 1,
    auth: false,
    quota: false,
    transient: false,
    execute: { code: null },
  },
  {
    id: "Q2",
    title: "crash with no result, quota words only in tool output",
    stdout: jsonl(init, ...QUOTA_NOISY_TOOLS),
    exitCode: 1,
    auth: false,
    quota: false,
    transient: false,
    execute: { code: null },
  },
  {
    id: "Q3",
    title: "non-quota failure, quota words in assistant prose",
    stdout: jsonl(init, assistantText("q3", "The test asserts the run is parked when Claude usage limit reached appears."), failure("API Error: 500 Internal server error")),
    exitCode: 1,
    auth: false,
    quota: false,
    execute: { code: null },
  },
  {
    id: "Q4",
    title: "genuine quota on a synthetic provider event, tool output noise too",
    stdout: jsonl(init, ...QUOTA_NOISY_TOOLS, syntheticError("Claude AI usage limit reached · resets 5pm (UTC)", "rate_limit")),
    exitCode: 1,
    auth: false,
    quota: true,
    execute: { code: "provider_quota" },
  },
  {
    id: "Q5",
    title: "genuine quota on stderr, quota words also in tool output",
    stdout: jsonl(init, ...QUOTA_NOISY_TOOLS),
    stderr: "Error: Claude usage limit reached. Your limit will reset at 5pm.",
    exitCode: 1,
    auth: false,
    quota: true,
    execute: { code: "provider_quota" },
  },
  {
    id: "R1",
    title: "429 rate_limit_error with auth words in tool output",
    stdout: jsonl(init, ...NOISY_TOOLS, failure('API Error: 429 {"type":"error","error":{"type":"rate_limit_error","message":"Rate limited"}}', 429)),
    exitCode: 1,
    auth: false,
    transient: true,
    quota: false,
    execute: { code: "claude_transient_upstream" },
  },
  {
    id: "R2",
    title: "503 service unavailable with auth words in tool output",
    stdout: jsonl(init, ...NOISY_TOOLS, failure("API Error: 503 Service Unavailable", 503)),
    exitCode: 1,
    auth: false,
    transient: true,
    execute: { code: "claude_transient_upstream" },
  },
  {
    id: "R3",
    title: "529 overloaded_error with auth words in tool output",
    stdout: jsonl(init, ...NOISY_TOOLS, failure('API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', 529)),
    exitCode: 1,
    auth: false,
    transient: true,
    execute: { code: "claude_transient_upstream" },
  },
  {
    id: "R4",
    title: "529 overloaded, no noise (control)",
    stdout: jsonl(init, failure('API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', 529)),
    exitCode: 1,
    auth: false,
    transient: true,
    execute: { code: "claude_transient_upstream" },
  },
  {
    id: "C1",
    title: "SIGTERM cleanup after success, exit 143, auth words in tool output",
    stdout: jsonl(init, ...NOISY_TOOLS, success("Started a background monitor.")),
    exitCode: 143,
    cleanup: true,
    auth: false,
    execute: { code: null },
  },
  {
    id: "C2",
    title: "SIGTERM cleanup after success, signal only (exit null)",
    stdout: jsonl(init, ...NOISY_TOOLS, success("Started a background monitor.")),
    exitCode: null,
    signal: "SIGTERM",
    cleanup: true,
    auth: false,
    execute: { code: null },
  },
  {
    id: "C3",
    title: "SIGTERM cleanup after a non-auth failure, auth words in tool output",
    stdout: jsonl(init, ...NOISY_TOOLS, failure("API Error: 500 Internal server error")),
    exitCode: 143,
    cleanup: true,
    auth: false,
    execute: { notAuth: true },
  },
  {
    id: "C4",
    title: "SIGTERM cleanup after a genuine 401 failure is still auth",
    stdout: jsonl(init, failure(AUTH_401, 401)),
    exitCode: 143,
    cleanup: true,
    auth: true,
    execute: { code: "claude_auth_required" },
  },
  {
    id: "X3",
    title: "no result, plain 'Not logged in · Please run /login' with exit 0",
    stdout: "Not logged in · Please run /login\n",
    exitCode: 0,
    auth: true,
    execute: { code: "claude_auth_required" },
  },
  {
    id: "A8",
    title: "failed result, stderr malformed JSON-looking line with 'Please run /login'",
    stdout: jsonl(init, failure("API Error: 500 Internal server error")),
    stderr: '{"error":"Not logged in. Please run /login',
    exitCode: 1,
    auth: true,
    execute: { code: "claude_auth_required" },
  },
  {
    id: "A9",
    title: "no result, stderr malformed JSON-looking line with 'Please run /login'",
    stdout: "",
    stderr: '{"error":"Not logged in. Please run /login',
    exitCode: 1,
    auth: true,
    execute: { code: "claude_auth_required" },
  },
  {
    id: "A10",
    title: "failed result, JSON-looking terminal result text with 'Please run /login'",
    stdout: jsonl(init, failure('{"error":"Not logged in. Please run /login')),
    exitCode: 1,
    auth: true,
    execute: { code: "claude_auth_required" },
  },
];

function parsedFor(stdout: string): Record<string, unknown> | null {
  return parseClaudeStreamJson(stdout).resultJson ?? parseJson(stdout);
}

function detectorInput(c: Case) {
  return {
    parsed: parsedFor(c.stdout),
    stdout: c.stdout,
    stderr: c.stderr ?? "",
  };
}

describe("claude_local auth classification detectors", () => {
  for (const c of cases) {
    if (c.auth !== undefined) {
      it(`${c.id} detectClaudeLoginRequired: ${c.title}`, () => {
        expect(detectClaudeLoginRequired(detectorInput(c)).requiresLogin).toBe(c.auth);
      });
    }
    if (c.transient !== undefined) {
      it(`${c.id} isClaudeTransientUpstreamError: ${c.title}`, () => {
        expect(isClaudeTransientUpstreamError(detectorInput(c))).toBe(c.transient);
      });
    }
    if (c.quota !== undefined) {
      it(`${c.id} isClaudeProviderQuotaError: ${c.title}`, () => {
        expect(isClaudeProviderQuotaError(detectorInput(c))).toBe(c.quota);
      });
    }
  }
});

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
  };
}

describe("claude_local auth classification execute errorCode", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  for (const c of cases) {
    it(`${c.id} execute: ${c.title}`, async () => {
      const proc = {
        exitCode: c.exitCode === undefined ? 1 : c.exitCode,
        signal: c.signal ?? null,
        timedOut: false,
        stdout: c.stdout,
        stderr: c.stderr ?? "",
        pid: 321,
        startedAt: new Date().toISOString(),
        terminalResultCleanup: c.cleanup ? CLEANUP : null,
      };
      runAdapterExecutionTargetProcess.mockImplementation(
        async (_runId: string, _target: unknown, _command: string, args: string[]) =>
          args.includes("--version") ? { ...proc, exitCode: 0, stdout: "2.1.284 (Claude Code)", stderr: "" } : proc,
      );

      const outcome = await execute(buildContext() as never);

      if ("code" in c.execute) {
        expect(outcome.errorCode ?? null).toBe(c.execute.code);
      } else {
        expect(outcome.errorCode ?? null).not.toBe("claude_auth_required");
      }
    });
  }

  it("uses managed Boundless billing identity for CLI checkpoints and final results", async () => {
    const stdout = jsonl(
      init,
      result({
        subtype: "success",
        is_error: false,
        result: "Done.",
        usage: { input_tokens: 120, output_tokens: 30, cache_read_input_tokens: 0 },
      }),
    );
    const onUsage = vi.fn(async () => {});
    runAdapterExecutionTargetProcess.mockImplementation(
      async (_runId: string, _target: unknown, _command: string, args: string[], opts: { onLog?: (stream: "stdout" | "stderr", chunk: string) => Promise<void> }) => {
        if (args.includes("--version")) {
          return { exitCode: 0, signal: null, timedOut: false, stdout: "2.1.284 (Claude Code)", stderr: "", pid: 321, startedAt: new Date().toISOString() };
        }
        await opts.onLog?.("stdout", stdout);
        return { exitCode: 0, signal: null, timedOut: false, stdout, stderr: "", pid: 321, startedAt: new Date().toISOString() };
      },
    );

    const ctx = buildContext();
    const outcome = await execute({
      ...ctx,
      onUsage,
      config: {
        engine: "cli",
        model: "deepseek/deepseek-v4.1-flash-1017",
        env: {
          ANTHROPIC_BASE_URL: "https://api.inference.boundless.network",
          ANTHROPIC_AUTH_TOKEN: "sk-boundless-fixture",
        },
        managedAiConnection: { provider: "openai", method: "api_key" },
        managedAiRouting: { kind: "boundless", protocol: "chat", auth: "bearer", region: "us" },
      },
    } as never);

    expect(outcome.provider).toBe("boundless");
    expect(outcome.biller).toBe("boundless");
    expect(outcome.billingType).toBe("metered_api");
    expect(onUsage).toHaveBeenCalledWith(expect.objectContaining({
      provider: "boundless",
      biller: "boundless",
      billingType: "metered_api",
    }));
  });
});

const NIM_400_DEGRADED = `API Error: 400 {"error":{"message":"litellm.BadRequestError: Nvidia_nimException - Error code: 400 - {'status': 400, 'title': 'Bad Request', 'detail': "Function id '948fe171-ce7a-4332-8bc0-5e14e90259f9': DEGRADED function cannot be invoked"}"}}`;
const NIM_429 =
  "API Error: 429 {\"error\":{\"message\":\"litellm.RateLimitError: RateLimitError: Nvidia_nimException - Error code: 429 - {'status': 429, 'title': 'Too Many Requests'}\"}}";
const ROUTER_COOLDOWN_429 =
  "API Error: 429 {\"error\":{\"message\":\"litellm.RouterRateLimitError: No deployments available for selected model, Try again in 150 seconds. All deployments for selected model are in cooldown. Passed model=soatrix-reasoning. pre-call-checks=False, cooldown_list=['906e7a03-be43-4fbb-8aac-3211bfe4b9ef', '32d81b5b-8735-4ea2-be7b-053e2a719dc1']\"}}";

describe("claude_local rate limit provider failure evidence", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  async function runCase(c: Pick<Case, "stdout" | "stderr" | "exitCode" | "signal">) {
    const proc = {
      exitCode: c.exitCode === undefined ? 1 : c.exitCode,
      signal: c.signal ?? null,
      timedOut: false,
      stdout: c.stdout,
      stderr: c.stderr ?? "",
      pid: 321,
      startedAt: new Date().toISOString(),
      terminalResultCleanup: null,
    };
    runAdapterExecutionTargetProcess.mockImplementation(
      async (_runId: string, _target: unknown, _command: string, args: string[]) =>
        args.includes("--version") ? { ...proc, exitCode: 0, stdout: "2.1.284 (Claude Code)", stderr: "" } : proc,
    );
    return execute(buildContext() as never);
  }

  it("records a typed rate-limit provider failure for a proxied 429 failure", async () => {
    const startedAt = Date.now();
    const outcome = await runCase({ stdout: jsonl(init, failure(NIM_429, 429)) });
    expect(outcome.errorCode).toBe("claude_transient_upstream");
    const resultJson = outcome.resultJson as Record<string, unknown>;
    const providerFailure = resultJson.providerFailure;
    expect(providerFailure).toMatchObject({
      schema: "paperclip.provider-failure.v1",
      provider: "anthropic",
      phase: "turn",
      category: "rate_limit",
      httpStatus: 429,
      retryability: "transient",
    });
    // A windowless NIM 429 is the gateway passing through saturation: the
    // retry waits the router's own saturation window instead of re-parking on
    // the bounded schedule that keeps the per-minute gateway windows full.
    expect(resultJson.retryNotBefore).toBe(resultJson.transientRetryNotBefore);
    const retryNotBefore = Date.parse(resultJson.transientRetryNotBefore as string);
    expect(retryNotBefore).toBeGreaterThanOrEqual(startedAt + 155 * 1000);
    expect(retryNotBefore).toBeLessThanOrEqual(Date.now() + 165 * 1000);
    expect(Date.parse((providerFailure as { retryAt: string }).retryAt)).toBe(retryNotBefore);
  });

  it("records a typed rate-limit provider failure for a proxied 400 degraded NIM failure", async () => {
    const startedAt = Date.now();
    const outcome = await runCase({ stdout: jsonl(init, failure(NIM_400_DEGRADED, 400)) });
    expect(outcome.errorCode).toBe("claude_transient_upstream");
    const resultJson = outcome.resultJson as Record<string, unknown>;
    const providerFailure = resultJson.providerFailure;
    expect(providerFailure).toMatchObject({
      schema: "paperclip.provider-failure.v1",
      provider: "anthropic",
      phase: "turn",
      category: "rate_limit",
      httpStatus: 400,
      retryability: "unknown",
    });
    // The degraded function reports no reset, so the transient retry waits the
    // outage cooldown instead of re-invoking the dead function on the bounded
    // schedule. The typed refusal stays unreset ("unknown"): only the run's
    // own retry contract carries the wait.
    expect(resultJson.retryNotBefore).toBe(resultJson.transientRetryNotBefore);
    const retryNotBefore = Date.parse(resultJson.transientRetryNotBefore as string);
    expect(retryNotBefore).toBeGreaterThanOrEqual(startedAt + 55 * 60_000);
    expect(retryNotBefore).toBeLessThanOrEqual(Date.now() + 65 * 60_000);
  });

  it("retries bare router cooldowns on both CLI paths instead of blocking configuration", async () => {
    const message = "No deployments available for selected model, Try again in 150 seconds. "
      + "All deployments for selected model are in cooldown.";
    for (const proc of [
      { stdout: jsonl(init, failure(message)) },
      { stdout: "", stderr: message },
      { stdout: jsonl(init, failure("Model not found", 429)) },
      { stdout: jsonl(init, failure("Model not found. " + message)) },
    ]) {
      const start = Date.now();
      const outcome = await runCase(proc);
      expect(outcome.errorCode).toBe("claude_transient_upstream");
      const data = outcome.resultJson as Record<string, unknown>;
      expect(data.errorFamily).toBe("transient_upstream");
      expect(data.providerFailure).toMatchObject({
        category: "rate_limit",
        retryability: "transient",
        retryAt: data.retryNotBefore,
      });
      const retry = Date.parse(data.retryNotBefore as string);
      expect(retry).toBeGreaterThanOrEqual(start + 160_000);
      expect(retry).toBeLessThanOrEqual(Date.now() + 160_000);
    }
  });

  it("keeps an actual 404 on the configuration path", async () => {
    const outcome = await runCase({ stdout: jsonl(init, failure("Model not found", 404)) });
    expect(outcome.errorCode).toBe("model_not_found");
    expect((outcome.resultJson as Record<string, unknown>).providerFailure).toBeUndefined();
  });

  it("reports the router's stated retry window for an all-deployments-cooling-down refusal", async () => {
    const startedAt = Date.now();
    const outcome = await runCase({ stdout: jsonl(init, failure(ROUTER_COOLDOWN_429, 429)) });
    expect(outcome.errorCode).toBe("claude_transient_upstream");
    const resultJson = outcome.resultJson as Record<string, unknown>;
    const providerFailure = resultJson.providerFailure;
    // The router stated when its soonest deployment cooldown expires, so the
    // typed refusal reports that reset instead of staying unreset.
    expect(providerFailure).toMatchObject({
      schema: "paperclip.provider-failure.v1",
      provider: "anthropic",
      phase: "turn",
      category: "rate_limit",
      httpStatus: 429,
      retryability: "transient",
    });
    // The run's own retry honors the stated window instead of the bounded
    // schedule that re-parks on a cooling router.
    expect(resultJson.retryNotBefore).toBe(resultJson.transientRetryNotBefore);
    const retryNotBefore = Date.parse(resultJson.transientRetryNotBefore as string);
    expect(retryNotBefore).toBeGreaterThanOrEqual(startedAt + 155 * 1000);
    expect(retryNotBefore).toBeLessThanOrEqual(Date.now() + 165 * 1000);
    expect(Date.parse((providerFailure as { retryAt: string }).retryAt)).toBe(retryNotBefore);
  });

  it("records no rate-limit provider failure for a 503 overload", async () => {
    const outcome = await runCase({ stdout: jsonl(init, failure("API Error: 503 Service Unavailable", 503)) });
    expect(outcome.errorCode).toBe("claude_transient_upstream");
    expect((outcome.resultJson as Record<string, unknown>).providerFailure).toBeUndefined();
  });

  it("records no rate-limit provider failure for quota wording", async () => {
    const outcome = await runCase({ stdout: jsonl(init, failure("Claude usage limit reached. Your limit will reset at 5pm.")) });
    expect(outcome.errorCode).toBe("provider_quota");
    expect((outcome.resultJson as Record<string, unknown>).providerFailure).toBeUndefined();
  });

  it("records no rate-limit provider failure when a successful run's tool output mentions 429", async () => {
    const outcome = await runCase({ stdout: jsonl(init, ...QUOTA_NOISY_TOOLS, success()), exitCode: 0 });
    expect(outcome.errorCode ?? null).toBeNull();
    expect((outcome.resultJson as Record<string, unknown>).providerFailure).toBeUndefined();
  });

  it("redacts token-shaped strings from the typed rate-limit message", async () => {
    const outcome = await runCase({
      stdout: jsonl(init, failure("API Error: 429 sk-ant-secretvalue12345 rejected, too many requests")),
    });
    const providerFailure = (outcome.resultJson as Record<string, unknown>).providerFailure as { message: string };
    expect(providerFailure.message).not.toContain("sk-ant-secretvalue12345");
    expect(providerFailure.message).toContain("[REDACTED]");
  });
});
