import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  agents,
  agentWakeupRequests,
  authUsers,
  companies,
  companyMemberships,
  createDb,
  heartbeatRuns,
  issueThreadInteractions,
  issues,
} from "@paperclipai/db";
import {
  getEmbeddedPostgresTestSupport,
  startEmbeddedPostgresTestDatabase,
} from "./helpers/embedded-postgres.js";
import { drainHeartbeatRunsToQuiescence } from "./helpers/drain-heartbeat-runs.js";
import { truncateTablesWithDeadlockRetry } from "./helpers/truncate-with-deadlock-retry.js";

const mockAdapterExecute = vi.hoisted(() =>
  vi.fn(async () => ({
    exitCode: 0,
    signal: null,
    timedOut: false,
    errorMessage: null,
    summary: "Addressed interaction wake test run.",
    provider: "test",
    model: "test-model",
  })),
);

vi.mock("../adapters/index.ts", async () => {
  const actual = await vi.importActual<typeof import("../adapters/index.ts")>("../adapters/index.ts");
  return {
    ...actual,
    getServerAdapter: vi.fn(() => ({
      supportsLocalAgentJwt: false,
      execute: mockAdapterExecute,
    })),
  };
});

import { heartbeatService } from "../services/heartbeat.ts";

const embeddedPostgresSupport = await getEmbeddedPostgresTestSupport();
const describeEmbeddedPostgres = embeddedPostgresSupport.supported ? describe : describe.skip;

if (!embeddedPostgresSupport.supported) {
  console.warn(
    `Skipping embedded Postgres addressed-interaction wake tests on this host: ${embeddedPostgresSupport.reason ?? "unsupported environment"}`,
  );
}

async function ensureIssueRelationsTable(db: ReturnType<typeof createDb>) {
  await db.execute(sql.raw(`
    CREATE TABLE IF NOT EXISTS "issue_relations" (
      "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "company_id" uuid NOT NULL,
      "issue_id" uuid NOT NULL,
      "related_issue_id" uuid NOT NULL,
      "type" text NOT NULL,
      "created_by_agent_id" uuid,
      "created_by_user_id" text,
      "created_at" timestamptz NOT NULL DEFAULT now(),
      "updated_at" timestamptz NOT NULL DEFAULT now()
    );
  `));
}

