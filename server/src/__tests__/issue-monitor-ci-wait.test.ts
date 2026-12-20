import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { GITHUB_CI_MONITOR_SERVICE_NAME } from "@paperclipai/shared";
import {
  activityLog,
  agentRuntimeState,
  agentWakeupRequests,
  agents,
  companies,
  completionContracts,
  costEvents,
  createDb,
  documentRevisions,
  documents,
  environmentLeases,
  heartbeatRunEvents,
  heartbeatRuns,
  issueComments,
  issueDocuments,
  issueRecoveryActions,
  issues,
  nativeRunFinalizations,
  nativeRunResults,
  workspaceRuntimeServices,
} from "@paperclipai/db";
import {
  getEmbeddedPostgresTestSupport,
  startEmbeddedPostgresTestDatabase,
} from "./helpers/embedded-postgres.js";
import { heartbeatService } from "../services/heartbeat.ts";
import { normalizeIssueExecutionPolicy } from "../services/issue-execution-policy.ts";

import { resolveExternalTestDatabaseUrl } from "./helpers/external-test-database.js";

vi.mock("../live-events.js", () => ({ publishLiveEvent: vi.fn() }));

const external = resolveExternalTestDatabaseUrl("PAPERCLIP_ISSUE_MONITOR_CI_TEST_DATABASE_URL");
const embeddedPostgresSupport = external ? { supported: true, reason: undefined } : await getEmbeddedPostgresTestSupport();
const describeEmbeddedPostgres = embeddedPostgresSupport.supported ? describe : describe.skip;

if (!embeddedPostgresSupport.supported) {
  console.warn(
    `Skipping embedded Postgres CI wait monitor tests on this host: ${embeddedPostgresSupport.reason ?? "unsupported environment"}`,
  );
}

const CI_RUN_ID = "50474071525";
const CI_BRANCH = "fix/soaa-93-ci-wait";
const RUN_URL = `https://github.com/Soatrix/paperclip/actions/runs/${CI_RUN_ID}`;
// Shared by the seed fixture and the bounds-expiry test so the expired
// timeoutAt stays derived from the fixture's actual check time.
const CI_WAIT_NEXT_CHECK_AT = new Date("2026-04-11T12:30:00.000Z");

