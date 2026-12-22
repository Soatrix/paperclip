import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import request from "supertest";
import { and, eq, ne } from "drizzle-orm";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { activityLog, agentWakeupRequests, agents, authUsers, heartbeatRuns, issueComments, issueRecoveryActions, issues } from "@paperclipai/db";
import { runningProcesses } from "../adapters/index.js";
import { AGENT_INTERRUPT_COOLDOWN_MS } from "../services/agent-comment-interrupt.js";
import { getEmbeddedPostgresTestSupport } from "./helpers/embedded-postgres.js";
import { createIssueQueuedCommentsHarness, type QueuedCommentsDb } from "./helpers/issue-queued-comments-harness.js";

const support = await getEmbeddedPostgresTestSupport();
const describeEmbeddedPostgres = support.supported ? describe : describe.skip;

describeEmbeddedPostgres("agent comment interrupt", () => {
  const h = createIssueQueuedCommentsHarness("paperclip-agent-interrupt-");
  let db!: QueuedCommentsDb;
  beforeAll(() => { db = h.db; });

  /** An assignee running on its task, and another agent running on its own task. */
  async function seed(options: { queued?: boolean; runtime?: "legacy" | "native" } = {}) {
    await db.insert(authUsers).values({ id: "queue-owner", name: "Owner", email: "owner@example.test",
      emailVerified: true, createdAt: new Date(), updatedAt: new Date() }).onConflictDoNothing();
    const target = await h.seedQueue();
    const runtime = options.runtime ?? "legacy";
    if (!options.queued) await db.delete(agentWakeupRequests).where(eq(agentWakeupRequests.id, target.wakeId));
    await db.update(agents).set({ adapterType: runtime === "legacy" ? "claude_local" : "paperclip_runner",
      runtimeConfig: { heartbeat: { maxConcurrentRuns: 1 } } }).where(eq(agents.id, target.agentId));
    await db.update(heartbeatRuns).set({ runtimeMode: runtime, responsibleUserId: "queue-owner" }).where(eq(heartbeatRuns.id, target.runId));
    await db.update(issues).set({ responsibleUserId: "queue-owner" }).where(eq(issues.id, target.issueId));
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
    h.testProcesses.set(target.runId, child);
    runningProcesses.set(target.runId, { child, graceSec: 1, processGroupId: null });
    // Keep the successor queued: this test must never launch a provider.
    await db.insert(heartbeatRuns).values({ companyId: target.companyId, agentId: target.agentId,
      status: "running", contextSnapshot: { issueId: randomUUID() } });

    const actorAgentId = randomUUID();
    const actorRunId = randomUUID();
    const actorIssueId = randomUUID();
    await db.insert(agents).values({ id: actorAgentId, companyId: target.companyId, name: "Lead", role: "engineer",
      status: "running", adapterType: "claude_local", adapterConfig: {}, runtimeConfig: {}, permissions: {} });
    await db.insert(heartbeatRuns).values({ id: actorRunId, companyId: target.companyId, agentId: actorAgentId,
      status: "running", runtimeMode: "legacy", responsibleUserId: "queue-owner", contextSnapshot: { issueId: actorIssueId } });
    await db.insert(issues).values({ id: actorIssueId, companyId: target.companyId, identifier: "QUE-2", title: "Lead work",
      status: "in_progress", priority: "medium", assigneeAgentId: actorAgentId, executionRunId: actorRunId, responsibleUserId: "queue-owner" });
    const client = h.app(target.companyId, "queue-owner", { agentId: actorAgentId, runId: actorRunId });
    const post = (body: Record<string, unknown>) => request(client).post(`/api/issues/${target.issueId}/comments`).send(body);
    const runStatus = async () => (await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, target.runId)))[0]!;
    const successors = () => db.select().from(heartbeatRuns).where(and(
      eq(heartbeatRuns.agentId, target.agentId), eq(heartbeatRuns.status, "queued"), ne(heartbeatRuns.id, target.runId)));
    return { ...target, child, actorAgentId, actorRunId, post, runStatus, successors };
  }

  it("leaves the run alone and queues the comment when the agent does not ask to interrupt", async () => {
    const f = await seed();
    const res = await f.post({ body: "For later" });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).not.toHaveProperty("interrupt");
    await vi.waitFor(async () => expect(await db.select().from(agentWakeupRequests)
      .where(eq(agentWakeupRequests.status, "deferred_issue_execution"))).toHaveLength(1));
    expect((await f.runStatus()).status).toBe("running");
    expect(await f.successors()).toEqual([]);
  });

  it.each([false, true])("stops the run and continues with the comment (earlier queued messages=%s)", async (queued) => {
    const f = await seed({ queued });
    const res = await f.post({ body: "Stop: the requirement changed", interrupt: true });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.interrupt).toEqual({ interrupted: true, runId: f.runId });

    const stopped = await f.runStatus();
    expect(stopped).toMatchObject({ status: "cancelled", errorCode: "agent_interrupted" });
    expect(stopped.resultJson).toMatchObject({ interruptedByActorType: "agent", interruptedByActorId: f.actorAgentId,
      cancellation: { source: "queued_message", expected: true, initiator: { type: "agent", id: f.actorAgentId } } });
    await vi.waitFor(() => expect(f.child.exitCode !== null || f.child.signalCode !== null).toBe(true));

    const next = await f.successors();
    expect(next).toHaveLength(1);
    expect(next[0]!.contextSnapshot).toMatchObject({ issueId: f.issueId,
      wakeCommentIds: queued ? [...f.commentIds, res.body.id] : [res.body.id] });
    // The stop must not leave a hold that only a person can release.
    expect(await db.select().from(issueRecoveryActions).where(eq(issueRecoveryActions.sourceIssueId, f.issueId))).toEqual([]);
    const audit = await db.select().from(activityLog).where(eq(activityLog.action, "heartbeat.cancelled"));
    expect(audit).toEqual([expect.objectContaining({ actorType: "agent", actorId: f.actorAgentId, entityId: f.runId })]);
  });

  it("refuses a second agent interrupt during the cooldown without posting, then allows it", async () => {
    const f = await seed();
    const [earlier] = await db.insert(heartbeatRuns).values({ companyId: f.companyId, agentId: f.agentId, status: "cancelled",
      errorCode: "agent_interrupted", finishedAt: new Date(), contextSnapshot: { issueId: f.issueId } }).returning();
    const before = await db.select().from(issueComments);
    const refused = await f.post({ body: "Again", interrupt: true });
    expect(refused.status).toBe(409);
    expect(refused.body.details).toMatchObject({ code: "agent_interrupt_cooldown" });
    expect(await db.select().from(issueComments)).toHaveLength(before.length);
    expect((await f.runStatus()).status).toBe("running");

    await db.update(heartbeatRuns).set({ finishedAt: new Date(Date.now() - AGENT_INTERRUPT_COOLDOWN_MS - 1_000) })
      .where(eq(heartbeatRuns.id, earlier!.id));
    const allowed = await f.post({ body: "Again", interrupt: true });
    expect(allowed.body.interrupt, JSON.stringify(allowed.body)).toEqual({ interrupted: true, runId: f.runId });
  });

  it.each([
    ["a runtime only a user can continue", { runtime: "native" as const }, {}, "agent_interrupt_unsupported_runtime"],
    ["a run that is still starting", {}, { executionStage: "preparing" }, "agent_interrupt_run_starting"],
  ])("refuses %s", async (_name, options, runPatch, code) => {
    const f = await seed(options);
    if (Object.keys(runPatch).length) await db.update(heartbeatRuns).set(runPatch).where(eq(heartbeatRuns.id, f.runId));
    const res = await f.post({ body: "Stop", interrupt: true });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.details).toMatchObject({ code });
    expect((await f.runStatus()).status).toBe("running");
  });

  it("refuses an agent interrupting its own task", async () => {
    const f = await seed();
    const own = h.app(f.companyId, "queue-owner", { agentId: f.agentId, runId: f.runId });
    const res = await request(own).post(`/api/issues/${f.issueId}/comments`).send({ body: "Me", interrupt: true });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.details).toMatchObject({ code: "agent_interrupt_own_task" });
  });

  it("posts normally when nothing is running", async () => {
    const f = await seed();
    await db.update(heartbeatRuns).set({ status: "succeeded", finishedAt: new Date() }).where(eq(heartbeatRuns.id, f.runId));
    await db.update(issues).set({ executionRunId: null }).where(eq(issues.id, f.issueId));
    const res = await f.post({ body: "Go", interrupt: true });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.interrupt).toEqual({ interrupted: false, runId: null, reason: "no_running_run" });
    await vi.waitFor(async () => expect(await f.successors()).toHaveLength(1));
  });
});
