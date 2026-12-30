import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { it } from "vitest";
import { runDiagnostics } from "./run-diagnostics.js";
import { McpApiError, type ApiDispatch } from "./contracts.js";

const companyId = randomUUID();
const runId = randomUUID();
const taskId = randomUUID();
const agentId = randomUUID();
const run = { companyId, id: runId, issueId: taskId, agentId, status: "failed", errorCode: "model_not_found",
  startedAt: "2026-01-02T00:00:00Z", finishedAt: "2026-01-02T00:01:00Z", error: "private",
  usageJson: { inputTokens: 15, secret: "private" }, contextSnapshot: { token: "private" } };

async function call<T extends Record<string, unknown>>(name: string, args: Record<string, unknown>, api: ApiDispatch): Promise<T> {
  const tool = runDiagnostics.find(t => t.name === name)!;
  assert.ok(!tool.write && !tool.configure);
  const principal = { grant: { companyId } } as Parameters<ApiDispatch>[0];
  return tool.run(principal, tool.schema.parse({ companyId, ...args }), api, "") as unknown as T;
}

it("retains the page cursor when the page contains only hidden or unrelated runs", async () => {
  const page = await call("paperclip_list_runs", { taskId, offset: 2, limit: 2 }, async (_, method, path) => {
    assert.equal(method, "GET");
    if (path === "/issues/" + taskId) return { id: taskId, companyId };
    assert.equal(path, "/companies/" + companyId + "/heartbeat-runs?summary=true&limit=2&offset=2");
    return [{ ...run, redacted: true }, { ...run, issueId: randomUUID() }];
  });
  assert.deepEqual(page, { runs: [], nextOffset: 4 });
});

it("keeps only approved diagnostic fields and numeric usage", async () => {
  const page = await call("paperclip_read_run", { runId, afterSeq: 2, limit: 1 }, async (_, method, path) => {
    assert.equal(method, "GET");
    if (path === "/heartbeat-runs/" + runId) return run;
    if (path === "/agents/" + agentId + "/configuration") return { adapterConfig: { model: "soatrix-coding", env: {} } };
    assert.equal(path, "/heartbeat-runs/" + runId + "/events?afterSeq=2&limit=1");
    return [{ companyId, runId, seq: 3, eventType: "private", message: "private", payload: { key: "private" } }];
  });
  assert.equal(page.nextAfterSeq, 3);
  assert.deepEqual(page.events, [{ seq: 3, eventType: "other", createdAt: null }]);
  assert.doesNotMatch(JSON.stringify(page), /private/);
  assert.match(JSON.stringify(page.run), /"durationMs":60000/);
  assert.match(JSON.stringify(page.run), /"inputTokens":15/);
  assert.match(JSON.stringify(page.run), /"currentAgentModel":"soatrix-coding"/);
});

it("exposes no model when the agent configuration is not readable", async () => {
  const page = await call("paperclip_read_run", { runId, afterSeq: 0, limit: 1 }, async (_, method, path) => {
    assert.equal(method, "GET");
    if (path === "/heartbeat-runs/" + runId) return run;
    if (path === "/agents/" + agentId + "/configuration") throw new McpApiError(403);
    assert.equal(path, "/heartbeat-runs/" + runId + "/events?afterSeq=0&limit=1");
    return [];
  });
  assert.deepEqual(page.events, []);
  assert.match(JSON.stringify(page.run), /"currentAgentModel":null/);
});

it("looks up current configuration once per visible agent and separates it from run facts", async () => {
  let lookups = 0;
  const page = await call<{ runs: { taskId: string; currentAgentModel: string | null }[]; nextOffset: number | null }>("paperclip_list_runs", { taskId, offset: 0, limit: 5 }, async (_, method, path) => {
    assert.equal(method, "GET");
    if (path === "/issues/" + taskId) return { id: taskId, companyId };
    if (path === "/companies/" + companyId + "/heartbeat-runs?summary=true&limit=5&offset=0") {
      return [{ ...run, lastUsefulActionAt: run.startedAt }, { ...run, id: randomUUID() }, { ...run, issueId: randomUUID() }];
    }
    if (path === "/agents/" + agentId + "/configuration") { lookups++; return { adapterConfig: { model: "claude-sonnet" } }; }
    throw new Error("unexpected path: " + path);
  });
  assert.equal(page.runs.length, 2);
  assert.equal(lookups, 1);
  assert.equal("model" in page.runs[0], false);
  assert.match(JSON.stringify(page.runs[0]), /"lastUsefulActionAt":"2026-01-02T00:00:00.000Z"/);
  assert.equal(page.runs[0].taskId, taskId);
  assert.match(JSON.stringify(page.runs[0]), /"currentAgentModel":"claude-sonnet"/);
});

it("rejects mismatched scope and invalid parameters and propagates denied access", async () => {
  for (const bad of [{ ...run, companyId: randomUUID() }, { ...run, id: randomUUID() }, { ...run, redacted: true }]) {
    await assert.rejects(call("paperclip_read_run", { runId }, async () => bad), /404/);
  }
  await assert.rejects(call("paperclip_read_run", { runId }, async (_, __, path) =>
    path.endsWith(runId) ? run : [{ companyId, runId: randomUUID(), seq: 1 }]), /404/);
  await assert.rejects(call("paperclip_read_run", { runId }, async () => { throw new Error("denied"); }), /denied/);
  for (const args of [{ limit: 51 }, { afterSeq: -1 }, { includeRaw: true }]) {
    await assert.rejects(call("paperclip_read_run", { runId, ...args }, async () => run), { name: "ZodError" });
  }
});
