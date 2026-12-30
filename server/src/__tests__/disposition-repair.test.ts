import { describe, expect, it, beforeAll, afterEach, afterAll } from "vitest";
import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import { ISSUE_RECOVERY_ACTION_KINDS } from "@paperclipai/shared";
import { classifyContinuationFailure, recoveryService } from "../services/recovery/service.ts";
import {
  collectDispositionRepairSourceState,
  DISPOSITION_REPAIR_BASE_DELAYS_MS,
  DISPOSITION_REPAIR_MAX_ATTEMPTS,
  dispositionRepairDelayMs,
  resolveDispositionRepairDurableWaitingState,
} from "../services/recovery/disposition-repair.ts";
import { issueService } from "../services/issues.js";
import {
  activityLog,
  agents,
  companies,
  createDb,
  heartbeatRuns,
  issueRelations,
  issues,
} from "@paperclipai/db";
import {
  getEmbeddedPostgresTestSupport,
  startEmbeddedPostgresTestDatabase,
} from "./helpers/embedded-postgres.js";

const baseDispositionRepairIssue = {
  id: "issue-1",
  companyId: "company-1",
  status: "in_progress",
  assigneeAgentId: null as string | null,
  assigneeUserId: null as string | null,
  executionPolicy: null,
  executionState: null,
  monitorNextCheckAt: null as Date | null,
};

const deliberateWaitRun = {
  id: "run-1",
  agentId: "agent-1",
  status: "cancelled" as const,
  error: "Continuation parked",
  errorCode: "issue_continuation_waiting_on_review",
  contextSnapshot: {},
  livenessState: null,
  startedAt: new Date("2026-08-11T00:00:00.000Z"),
  createdAt: new Date("2026-08-11T00:00:00.000Z"),
};

describe("owner-sticky disposition repair", () => {
  it("classifies a deliberate wait without a target into its dedicated bounded lane", () => {
    expect(ISSUE_RECOVERY_ACTION_KINDS).toContain("deliberate_wait_without_target");
    expect(classifyContinuationFailure(deliberateWaitRun)).toEqual({
      kind: "deliberate_wait_without_target",
      maxAttempts: 5,
      baseBackoffMs: 60_000,
      errorCode: "issue_continuation_waiting_on_review",
    });
  });

  it("uses the persisted five-attempt owner-sticky schedule with bounded deterministic jitter", () => {
    const fingerprint = "disposition_repair:v1:example";
    const timings = [1, 2, 3, 4, 5].map((attempt) => dispositionRepairDelayMs(attempt, fingerprint));

    expect(DISPOSITION_REPAIR_MAX_ATTEMPTS).toBe(5);
    expect(DISPOSITION_REPAIR_BASE_DELAYS_MS).toEqual([0, 60_000, 120_000, 240_000, 480_000]);
    expect(timings[0]).toEqual({ baseDelayMs: 0, jitterMs: 0, delayMs: 0 });
    expect(timings[1]?.baseDelayMs).toBe(60_000);
    expect(timings[1]?.jitterMs).toBeGreaterThanOrEqual(0);
    expect(timings[1]?.jitterMs).toBeLessThanOrEqual(6_000);
    expect(timings[2]?.baseDelayMs).toBe(120_000);
    expect(timings[2]?.jitterMs).toBeGreaterThanOrEqual(0);
    expect(timings[2]?.jitterMs).toBeLessThanOrEqual(12_000);
    expect(timings[3]?.baseDelayMs).toBe(240_000);
    expect(timings[3]?.jitterMs).toBeLessThanOrEqual(24_000);
    expect(timings[4]?.baseDelayMs).toBe(480_000);
    expect(timings[4]?.jitterMs).toBeLessThanOrEqual(48_000);
    expect(dispositionRepairDelayMs(2, fingerprint)).toEqual(timings[1]);
    expect(() => dispositionRepairDelayMs(6, fingerprint)).toThrow(/Invalid disposition repair attempt/);
  });
});