// A card with `addresseeAgentId` wakes its addressee with reason
// `interaction_pending`. The addressee is not the task's assignee, so the
// queued-run staleness gate must verify the card against current state (still
// pending, on this issue, addressed to this agent) instead of cancelling the
// wake as a reassignment.
describeEmbeddedPostgres("addressed interaction wakes survive the queued-run staleness gate", () => {
  let db!: ReturnType<typeof createDb>;
  let heartbeat!: ReturnType<typeof heartbeatService>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("heartbeat-addressed-interaction-wake-staleness-");
    db = createDb(tempDb.connectionString);
    await ensureIssueRelationsTable(db);
    await db.insert(authUsers).values({ id: "responsible-user", name: "Fixture owner", email: "owner@example.test",
      createdAt: new Date(), updatedAt: new Date() });
    heartbeat = heartbeatService(db);
  }, 60_000);

  afterEach(async () => {
    await drainHeartbeatRunsToQuiescence(db, heartbeat);
    await truncateTablesWithDeadlockRetry(
      db,
      `
        TRUNCATE TABLE
          "issue_thread_interactions",
          "issue_comments",
          "issues",
          "heartbeat_run_events",
          "cost_events",
          "activity_log",
          "heartbeat_runs",
          "agent_wakeup_requests",
          "agent_runtime_state",
          "agents",
          "companies"
        RESTART IDENTITY CASCADE
      `,
      { attempts: 10, delayMs: () => 100 },
    );
    vi.clearAllMocks();
  });

  afterAll(async () => {
    await tempDb?.cleanup();
  });

  async function seed() {
    const companyId = randomUUID();
    const assigneeAgentId = randomUUID();
    const addresseeAgentId = randomUUID();
    const issueId = randomUUID();
    const holderRunId = randomUUID();
    const holderWakeId = randomUUID();
    const interactionId = randomUUID();
    const issuePrefix = `T${companyId.replace(/-/g, "").slice(0, 6).toUpperCase()}`;

    await db.insert(companies).values({
      id: companyId,
      name: "Paperclip",
      issuePrefix,
      requireBoardApprovalForNewAgents: false,
      defaultResponsibleUserId: "responsible-user",
    });
    await db.insert(companyMemberships).values({ companyId, principalType: "user", principalId: "responsible-user",
      status: "active", membershipRole: "member" });
    await db.insert(agents).values([
      {
        id: assigneeAgentId,
        companyId,
        name: "Assignee",
        role: "engineer",
        status: "idle",
        adapterType: "process",
        adapterConfig: {},
        runtimeConfig: { heartbeat: { wakeOnDemand: true, maxConcurrentRuns: 1 } },
        permissions: {},
      },
      {
        id: addresseeAgentId,
        companyId,
        name: "Addressee",
        role: "engineer",
        status: "idle",
        adapterType: "process",
        adapterConfig: {},
        runtimeConfig: { heartbeat: { wakeOnDemand: true, maxConcurrentRuns: 1 } },
        permissions: {},
      },
    ]);
    await db.insert(issues).values({
      id: issueId,
      companyId,
      title: "Card addressed to another agent",
      status: "in_progress",
      priority: "medium",
      assigneeAgentId,
      executionRunId: null,
      issueNumber: 1,
      identifier: `${issuePrefix}-1`,
    });
    await db.insert(agentWakeupRequests).values({
      id: holderWakeId,
      companyId,
      agentId: addresseeAgentId,
      source: "automation",
      triggerDetail: "system",
      reason: "interaction_pending",
      payload: { issueId, interactionId, interactionKind: "ask_user_questions",
        sourceCommentId: null, sourceRunId: null, mutation: "interaction" },
      status: "queued",
    });
    await db.insert(heartbeatRuns).values({
      id: holderRunId,
      companyId,
      agentId: addresseeAgentId,
      invocationSource: "automation",
      triggerDetail: "system",
      status: "queued",
      wakeupRequestId: holderWakeId,
      contextSnapshot: {
        issueId, taskId: issueId, wakeReason: "interaction_pending", source: "issue.interaction.created",
        interactionId, interactionKind: "ask_user_questions", sourceCommentId: null,
        sourceRunId: null, mutation: "interaction",
      },
    });
    await db.update(agentWakeupRequests).set({ runId: holderRunId }).where(eq(agentWakeupRequests.id, holderWakeId));

    return { companyId, assigneeAgentId, addresseeAgentId, issueId, holderRunId, interactionId };
  }

  async function insertInteraction(input: {
    companyId: string;
    issueId: string;
    interactionId: string;
    addresseeAgentId: string;
    status: "pending" | "answered";
  }) {
    await db.insert(issueThreadInteractions).values({
      id: input.interactionId,
      companyId: input.companyId,
      issueId: input.issueId,
      kind: "ask_user_questions",
      status: input.status,
      continuationPolicy: "wake_assignee",
      addresseeAgentId: input.addresseeAgentId,
      ...(input.status === "answered"
        ? { resolvedByAgentId: input.addresseeAgentId, resolvedAt: new Date(),
            result: { version: 1, answers: [{ questionId: "q1", optionIds: ["now"] }] } }
        : {}),
      payload: { version: 1, questions: [{ id: "q1", prompt: "Can you take this?", selectionMode: "single",
        options: [{ id: "now", label: "Now" }] }] },
    });
  }

  async function holderRun(holderRunId: string) {
    return db.select().from(heartbeatRuns).where(eq(heartbeatRuns.id, holderRunId)).then((r) => r[0]);
  }

  it("starts the addressee's run for a pending card addressed to it", async () => {
    const { companyId, addresseeAgentId, issueId, holderRunId, interactionId } = await seed();
    await insertInteraction({ companyId, issueId, interactionId, addresseeAgentId, status: "pending" });

    await heartbeat.resumeQueuedRunsForAgent(companyId, addresseeAgentId);
    await drainHeartbeatRunsToQuiescence(db, heartbeat);

    const run = await holderRun(holderRunId);
    expect(run?.status).toBe("succeeded");
    expect(run?.errorCode).toBeNull();
    expect(run?.startedAt).not.toBeNull();
  });

  it("cancels the wake when the card is already answered", async () => {
    const { companyId, addresseeAgentId, issueId, holderRunId, interactionId } = await seed();
    await insertInteraction({ companyId, issueId, interactionId, addresseeAgentId, status: "answered" });

    await heartbeat.resumeQueuedRunsForAgent(companyId, addresseeAgentId);

    const run = await holderRun(holderRunId);
    expect(run?.status).toBe("cancelled");
    expect(run?.errorCode).toBe("issue_assignee_changed");
    expect(run?.startedAt).toBeNull();
  });

  it("cancels the wake when the card is addressed to a different agent", async () => {
    const { companyId, assigneeAgentId, addresseeAgentId, issueId, holderRunId, interactionId } = await seed();
    await insertInteraction({ companyId, issueId, interactionId, addresseeAgentId: assigneeAgentId, status: "pending" });

    await heartbeat.resumeQueuedRunsForAgent(companyId, addresseeAgentId);

    const run = await holderRun(holderRunId);
    expect(run?.status).toBe("cancelled");
    expect(run?.errorCode).toBe("issue_assignee_changed");
    expect(run?.startedAt).toBeNull();
  });
});
