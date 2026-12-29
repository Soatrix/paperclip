import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { it } from "vitest";
import { runDiagnostics } from "./run-diagnostics.js";
import type { ApiDispatch } from "./contracts.js";

const companyId = randomUUID();
const runId = randomUUID();
const taskId = randomUUID();
const run = { companyId, id: runId, issueId: taskId, status: "failed", errorCode: "model_not_found",
  startedAt: "2026-01-02T00:00:00Z", finishedAt: "2026-01-02T00:01:00Z", error: "private",
  usageJson: { inputTokens: 15, secret: "private" }, contextSnapshot: { token: "private" } };

async function call(name: string, args: Record<string, unknown>, api: ApiDispatch) {
  const tool = runDiagnostics.find(t => t.name === name)!;
  assert.ok(!tool.write && !tool.configure);
  const principal = { grant: { companyId } } as Parameters<ApiDispatch>[0];
  return tool.run(principal, tool.schema.parse({ companyId, ...args }), api, "");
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
    assert.equal(path, "/heartbeat-runs/" + runId + "/events?afterSeq=2&limit=1");
    return [{ companyId, runId, seq: 3, eventType: "private", message: "private", payload: { key: "private" } }];
  });
  assert.equal(page.nextAfterSeq, 3);
  assert.deepEqual(page.events, [{ seq: 3, eventType: "other", createdAt: null }]);
  assert.doesNotMatch(JSON.stringify(page), /private/);
  assert.match(JSON.stringify(page.run), /"durationMs":60000/);
  assert.match(JSON.stringify(page.run), /"inputTokens":15/);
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
