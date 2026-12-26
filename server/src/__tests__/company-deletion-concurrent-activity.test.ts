import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { activityLog, agents, companies, completionContracts, createDb, decisionQueues, heartbeatRunEvents, heartbeatRuns, inboxDismissals,
  issues, nativeRunResults, type Db } from "@paperclipai/db";
import { uniqueIssuePrefix } from "./helpers/issue-prefix.js";
import {
  getEmbeddedPostgresTestSupport,
  startEmbeddedPostgresTestDatabase,
} from "./helpers/embedded-postgres.js";

const hook = vi.hoisted(() => ({ duringDelete: null as null | (() => Promise<void>) }));

vi.mock("../services/scheduled-retry-cancellation-notifications.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../services/scheduled-retry-cancellation-notifications.js")>();
  return {
    ...original,
    notifyScheduledRetryCancellation: async (...args: Parameters<typeof original.notifyScheduledRetryCancellation>) => {
      const run = hook.duringDelete;
      hook.duringDelete = null;
      await run?.();
      return original.notifyScheduledRetryCancellation(...args);
    },
  };
});

const { deleteCompany } = await import("../services/company-deletion.ts");
const { RESTRICTING_TABLE_NAMES } = await import("../services/company-deletion-records.ts");
const { logActivity } = await import("../services/activity-log.ts");
const { agentExecutionStopBlocker } = await import("../services/agent-execution-stop.ts");
const { currentProcessSpaceHash } = await import("../services/controller-process-identity.ts");

const embeddedPostgresSupport = await getEmbeddedPostgresTestSupport();
const describeEmbeddedPostgres = embeddedPostgresSupport.supported ? describe : describe.skip;

if (!embeddedPostgresSupport.supported) {
  console.warn(
    `Skipping embedded Postgres company deletion activity tests on this host: ${embeddedPostgresSupport.reason ?? "unsupported environment"}`,
  );
}

/** Cleared by company-deletion.ts itself or by one of its other participants. */
const CLEARED_ELSEWHERE = ["activity_log", "agent_api_keys", "agent_runtime_state", "agent_task_sessions",
  "agent_wakeup_requests", "agents", "approval_comments", "approvals", "assets", "budget_incidents", "budget_policies",
  "company_memberships", "company_secrets", "company_skills", "cost_events", "execution_admissions", "finance_events",
  "goals", "heartbeat_run_events", "heartbeat_runs", "invites", "issue_comments", "issue_read_states", "issues",
  "join_requests", "principal_permission_grants", "projects"];

type Seeded = { companyId: string; agentId: string; runId: string };
type LateEntry = { agentId?: string; runId?: string };