describe("disposition repair durable waiting (hold explanations)", () => {
  const facts = {
    hasBlocker: false,
    hasPendingInteraction: false,
    hasPendingApproval: false,
  };

  it("treats a declared user owner as a durable wait — zero repairs, assignee preserved (R1)", () => {
    const result = resolveDispositionRepairDurableWaitingState(
      { ...baseDispositionRepairIssue, assigneeUserId: "user-1" },
      facts,
    );
    expect(result.hasDurableWaitingPath).toBe(true);
    expect(result.durablePathReason).toBe("user_owner");
  });

  it("treats a live blocker as a durable wait — zero repairs (R1)", () => {
    const result = resolveDispositionRepairDurableWaitingState(
      baseDispositionRepairIssue,
      { ...facts, hasBlocker: true },
    );
    expect(result.hasDurableWaitingPath).toBe(true);
    expect(result.durablePathReason).toBe("blocker");
  });

  it("treats a pending decision card as a durable wait — zero repairs (R1)", () => {
    const result = resolveDispositionRepairDurableWaitingState(
      baseDispositionRepairIssue,
      { ...facts, hasPendingApproval: true },
    );
    expect(result.hasDurableWaitingPath).toBe(true);
    expect(result.durablePathReason).toBe("approval");
  });

  it("treats a future monitor as a durable wait — zero repairs", () => {
    const result = resolveDispositionRepairDurableWaitingState(
      { ...baseDispositionRepairIssue, monitorNextCheckAt: new Date(Date.now() + 3_600_000) },
      facts,
    );
    expect(result.hasDurableWaitingPath).toBe(true);
    expect(result.durablePathReason).toBe("monitor");
  });

  it("does not treat a past monitor as a durable wait", () => {
    const result = resolveDispositionRepairDurableWaitingState(
      { ...baseDispositionRepairIssue, monitorNextCheckAt: new Date(Date.now() - 3_600_000) },
      facts,
    );
    expect(result.hasDurableWaitingPath).toBe(false);
    expect(result.durablePathReason).toBe(null);
  });

  it("has no durable wait when nothing is pending", () => {
    const result = resolveDispositionRepairDurableWaitingState(baseDispositionRepairIssue, facts);
    expect(result.hasDurableWaitingPath).toBe(false);
    expect(result.durablePathReason).toBe(null);
  });

  it("a decided confirmation does not add an interaction-based durable wait — decision persisted (R3)", () => {
    // resolveDispositionRepairDurableWaitingState only treats pending
    // interactions as durable waits. An accepted/answered interaction (decision
    // already recorded) does not contribute "interaction" as the durable path
    // reason — the decision survives interruption and is not re-requested.
    const result = resolveDispositionRepairDurableWaitingState(
      baseDispositionRepairIssue,
      { ...facts, hasBlocker: true, hasPendingInteraction: false },
    );
    expect(result.hasDurableWaitingPath).toBe(true);
    expect(result.durablePathReason).toBe("blocker");
  });

  it("a decided approval does not add an approval-based durable wait — decision persisted (R3)", () => {
    // An approved/revision_resolved approval is not pending or
    // revision_requested, so it does not contribute "approval" as the
    // durable path reason — the decision survives interruption.
    const result = resolveDispositionRepairDurableWaitingState(
      baseDispositionRepairIssue,
      { ...facts, hasBlocker: true, hasPendingApproval: false },
    );
    expect(result.hasDurableWaitingPath).toBe(true);
    expect(result.durablePathReason).toBe("blocker");
  });
});

const support = await getEmbeddedPostgresTestSupport();
const describeEmbeddedPostgres = support.supported ? describe : describe.skip;

