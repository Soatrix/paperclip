import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AcpRuntimeEvent } from "acpx/runtime";
import { expect, it, vi } from "vitest";

import { startRunnerToolBridge } from "../runner-tool-bridge.js";
import { openQualifiedAcpxRuntime } from "./acpx-runtime-adapter.js";
import { CLAUDE_TOOL_USE_META_KEY, ClaudeToolUseAdmission } from "./claude-tool-use-admission.js";
import type { ClaudeProviderTurnResult } from "./claude-provider-turns.js";
import type { VerifiedAcpxCommandLease } from "./installation-integrity.js";
import { resolveQualifiedAcpxProfile } from "./qualified-profiles.js";
import type { AcpxRuntimePortOpenOptions } from "./runtime-host.js";
import { acpxProviderFailure, type AcpxTerminalSessionFailure } from "./provider-failure.js";

type Block = { type: string; text?: string; tool_use_id?: string };
type Message = { role: string; content: string | Block[] };

const textOf = (content: string | Block[] | undefined): string => typeof content === "string" ? content
  : (content ?? []).map(block => block.text ?? "").join("\n");

const gatewayProbeName = "mcp__paperclip__probe";
const failureToolUseId = "toolu_01GatewayProbe";

function gatewayFailureRequest(messages: Message[], tools: Array<{ name: string }>) {
  const last = messages.at(-1)?.content;
  const results = Array.isArray(last) ? last.filter(block => block.type === "tool_result") : [];
  const hasProbeResult = results.some(block => block.tool_use_id === failureToolUseId);
  const failurePrompt = messages.some(message => message.role === "user" &&
    /GATEWAY-FAILURE-TURN/.test(textOf(message.content)));
  const offersProbe = tools.some(tool => tool.name === gatewayProbeName);
  // Auxiliary requests may copy the prompt and even its history. A primary
  // execution request advertises the probe, or carries its exact tool result.
  return { failurePrompt, hasProbeResult, primary: hasProbeResult || (failurePrompt && offersProbe) };
}

it("isolates gateway faults from auxiliary Claude requests", () => {
  const prompt: Message = { role: "user", content: "GATEWAY-FAILURE-TURN: call the probe tool once." };
  const probe = [{ name: gatewayProbeName }];
  expect(gatewayFailureRequest([prompt], []).primary).toBe(false);
  expect(gatewayFailureRequest([prompt], [{ name: "Other" }]).primary).toBe(false);
  expect(gatewayFailureRequest([prompt], probe).primary).toBe(true);
  expect(gatewayFailureRequest([prompt, { role: "assistant", content: "auxiliary" }], []).primary).toBe(false);
  expect(gatewayFailureRequest([{ role: "user", content: [{ type: "tool_result", tool_use_id: failureToolUseId }] }], []))
    .toMatchObject({ primary: true, hasProbeResult: true });
  expect(gatewayFailureRequest([{ role: "user", content: [{ type: "tool_result", tool_use_id: "other-tool" }] }], []))
    .toMatchObject({ primary: false, hasProbeResult: false });
});