describeEmbeddedPostgres("company deletion", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-company-deletion-activity-");
    db = createDb(tempDb.connectionString);
  }, 20_000);

  afterEach(async () => {
    hook.duringDelete = null;
    await db.delete(activityLog);
    await db.delete(heartbeatRuns);
    await db.delete(agents);
    await db.delete(companies);
  });

  afterAll(async () => {
    await tempDb?.cleanup();
  });

  async function seedCompany(): Promise<Seeded> {
    const companyId = randomUUID();
    await db.insert(companies).values({ id: companyId, name: "Deleted", issuePrefix: `D${companyId.replaceAll("-", "").slice(0, 8)}` });
    const [agent] = await db.insert(agents).values({ companyId, name: "Lead", status: "terminated", lifecycleState: "terminated" }).returning();
    const [run] = await db.insert(heartbeatRuns).values({ companyId, agentId: agent!.id, status: "succeeded" }).returning();
    await logActivity(db, { companyId, actorType: "user", actorId: "board", action: "company.created", entityType: "company", entityId: companyId });
    return { companyId, agentId: agent!.id, runId: run!.id };
  }

  function recordRecovery(runner: Db, companyId: string, entry: LateEntry = {}) {
    return logActivity(runner, {
      companyId, actorType: "system", actorId: "system", action: "issue.updated", entityType: "issue", entityId: randomUUID(),
      ...entry, details: { source: "recovery.reconcile_stranded_assigned_issue" },
    });
  }

  async function expectGone(seeded: Seeded) {
    expect(await db.select().from(companies).where(eq(companies.id, seeded.companyId))).toEqual([]);
    expect(await db.select().from(activityLog).where(eq(activityLog.companyId, seeded.companyId))).toEqual([]);
    expect(await db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, seeded.runId))).toEqual([]);
    expect(await db.select().from(agents).where(eq(agents.id, seeded.agentId))).toEqual([]);
  }

  async function waitForLockWaiter() {
    const deadline = Date.now() + 10_000;
    for (;;) {
      const waiting = await db.execute(sql`select 1 from pg_stat_activity
        where wait_event_type = 'Lock' and pid <> pg_backend_pid()`);
      if (waiting.length > 0) return;
      if (Date.now() > deadline) throw new Error("No transaction waited on a lock");
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  async function deleteWhileWriterHoldsEntry(seeded: Seeded, entry: LateEntry) {
    let writer: Promise<unknown> = Promise.resolve();
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    hook.duringDelete = async () => {
      let inserted!: () => void;
      const insertedSignal = new Promise<void>((resolve) => { inserted = resolve; });
      writer = db.transaction(async (tx) => {
        await recordRecovery(tx as unknown as Db, seeded.companyId, entry);
        inserted();
        await released;
      });
      await insertedSignal;
    };
    const deleted = deleteCompany(db, seeded.companyId);
    try {
      await waitForLockWaiter();
    } finally {
      release();
      await Promise.allSettled([deleted, writer]);
    }
    await writer;
    return deleted;
  }

  it("lets a retiring agent pass old cancelled runs whose stop can no longer be proven", async () => {
    const { companyId, agentId, runId } = await seedCompany();
    const old = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
    const setRun = (values: Partial<typeof heartbeatRuns.$inferInsert>) => db.update(heartbeatRuns)
      .set({ status: "cancelled", runtimeMode: "native", startedAt: old, finishedAt: old, processHostHash: "earlier-container", ...values })
      .where(eq(heartbeatRuns.id, runId));
    const launch = { companyId, agentId, runId, stream: "system", level: "info", payload: {} };
    await db.insert(heartbeatRunEvents).values([
      { ...launch, seq: 1, eventType: "native.process_start_requested" }, { ...launch, seq: 2, eventType: "native.process_identity_recorded" }]);
    const retiring = () => agentExecutionStopBlocker(db, [agentId], { retiring: true });

    await setRun({});
    expect(await agentExecutionStopBlocker(db, [agentId])).toBe("native_stop_unproven");
    expect(await retiring()).toBeNull();
    for (const values of [{ finishedAt: new Date() }, { processHostHash: currentProcessSpaceHash() }, { processHostHash: "remote" }, { processHostHash: null }]) {
      await setRun(values);
      expect(await retiring()).toBe("native_stop_unproven");
    }

    await db.update(agents).set({ lifecycleState: "terminating",
      lifecycleOperation: { id: randomUUID(), hostComplete: false, completedPluginIds: [], attempts: 1, pendingReason: "native_stop_unproven" } as never,
    }).where(eq(agents.id, agentId));
    await expect(deleteCompany(db, companyId)).rejects.toThrow("Lead is waiting on native_stop_unproven");
    await db.delete(heartbeatRunEvents);
  });

  it("deletes the company when a background writer commits an activity entry after the activity sweep", async () => {
    const seeded = await seedCompany();
    hook.duringDelete = async () => { await recordRecovery(db, seeded.companyId); };

    expect(await deleteCompany(db, seeded.companyId)).toMatchObject({ id: seeded.companyId });
    await expectGone(seeded);
  });

  it.each([
    ["the company", {}],
    ["a run of the company", { run: true }],
    ["an agent of the company", { agent: true }],
  ])("deletes the company when a writer still holds an activity entry that names %s", async (_label, refs: { run?: boolean; agent?: boolean }) => {
    const seeded = await seedCompany();
    const entry: LateEntry = { ...(refs.run ? { runId: seeded.runId } : {}), ...(refs.agent ? { agentId: seeded.agentId } : {}) };

    expect(await deleteWhileWriterHoldsEntry(seeded, entry)).toMatchObject({ id: seeded.companyId });
    await expectGone(seeded);
  });

  it("deletes the company when a background job locks one of its tasks and then a record under deletion", async () => {
    const seeded = await seedCompany();
    const [task] = await db.insert(issues).values({ companyId: seeded.companyId, title: "Task" }).returning();
    let job: Promise<unknown> = Promise.resolve();
    hook.duringDelete = async () => {
      job = db.transaction(async (tx) => {
        await tx.select({ id: issues.id }).from(issues).where(eq(issues.id, task!.id)).for("update");
        await tx.select({ id: activityLog.id }).from(activityLog).where(eq(activityLog.companyId, seeded.companyId)).for("update");
      });
      job.catch(() => undefined);
      await waitForLockWaiter();
    };

    expect(await deleteCompany(db, seeded.companyId)).toMatchObject({ id: seeded.companyId });
    await job;
    await expectGone(seeded);
  });

  async function seedCompanyWithRestrictingRecords() {
    const companyId = randomUUID();
    await db.insert(companies).values({ id: companyId, name: "Old", issuePrefix: uniqueIssuePrefix("OLD") });
    const [agent] = await db.insert(agents).values({ companyId, name: "Lead", status: "terminated", lifecycleState: "terminated" }).returning();
    const [issue] = await db.insert(issues).values({ companyId, title: "Task" }).returning();
    const [contract] = await db.insert(completionContracts).values({
      companyId, issueId: issue!.id, revision: 1, schemaVersion: "1", policyVersion: "1", risk: "low",
      createdByActorType: "user", createdByActorId: "board", canonicalSha256: "a".repeat(64), contractJson: {},
      incompleteCriteriaPolicy: "block", completionAuthority: "agent",
    } as typeof completionContracts.$inferInsert).returning();
    const [run] = await db.insert(heartbeatRuns).values({
      companyId, agentId: agent!.id, issueId: issue!.id, nativeIssueId: issue!.id, status: "succeeded", completionContractId: contract!.id,
    } as typeof heartbeatRuns.$inferInsert).returning();
    await db.insert(nativeRunResults).values({
      companyId, issueId: issue!.id, runId: run!.id, completionContractId: contract!.id, serverFingerprint: "f",
      schemaStatus: "valid", resultJson: {}, canonicalSha256: "b".repeat(64),
    } as unknown as typeof nativeRunResults.$inferInsert);
    await db.insert(decisionQueues).values({ companyId, key: "queue", title: "Queue", createdByType: "system", createdByRunId: run!.id });
    await db.insert(inboxDismissals).values({ companyId, userId: "board", itemKey: "attention:1" });
    return companyId;
  }

  it("deletes a company that holds run results, contracts, decision queues and dismissals, and only that company", async () => {
    const removed = await seedCompanyWithRestrictingRecords();
    const kept = await seedCompanyWithRestrictingRecords();

    expect(await deleteCompany(db, removed)).toMatchObject({ id: removed });

    expect(await db.select().from(companies).where(eq(companies.id, removed))).toEqual([]);
    for (const table of [issues, heartbeatRuns, completionContracts, nativeRunResults, decisionQueues, inboxDismissals]) {
      expect(await db.select().from(table).where(eq(table.companyId, removed))).toEqual([]);
      expect(await db.select().from(table).where(eq(table.companyId, kept))).toHaveLength(1);
    }
    await deleteCompany(db, kept);
  });

  it("covers every table that blocks a company deletion and has no parent that clears it", async () => {
    const rows = await db.execute<{ name: string }>(sql`
      select distinct c.conrelid::regclass::text as name from pg_constraint c
      where c.contype = 'f' and c.confrelid = 'companies'::regclass and c.confdeltype in ('a', 'r')
        and not exists (select 1 from pg_constraint p where p.contype = 'f' and p.conrelid = c.conrelid
          and p.confdeltype = 'c' and p.confrelid <> 'companies'::regclass and p.confrelid <> p.conrelid)`);
    const covered = new Set([...CLEARED_ELSEWHERE, ...RESTRICTING_TABLE_NAMES]);
    expect([...rows].map((row) => row.name).filter((name) => !covered.has(name))).toEqual([]);
  });
});