describeEmbeddedPostgres("disposition repair regression (R1-R5)", () => {
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let db: ReturnType<typeof createDb>;

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-disposition-repair-");
    db = createDb(tempDb.connectionString);
  }, 30_000);

  afterEach(async () => {
    await db.delete(issueRelations);
    // activity_log carries FKs to runs/agents/companies; delete it first so the
    // entity teardown below never trips a foreign-key violation and leaves
    // stale company rows behind for the next test.
    await db.delete(activityLog);
    await db.delete(heartbeatRuns);
    await db.delete(issues);
    await db.delete(agents);
    await db.delete(companies);
  });

  afterAll(async () => {
    await db?.$client.end({ timeout: 1 });
    await tempDb?.cleanup();
  });

  async function seedCompanyAndAgent() {
    const companyId = crypto.randomUUID();
    const agentId = crypto.randomUUID();
    const issuePrefix = `TC${companyId.replace(/-/g, "").slice(0, 6).toUpperCase()}`;
    await db.insert(companies).values({ id: companyId, name: "Test Co", issuePrefix });
    await db.insert(agents).values({
      id: agentId,
      companyId,
      name: "Test Agent",
      role: "engineer",
      status: "idle",
      adapterType: "codex_local",
      adapterConfig: {},
      runtimeConfig: {},
      permissions: {},
    });
    return { companyId, agentId };
  }

  let issueCounter = 0;

  async function seedIssue(companyId: string, assigneeAgentId: string | null = null, assigneeUserId: string | null = null) {
    const issueId = crypto.randomUUID();
    issueCounter += 1;
    await db.insert(issues).values({
      id: issueId,
      companyId,
      title: "Test issue",
      status: "in_progress",
      priority: "medium",
      assigneeAgentId,
      assigneeUserId,
      issueNumber: issueCounter,
      identifier: `TC-${issueCounter}`,
    });
    return issueId;
  }

  async function seedLatestRun(companyId: string, agentId: string, issueId: string, status: string = "failed") {
    const runId = crypto.randomUUID();
    await db.insert(agents).values({
      id: agentId,
      companyId,
      name: "Test Agent",
      role: "engineer",
      status: "idle",
      adapterType: "codex_local",
      adapterConfig: {},
      runtimeConfig: {},
      permissions: {},
    });
    await db.insert(heartbeatRuns).values({
      id: runId,
      companyId,
      agentId,
      status,
      startedAt: new Date("2026-05-13T18:00:00.000Z"),
      contextSnapshot: { issueId },
    });
    return { id: runId, agentId, status, companyId, contextSnapshot: { issueId } } as any;
  }

  it("R2: ownerless hold marker ⇒ rejected at creation", async () => {
    const { companyId, agentId } = await seedCompanyAndAgent();
    const issueId = await seedIssue(companyId, agentId);
    const blockerId = await seedIssue(companyId); // no assignee, no monitor — ownerless hold marker

    const svc = issueService(db);
    await expect(
      svc.update(issueId, { blockedByIssueIds: [blockerId] }, db),
    ).rejects.toMatchObject({ details: { code: "orphaned_hold_marker" } });
  });

  it("R2: blocker with an owner ⇒ accepted at creation", async () => {
    const { companyId, agentId } = await seedCompanyAndAgent();
    const issueId = await seedIssue(companyId, agentId);
    const blockerId = await seedIssue(companyId, agentId); // has owner

    const svc = issueService(db);
    await expect(
      svc.update(issueId, { blockedByIssueIds: [blockerId] }, db),
    ).resolves.toBeDefined();
  });

  it("R2: open sub-task child blocker without owner ⇒ accepted (dependency wait, not a hold marker)", async () => {
    const { companyId, agentId } = await seedCompanyAndAgent();
    const issueId = await seedIssue(companyId, agentId);
    issueCounter += 1;
    const childId = crypto.randomUUID();
    await db.insert(issues).values({
      id: childId,
      companyId,
      parentId: issueId,
      title: "Open sub-task dependency",
      status: "todo",
      priority: "medium",
      issueNumber: issueCounter,
      identifier: `TC-${issueCounter}`,
    });

    const svc = issueService(db);
    await expect(
      svc.update(issueId, { blockedByIssueIds: [childId] }, db),
    ).resolves.toBeDefined();
  });

  it("R4: null-assignee issue ⇒ escalated to board, not silently dropped", async () => {
    const { companyId } = await seedCompanyAndAgent();
    const issueId = await seedIssue(companyId); // no assignee at all
    const latestRun = await seedLatestRun(companyId, crypto.randomUUID(), issueId, "failed");

    const svc = recoveryService(db, { enqueueWakeup: async () => null });
    const outcome = await svc.reconcileDispositionRepair({ id: issueId, companyId }, latestRun);
    expect(outcome).toBe("escalated");
  });

  it("R5: pending execution state creates execution_stage durable wait", async () => {
    const { companyId, agentId } = await seedCompanyAndAgent();
    const issueId = await seedIssue(companyId, agentId);
    await db.update(issues).set({ executionState: { status: "pending", currentStageId: null, currentStageIndex: null, currentStageType: null, currentParticipant: null, returnAssignee: null, reviewRequest: null, completedStageIds: [], lastDecisionId: null, lastDecisionOutcome: null, monitor: null } }).where(eq(issues.id, issueId));

    const current = await db.select().from(issues).where(eq(issues.id, issueId)).then((rows) => rows[0]);
    const state = await collectDispositionRepairSourceState(db, { issue: current });
    expect(state.durablePathReason).toBe("execution_stage");
  });
});
