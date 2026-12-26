import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { agents, companies, completionContracts, createDb, decisionQueues, heartbeatRuns, inboxDismissals, issues,
  nativeRunResults } from "@paperclipai/db";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { uniqueIssuePrefix } from "./helpers/issue-prefix.js";
import { deleteCompany } from "../services/company-deletion.js";

const support = await getEmbeddedPostgresTestSupport();
const describeEmbeddedPostgres = support.supported ? describe : describe.skip;

/** Cleared by company-deletion.ts itself or by one of its other participants. */
const CLEARED_ELSEWHERE = ["activity_log", "agent_api_keys", "agent_runtime_state", "agent_task_sessions",
  "agent_wakeup_requests", "agents", "approval_comments", "approvals", "assets", "budget_incidents", "budget_policies",
  "company_memberships", "company_secrets", "company_skills", "cost_events", "execution_admissions", "finance_events",
  "goals", "heartbeat_run_events", "heartbeat_runs", "invites", "issue_comments", "issue_read_states", "issues",
  "join_requests", "principal_permission_grants", "projects"];

describeEmbeddedPostgres("company deletion with restricting records", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-company-deletion-restricting-");
    db = createDb(tempDb.connectionString);
  }, 20_000);
  afterAll(async () => { await tempDb?.cleanup(); });

  async function seedCompany() {
    const companyId = randomUUID();
    await db.insert(companies).values({ id: companyId, name: "Old", issuePrefix: uniqueIssuePrefix() });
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
    const removed = await seedCompany();
    const kept = await seedCompany();

    expect(await deleteCompany(db, removed)).toMatchObject({ id: removed });

    expect(await db.select().from(companies).where(eq(companies.id, removed))).toEqual([]);
    for (const table of [issues, heartbeatRuns, completionContracts, nativeRunResults, decisionQueues, inboxDismissals]) {
      expect(await db.select().from(table).where(eq(table.companyId, removed))).toEqual([]);
      expect(await db.select().from(table).where(eq(table.companyId, kept))).toHaveLength(1);
    }
  });

  it("covers every table that blocks a company deletion and has no parent that clears it", async () => {
    const rows = await db.execute<{ name: string }>(sql`
      select distinct c.conrelid::regclass::text as name from pg_constraint c
      where c.contype = 'f' and c.confrelid = 'companies'::regclass and c.confdeltype in ('a', 'r')
        and not exists (select 1 from pg_constraint p where p.contype = 'f' and p.conrelid = c.conrelid
          and p.confdeltype = 'c' and p.confrelid <> 'companies'::regclass and p.confrelid <> p.conrelid)`);
    const { RESTRICTING_TABLE_NAMES } = await import("../services/company-deletion-records.js");
    const covered = new Set([...CLEARED_ELSEWHERE, ...RESTRICTING_TABLE_NAMES]);
    expect([...rows].map((row) => row.name).filter((name) => !covered.has(name))).toEqual([]);
  });
});