it.each(["normal", "transient-429", "sustained-429", "stream-loss"] as const)(
  "qualifies the real Claude ACP gateway path (%s)", async (scenario) => {
  const throttle = scenario === "transient-429";
  const failureScenario = scenario === "sustained-429" || scenario === "stream-loss";
  const root = await mkdtemp(join(tmpdir(), "claude-provider-turn-"));
  const home = join(root, "home"), cwd = join(root, "workspace"), config = join(home, ".claude");
  await Promise.all([mkdir(config, { recursive: true }), mkdir(cwd)]);
  let sequence = 0;
  let cycleToolUseId = "";
  let initialPromptAttempts = 0;
  let backgroundToolResponses = 0;
  // Keep diagnostics bounded and limited to the synthetic request shape. In
  // particular, do not print headers, messages, credentials or tool arguments.
  const requestShapes: Array<Record<string, unknown>> = [];
  let messageRequests = 0;
  const fixtureEvidence = () => JSON.stringify({ messageRequests, initialPromptAttempts,
    backgroundToolResponses, throttledResponses, failureRequests, droppedStreams,
    toolResultRequests, prematureReplayRequests, admittedTools: dispatched.length, requestShapes });
  let throttledResponses = 0;
  let failureRequests = 0;
  let droppedStreams = 0;
  let toolResultRequests = 0;
  let prematureReplayRequests = 0;
  let failureToolSent = false;
  // A generous ceiling catches a runaway SDK retry loop without depending on
  // the pinned SDK's precise retry count or jitter.
  const maxFailureRequests = 16;
  const api = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    if (request.method === "GET") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ data: [], has_more: false }));
      return;
    }
    if (request.url?.includes("count_tokens")) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ input_tokens: 1 }));
      return;
    }
    const body = JSON.parse(raw || "{}") as { model?: string; stream?: boolean; messages?: Message[]; tools?: Array<{ name: string }> };
    const model = body.model ?? "claude-sonnet-5";
    const conversation = (body.messages ?? []).filter(message => message.role === "user" || message.role === "assistant");
    const last = conversation.at(-1)?.content;
    const results = Array.isArray(last) ? last.filter(block => block.type === "tool_result") : [];
    // The real Claude CLI also sends auxiliary requests containing the prompt
    // (for example a tool-free request). Only a Bash-capable primary request
    // can start the background shell, as in the existing background fixture.
    const offersBash = (body.tools ?? []).some(tool => tool.name === "Bash");
    const offersProbe = (body.tools ?? []).some(tool => tool.name === gatewayProbeName);
    const backgroundPrompt = /BACKGROUND-TURN/.test(textOf(last));
    const backgroundStart = offersBash && results.length === 0 && backgroundPrompt
      && !/<task-notification>/.test(textOf(last));
    const failure = gatewayFailureRequest(conversation, body.tools ?? []);
    messageRequests++;
    if (requestShapes.length < 32) requestShapes.push({
      stream: body.stream === true, offersBash, offersProbe, backgroundPrompt,
      backgroundStart, failurePrompt: failure.failurePrompt, failurePrimary: failure.primary, toolResults: results.length,
      failureToolResult: failure.hasProbeResult,
    });
    if (failureScenario && failure.primary) {
      failureRequests++;
      if (failure.hasProbeResult) toolResultRequests++;
      if (failureRequests > maxFailureRequests) {
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "Fixture retry ceiling exceeded" } }));
        return;
      }
      if (scenario === "sustained-429") {
        throttledResponses++;
        response.writeHead(429, { "content-type": "application/json", "retry-after": "1" });
        response.end(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "Local fixture capacity exhausted" } }));
        return;
      }
      // Never mistake a second pre-tool prompt for post-tool stream loss.
      // A real repeat of that primary prompt is a failed qualification, even
      // if the SDK later settles. Auxiliary requests are excluded above.
      if (failureToolSent && !failure.hasProbeResult) {
        prematureReplayRequests++;
        response.writeHead(400, { "content-type": "application/json" });
        response.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "Fixture received a repeated pre-tool prompt" } }));
        return;
      }
      // Do not allow the SDK's non-streaming fallback to manufacture a success.
      if (body.stream !== true) {
        response.writeHead(503, { "content-type": "application/json" });
        response.end(JSON.stringify({ type: "error", error: { type: "overloaded_error", message: "Local fixture stream unavailable" } }));
        return;
      }
      if (failureToolSent && failure.hasProbeResult) {
        droppedStreams++;
        const partial = [
          { type: "message_start", message: { id: `msg_lost_${droppedStreams}`, type: "message", role: "assistant", model,
            content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 7, output_tokens: 0 } } },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Unsettled fixture response" } },
        ];
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.flushHeaders();
        // Deliver an incomplete SSE message, then drop the socket without
        // content_block_stop, message_delta or message_stop.
        response.write(partial.map(frame => `event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`).join(""),
          () => { setTimeout(() => response.destroy(), 25); });
        return;
      }
    }
    if (body.stream !== true) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ id: "msg_fixture", type: "message", role: "assistant", model,
        content: [{ type: "text", text: "OK" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }));
      return;
    }
    // Model the FCC/NIM gateway returning a transient limit before the
    // provider starts streaming. No tool or provider turn is admitted yet.
    if (backgroundStart) {
      initialPromptAttempts++;
      if (throttle && initialPromptAttempts === 1) {
        throttledResponses++;
        response.writeHead(429, { "content-type": "application/json", "retry-after": "1" });
        response.end(JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "Local fixture capacity exhausted" } }));
        return;
      }
    }
    const frames: Array<Record<string, unknown>> = [{ type: "message_start", message: { id: `msg_${++sequence}`, type: "message",
      role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 7, output_tokens: 0 } } }];
    const text = (value: string) => frames.push({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: value } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 3 } });
    const tool = (id: string, name: string, input: Record<string, unknown>) => frames.push(
      { type: "content_block_start", index: 0, content_block: { type: "tool_use", id, name, input: {} } },
      { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(input) } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 3 } });
    if (scenario === "stream-loss" && failure.primary && offersProbe && !failure.hasProbeResult && !failureToolSent) {
      failureToolSent = true;
      tool(failureToolUseId, "mcp__paperclip__probe", { tag: "before-stream-loss" });
    } else if (results.length > 0) {
      text("Done.");
    } else if (offersProbe && /<task-notification>/.test(textOf(last))) {
      cycleToolUseId = `toolu_01Cycle${sequence}`;
      tool(cycleToolUseId, "mcp__paperclip__probe", { tag: "finished" });
    } else if (backgroundStart) {
      backgroundToolResponses++;
      tool(`toolu_01Background${sequence}`, "Bash", { command: "sleep 3; echo background-done", description: "background sleep", run_in_background: true });
    } else {
      text("Nothing to run.");
    }
    frames.push({ type: "message_stop" });
    response.writeHead(200, { "content-type": "text/event-stream" });
    for (const frame of frames) response.write(`event: ${frame.type}\ndata: ${JSON.stringify(frame)}\n\n`);
    response.end();
  });
  await new Promise<void>(resolve => api.listen(0, "127.0.0.1", resolve));
  const address = api.address() as { port: number };

  const admission = new ClaudeToolUseAdmission();
  let activeTurn = "";
  const dispatched: Array<{ turn: string; callId: string; tag: unknown }> = [];
  const bridge = await startRunnerToolBridge({
    tools: [{ name: "probe", description: "Local stand-in for paperclip_finish.", inputSchema: { type: "object", properties: { tag: { type: "string" } } } }],
    preserveToolNames: true,
    providerToolUseIdMetaKey: CLAUDE_TOOL_USE_META_KEY,
    timeoutMs: null,
    handler: async call => {
      const turn = activeTurn;
      const callId = await admission.admit(turn, call.providerToolUseId, call.signal);
      dispatched.push({ turn, callId, tag: (call.arguments as { tag?: unknown }).tag });
      return { ok: true };
    },
  });
  const entry = createRequire(import.meta.url).resolve("@agentclientprotocol/claude-agent-acp/dist/index.js");
  const command: VerifiedAcpxCommandLease = {
    spawn: (args, input) => spawn(process.execPath, [entry, ...(args ?? [])], { ...input, detached: true, stdio: ["pipe", "pipe", "pipe"] }),
    close: async () => undefined,
  };
  const options: AcpxRuntimePortOpenOptions = {
    command,
    profile: resolveQualifiedAcpxProfile("claude", "claude-sonnet-5"),
    cwd,
    stateDirectory: join(root, "state"),
    providerSessionKey: "claude-provider-turn",
    permissionMode: "approve-all",
    permissionPolicy: { autoApprove: ["read", "write", "execute", "other"], defaultAction: "approve" },
    launchEnvironment: { HOME: home, CLAUDE_CONFIG_DIR: config, PATH: "/usr/bin:/bin", TMPDIR: root,
      ANTHROPIC_API_KEY: "local-fixture-only", ANTHROPIC_BASE_URL: `http://127.0.0.1:${address.port}`,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1", ENABLE_TOOL_SEARCH: "false" },
    credentialFenceFds: [42, 43] as const,
    activateCredentialFenceOwner: async () => undefined,
    systemInstructions: "Use Paperclip tools.",
    mcpServers: [{ name: "paperclip", url: bridge.url, bearerToken: bridge.secret, runnerOwned: true }],
    retainFailedAdmissionCleanup: vi.fn(),
  } as AcpxRuntimePortOpenOptions;
  const adopted: Array<{ requestId: string; events: AcpRuntimeEvent[]; result: Promise<ClaudeProviderTurnResult> }> = [];
  const replay = (id: number, toolUseId: string, tag: string) => fetch(bridge.url, { method: "POST",
    headers: { Authorization: `Bearer ${bridge.secret}`, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call",
      params: { name: "probe", arguments: { tag }, _meta: { [CLAUDE_TOOL_USE_META_KEY]: toolUseId } } }) })
    .then(response => response.json() as Promise<{ result: { isError?: boolean; content: Array<{ text: string }> } }>);
  let port: Awaited<ReturnType<typeof openQualifiedAcpxRuntime>> | undefined;
  try {
    port = await openQualifiedAcpxRuntime(options, {
      awaitProviderOwnership: async () => undefined,
      awaitProviderExit: child => new Promise<void>(resolve => child.once("exit", () => resolve())),
    });
    const cycles = port.providerCycles!()!;
    void (async () => {
      for (let item = await cycles.next(); item !== null; item = await cycles.next()) {
        if (item.type !== "started") continue;
        const requestId = item.requestId;
        activeTurn = requestId;
        admission.beginTurn(requestId);
        cycles.adopt({ onPermissionRequest: async () => ({ outcome: "allow_once" }), busy: () => false });
        const events: AcpRuntimeEvent[] = [];
        let settle!: (result: ClaudeProviderTurnResult) => void;
        adopted.push({ requestId, events, result: new Promise((resolve) => { settle = resolve; }) });
        let next = await cycles.next();
        for (; next?.type === "event"; next = await cycles.next()) {
          events.push(next.event);
          admission.observe(requestId, next.event);
        }
        admission.endTurn(requestId);
        settle(next?.type === "ended" ? next.result : { status: "failed", error: { code: "closed", message: "closed", retryable: false } });
      }
    })();
    activeTurn = "turn-1";
    admission.beginTurn("turn-1");
    let sessionFailure: AcpxTerminalSessionFailure | undefined;
    const turn = port.startTurn({ text: failureScenario ? "GATEWAY-FAILURE-TURN: call the probe tool once."
      : "BACKGROUND-TURN: start the command in the background.", requestId: "turn-1",
      onPermissionRequest: async () => ({ outcome: "allow_once" }),
      onTerminalSessionFailure: failure => { sessionFailure = failure; },
    });
    if (failureScenario) {
      const drain = async () => { for await (const event of turn.events) admission.observe("turn-1", event); };
      // A lost transport may reject rather than yield a provider terminal. In
      // either case the actual result must never claim success.
      // Fail before Vitest abandons the still-running test, so the finally
      // block gets a chance to retire the runtime and release loopback sockets.
      // This deadline is a test failure, never a substitute terminal receipt.
      let deadline: ReturnType<typeof setTimeout> | undefined;
      const observed = Promise.allSettled([drain(), turn.result] as const);
      const [events, terminal] = await Promise.race([observed, new Promise<never>((_, reject) => {
        deadline = setTimeout(() => reject(new Error("Gateway terminal was not observed within 90s: " + fixtureEvidence())), 90_000);
      })]).finally(() => { if (deadline) clearTimeout(deadline); });
      admission.endTurn("turn-1");
      expect(failureRequests).toBeGreaterThan(1);
      expect(failureRequests).toBeLessThanOrEqual(maxFailureRequests);
      expect(messageRequests, fixtureEvidence()).toBeLessThanOrEqual(32);
      expect(prematureReplayRequests, fixtureEvidence()).toBe(0);
      if (terminal.status === "fulfilled") expect(terminal.value.status).toBe("failed");
      if (scenario === "sustained-429") {
        expect(throttledResponses).toBe(failureRequests);
        expect(droppedStreams).toBe(0);
        expect(dispatched).toEqual([]);
        // Persistent 429 is a provider refusal, not merely a local transport
        // failure. The typed terminal boundary must preserve that distinction.
        expect(terminal.status).toBe("fulfilled");
        if (terminal.status === "fulfilled" && terminal.value.status === "failed") {
          const classified = acpxProviderFailure(terminal.value.error, "claude", "turn", {}, true, sessionFailure);
          // Closed synthetic diagnostics help distinguish missing terminal
          // metadata from a classification failure without dumping provider prose.
          expect(classified, JSON.stringify({ hasSessionFailure: Boolean(sessionFailure),
            terminalCategory: sessionFailure?.category, recoveryActions: sessionFailure?.actions,
            classifiedCategory: classified?.category, httpStatus: classified?.httpStatus }))
            .toMatchObject({ category: "rate_limit" });
        }
        expect(events.status).toBe("fulfilled");
      } else {
        expect(failureToolSent).toBe(true);
        expect(toolResultRequests).toBeGreaterThan(0);
        expect(droppedStreams).toBeGreaterThan(0);
        expect(dispatched).toEqual([{ turn: "turn-1", callId: `tool-use:${failureToolUseId}`, tag: "before-stream-loss" }]);
        const conflicting = await replay(902, failureToolUseId, "replayed");
        expect(conflicting.result.isError).toBe(true);
        expect(dispatched).toHaveLength(1);
      }
      expect(adopted).toHaveLength(0);
      expect(port.backgroundTaskState?.()).toBeNull();
      return;
    }
    for await (const event of turn.events) admission.observe("turn-1", event);
    expect(await turn.result).toMatchObject({ status: "completed" });
    expect(throttledResponses).toBe(throttle ? 1 : 0);
    expect(initialPromptAttempts, fixtureEvidence()).toBe(throttle ? 2 : 1);
    expect(backgroundToolResponses, fixtureEvidence()).toBe(1);
    admission.endTurn("turn-1");
    expect(port.backgroundTaskState?.()).toEqual({ live: 1 });

    await vi.waitFor(() => expect(adopted).toHaveLength(1), { timeout: 20_000, interval: 50 });
    const [cycle] = adopted;
    const result = await cycle!.result;
    expect(cycle!.requestId).toMatch(/^provider-/);
    expect(result).toMatchObject({ status: "completed", stopReason: "end_turn",
      usage: { tag: "usage_update", text: "terminal prompt usage", breakdown: { inputTokens: expect.any(Number), outputTokens: expect.any(Number) } } });
    expect(cycle!.events.some(event => event.type === "tool_call" && event.toolCallId === cycleToolUseId)).toBe(true);
    expect(dispatched).toEqual([{ turn: cycle!.requestId, callId: `tool-use:${cycleToolUseId}`, tag: "finished" }]);
    expect(port.backgroundTaskState?.()).toBeNull();

    const conflicting = await replay(901, cycleToolUseId, "replayed");
    expect(conflicting.result.isError).toBe(true);
    await expect(admission.admit(cycle!.requestId, cycleToolUseId, new AbortController().signal))
      .rejects.toThrow("not bound to the active turn");
    expect(dispatched).toHaveLength(1);
  } catch (error) {
    console.error("Claude gateway fixture evidence", scenario, fixtureEvidence());
    throw error;
  } finally {
    admission.endTurn("turn-1");
    try { await port?.close({ reason: "provider-started turn verified" }); }
    finally {
      await bridge.close();
      api.closeAllConnections();
      await new Promise<void>(resolve => api.close(() => resolve()));
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  }
}, 120_000);