describeEmbeddedPostgres("issue monitor CI wait", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let previousGithubToken: string | undefined;
  const seededAgentIds = new Set<string>();

  beforeAll(async () => {
    previousGithubToken = process.env.GITHUB_TOKEN;
    // readCiRunStatus resolves a GitHub API credential from company secrets and
    // falls back to the server environment; the settle tests exercise that path
    // against the stubbed fetch, so provide a token without touching real secrets.
    process.env.GITHUB_TOKEN = "ci-wait-test-token";
    if (!external) tempDb = await startEmbeddedPostgresTestDatabase("paperclip-issue-monitor-ci-");
    db = createDb(external ?? tempDb!.connectionString);
  }, 20_000);

  async function waitForHeartbeatIdle(timeoutMs = 5_000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const active = await db
        .select({ id: heartbeatRuns.id })
        .from(heartbeatRuns)
        .where(sql`${heartbeatRuns.status} in ('queued', 'running', 'scheduled_retry')`);
      if (active.length === 0) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error("Timed out waiting for CI monitor heartbeat runs to settle");
  }

  async function cleanupRows() {
    await waitForHeartbeatIdle();
    await db.delete(heartbeatRunEvents);
    await db.delete(heartbeatRuns);
    await db.delete(agentWakeupRequests);
    await db.delete(activityLog);
    await db.delete(issueComments);
    await db.delete(issueRecoveryActions);
    await db.delete(issueDocuments);
    await db.delete(documentRevisions);
    await db.delete(documents);
    await db.delete(nativeRunFinalizations);
    await db.delete(nativeRunResults);
    await db.delete(completionContracts);
    await db.delete(issues);
    await db.delete(costEvents);
    await db.delete(environmentLeases);
    await db.delete(workspaceRuntimeServices);
    await db.delete(agentRuntimeState);
    await db.delete(agents);
    await db.delete(companies);
    seededAgentIds.clear();
  }

  afterEach(async () => {
    vi.unstubAllGlobals();
    const heartbeat = heartbeatService(db);
    await heartbeat.drainActiveRunExecutions();
    const pending = await db.select({ id: heartbeatRuns.id }).from(heartbeatRuns)
      .where(sql`${heartbeatRuns.status} in ('queued', 'running', 'scheduled_retry')`);
    for (const run of pending) await heartbeat.cancelRun(run.id, "CI monitor fixture teardown", { suppressImmediateRecovery: true });
    await heartbeat.drainActiveRunExecutions();
    await cleanupRows();
  });

  afterAll(async () => {
    if (previousGithubToken === undefined) delete process.env.GITHUB_TOKEN;
    else process.env.GITHUB_TOKEN = previousGithubToken;
    await tempDb?.cleanup();
  });

  type GithubRoute = { match: (url: string) => boolean; status?: number; body: unknown };
  let githubRoutes: GithubRoute[] = [];
  let githubCalls: string[] = [];

  function stubGithub() {
    githubCalls = [];
    const fetchMock = vi.fn(async (input: unknown) => {
      const href = typeof input === "string"
        ? input
        : input instanceof Request
          ? input.url
          : String((input as { url?: string })?.url ?? input);
      githubCalls.push(href);
      for (const route of githubRoutes) {
        if (route.match(href)) {
          return {
            ok: (route.status ?? 200) >= 200 && (route.status ?? 200) < 300,
            status: route.status ?? 200,
            json: async () => route.body,
          } as Response;
        }
      }
      return { ok: false, status: 404, json: async () => ({ message: "Not Found" }) } as Response;
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  const runRoute = (body: unknown, status = 200): GithubRoute => ({
    match: (url) => url.endsWith(`/repos/Soatrix/paperclip/actions/runs/${CI_RUN_ID}`),
    body,
    status,
  });
  const jobsRoute = (body: unknown): GithubRoute => ({
    match: (url) => url.includes(`/repos/Soatrix/paperclip/actions/runs/${CI_RUN_ID}/jobs`),
    body,
  });
  const branchRoute = (sha: string | null): GithubRoute => ({
    match: (url) => url.includes(`/repos/Soatrix/paperclip/branches/${encodeURIComponent(CI_BRANCH)}`),
    body: sha ? { commit: { sha } } : { message: "Branch not found" },
    status: sha ? 200 : 404,
  });

  async function seedCiWaitFixture(input?: {
    timeoutAt?: string;
    maxAttempts?: number;
  }) {
    const companyId = randomUUID();
    const agentId = randomUUID();
    const issueId = randomUUID();
    const nextCheckAt = CI_WAIT_NEXT_CHECK_AT;
    const issuePrefix = `T${companyId.replace(/-/g, "").slice(0, 6).toUpperCase()}`;
    const timeoutAt = input?.timeoutAt
      ?? new Date(nextCheckAt.getTime() + 60 * 60 * 1000).toISOString();
    const maxAttempts = input?.maxAttempts ?? 24;

    const monitor = {
      nextCheckAt: nextCheckAt.toISOString(),
      notes: `Waiting on GitHub Actions run ${CI_RUN_ID}`,
      scheduledBy: "assignee",
      kind: "external_service",
      serviceName: GITHUB_CI_MONITOR_SERVICE_NAME,
      externalRef: CI_RUN_ID,
      timeoutAt,
      maxAttempts,
      recoveryPolicy: "wake_owner",
    };

    await db.insert(companies).values({
      id: companyId,
      name: "Paperclip",
      issuePrefix,
      requireBoardApprovalForNewAgents: false,
      defaultResponsibleUserId: "responsible-user",
    });

    await db.insert(agents).values({
      id: agentId,
      companyId,
      name: "CI Wait Bot",
      role: "engineer",
      status: "active",
      adapterType: "process",
      adapterConfig: {
        command: process.execPath,
        args: ["-e", ""],
        cwd: process.cwd(),
      },
      runtimeConfig: {
        heartbeat: {
          enabled: false,
          wakeOnDemand: true,
        },
      },
      permissions: {},
    });
    seededAgentIds.add(agentId);

    await db.insert(issues).values({
      id: issueId,
      companyId,
      title: "Wait for CI on the PR head",
      status: "in_progress",
      priority: "medium",
      assigneeAgentId: agentId,
      issueNumber: 1,
      identifier: `${issuePrefix}-1`,
      executionPolicy: {
        mode: "normal",
        commentRequired: true,
        stages: [],
        monitor,
      },
      executionState: {
        status: "idle",
        currentStageId: null,
        currentStageIndex: null,
        currentStageType: null,
        currentParticipant: null,
        returnAssignee: null,
        completedStageIds: [],
        lastDecisionId: null,
        lastDecisionOutcome: null,
        monitor: {
          status: "scheduled",
          nextCheckAt: nextCheckAt.toISOString(),
          lastTriggeredAt: null,
          attemptCount: 0,
          notes: monitor.notes,
          scheduledBy: "assignee",
          serviceName: GITHUB_CI_MONITOR_SERVICE_NAME,
          externalRef: CI_RUN_ID,
          timeoutAt,
          maxAttempts,
          recoveryPolicy: "wake_owner",
          clearedAt: null,
          clearReason: null,
        },
      },
      monitorNextCheckAt: nextCheckAt,
      monitorAttemptCount: 0,
      monitorNotes: monitor.notes,
      monitorScheduledBy: "assignee",
    });

    return { companyId, agentId, issueId, nextCheckAt };
  }

  async function readIssue(issueId: string) {
    const [issue] = await db.select().from(issues).where(eq(issues.id, issueId)).limit(1);
    return issue;
  }

  const wakeups = () => db.select().from(agentWakeupRequests);

  it("maintains the wait across five due ticks while the run is in progress, without waking anyone", async () => {
    const { issueId } = await seedCiWaitFixture();
    stubGithub();
    githubRoutes = [
      runRoute({ status: "in_progress", conclusion: null, head_sha: "sha-a", head_branch: CI_BRANCH, html_url: RUN_URL }),
    ];

    const heartbeat = heartbeatService(db);
    let now = new Date("2026-04-11T12:31:00.000Z");
    for (let cycle = 1; cycle <= 5; cycle += 1) {
      const result = await heartbeat.tickIssueMonitors(new Date(now));
      expect(result.skipped).toBe(1);
      const issue = await readIssue(issueId);
      expect(issue?.monitorNextCheckAt).not.toBeNull();
      expect(issue!.monitorNextCheckAt!.getTime()).toBe(now.getTime() + 5 * 60 * 1000);
      expect(issue?.monitorAttemptCount).toBe(cycle);
      now = new Date(issue!.monitorNextCheckAt!.getTime() + 1_000);
    }

    const wakes = await wakeups();
    expect(wakes).toHaveLength(0);
    const armed = normalizeIssueExecutionPolicy((await readIssue(issueId))!.executionPolicy ?? null);
    expect(armed?.monitor?.serviceName).toBe(GITHUB_CI_MONITOR_SERVICE_NAME);
  });

  it("wakes the assignee exactly once when the run settles green at the current head", async () => {
    const { issueId } = await seedCiWaitFixture();
    stubGithub();
    githubRoutes = [
      runRoute({ status: "completed", conclusion: "success", head_sha: "sha-a", head_branch: CI_BRANCH, html_url: RUN_URL }),
      branchRoute("sha-a"),
    ];

    const heartbeat = heartbeatService(db);
    const result = await heartbeat.tickIssueMonitors(new Date("2026-04-11T12:31:00.000Z"));
    expect(result.triggered).toBe(1);

    await waitForHeartbeatIdle();
    const wakes = (await wakeups()).filter((wake) => wake.reason === "issue_monitor_due");
    expect(wakes).toHaveLength(1);
    expect(wakes[0]?.payload).toMatchObject({ issueId, ciResult: "green", ciRunId: CI_RUN_ID });

    const settled = await readIssue(issueId);
    expect(settled?.monitorNextCheckAt).toBeNull();
    const policy = normalizeIssueExecutionPolicy(settled?.executionPolicy ?? null);
    expect(policy?.monitor ?? null).toBeNull();
    const activity = await db.select().from(activityLog);
    expect(activity.map((row) => row.action)).toContain("issue.monitor_ci_green");

    // A duplicate tick after the settle must not wake anyone again.
    const second = await heartbeat.tickIssueMonitors(new Date("2026-04-11T12:45:00.000Z"));
    expect(second.checked).toBe(0);
    expect((await wakeups()).filter((wake) => wake.reason === "issue_monitor_due")).toHaveLength(1);
  });

  it("returns a superseded green to the assignee with evidence instead of handing off a stale head", async () => {
    const { issueId } = await seedCiWaitFixture();
    stubGithub();
    githubRoutes = [
      runRoute({ status: "completed", conclusion: "success", head_sha: "sha-old", head_branch: CI_BRANCH, html_url: RUN_URL }),
      branchRoute("sha-new"),
    ];

    const heartbeat = heartbeatService(db);
    const result = await heartbeat.tickIssueMonitors(new Date("2026-04-11T12:31:00.000Z"));
    expect(result.triggered).toBe(1);

    await waitForHeartbeatIdle();
    const wakes = (await wakeups()).filter((wake) => wake.reason === "issue_monitor_due");
    expect(wakes).toHaveLength(1);
    expect(wakes[0]?.payload).toMatchObject({
      issueId,
      ciResult: "superseded",
      ciRunId: CI_RUN_ID,
      ciHeadSha: "sha-old",
      ciBranchTipSha: "sha-new",
    });
    const activity = await db.select().from(activityLog);
    expect(activity.map((row) => row.action)).toContain("issue.monitor_ci_superseded");
    expect(activity.map((row) => row.action)).not.toContain("issue.monitor_ci_green");
  });

  it("returns failed jobs to the assignee with links when the run fails", async () => {
    const { issueId } = await seedCiWaitFixture();
    stubGithub();
    githubRoutes = [
      jobsRoute({
        total_count: 2,
        jobs: [
          { name: "server-tests", conclusion: "failure", html_url: `${RUN_URL}/job/server-tests` },
          { name: "lint", conclusion: "success", html_url: `${RUN_URL}/job/lint` },
        ],
      }),
      runRoute({ status: "completed", conclusion: "failure", head_sha: "sha-a", head_branch: CI_BRANCH, html_url: RUN_URL }),
    ];

    const heartbeat = heartbeatService(db);
    const result = await heartbeat.tickIssueMonitors(new Date("2026-04-11T12:31:00.000Z"));
    expect(result.triggered).toBe(1);

    await waitForHeartbeatIdle();
    const wakes = (await wakeups()).filter((wake) => wake.reason === "issue_monitor_due");
    expect(wakes).toHaveLength(1);
    expect(wakes[0]?.payload).toMatchObject({
      issueId,
      ciResult: "failed",
      ciConclusion: "failure",
      ciFailedJobs: [
        { name: "server-tests", conclusion: "failure", htmlUrl: `${RUN_URL}/job/server-tests` },
      ],
    });
    const activity = await db.select().from(activityLog);
    expect(activity.map((row) => row.action)).toContain("issue.monitor_ci_settled");
  });

  it("keeps the wait armed through GitHub API unavailability instead of abandoning it", async () => {
    const { issueId, nextCheckAt } = await seedCiWaitFixture();
    const fetchMock = stubGithub();
    fetchMock.mockRejectedValue(new Error("github unreachable"));

    const heartbeat = heartbeatService(db);
    const result = await heartbeat.tickIssueMonitors(new Date(nextCheckAt.getTime() + 1_000));
    expect(result.skipped).toBe(1);

    const issue = await readIssue(issueId);
    expect(issue?.monitorNextCheckAt!.getTime()).toBe(new Date(nextCheckAt.getTime() + 1_000 + 5 * 60 * 1000).getTime());
    expect((await wakeups())).toHaveLength(0);
    const activity = await db.select().from(activityLog);
    expect(activity.map((row) => row.action)).toContain("issue.monitor_ci_wait_maintained");
  });

  it("expires a stale wait through its armed bounds without needing GitHub", async () => {
    const { issueId, nextCheckAt } = await seedCiWaitFixture({
      timeoutAt: new Date(CI_WAIT_NEXT_CHECK_AT.getTime() - 1_000).toISOString(),
    });
    const fetchMock = stubGithub();
    githubRoutes = [runRoute({ status: "in_progress" })];

    const heartbeat = heartbeatService(db);
    const result = await heartbeat.tickIssueMonitors(new Date(nextCheckAt.getTime() + 1_000));
    expect(result.skipped).toBe(1);

    await waitForHeartbeatIdle();
    const recoveryWakes = (await wakeups()).filter((wake) => wake.reason === "issue_monitor_recovery");
    expect(recoveryWakes).toHaveLength(1);
    expect(recoveryWakes[0]?.payload).toMatchObject({
      issueId,
      clearReason: "timeout_exceeded",
      serviceName: GITHUB_CI_MONITOR_SERVICE_NAME,
    });
    const settled = await readIssue(issueId);
    expect(settled?.monitorNextCheckAt).toBeNull();
    // The bounded expiry path runs before any GitHub read: a stale wait cannot
    // hang on an unreachable API.
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
