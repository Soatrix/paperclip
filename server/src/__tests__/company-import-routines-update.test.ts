import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { authUsers, companyMemberships, createDb, routines, routineTriggers } from "@paperclipai/db";
import { getEmbeddedPostgresTestSupport, startEmbeddedPostgresTestDatabase } from "./helpers/embedded-postgres.js";
import { COMPANY_IMPORT_ROUTINE_ORIGIN_KIND, companyPortabilityService } from "../services/company-portability.js";

const support = await getEmbeddedPostgresTestSupport();
const describeEmbeddedPostgres = support.supported ? describe : describe.skip;

const COMPANY_MD = '---\nschema: "agentcompanies/v1"\nname: "Routine Co"\n---\n';

/** A package with agent `writer` and one recurring task `daily-check`. */
function routinePackage(brief: string, cron: string, status = "active") {
  return {
    "COMPANY.md": COMPANY_MD,
    "agents/writer/AGENTS.md": '---\nname: "Writer"\nrole: engineer\n---\n\nWrites.\n',
    "tasks/daily-check/TASK.md": `---\nname: "Daily check"\nassignee: "writer"\nrecurring: true\n---\n\n${brief}\n`,
    ".paperclip.yaml": [
      "schemaVersion: 7",
      "agents:",
      "  writer:",
      "    adapterType: claude_local",
      "routines:",
      "  daily-check:",
      `    status: "${status}"`,
      '    priority: "high"',
      '    concurrencyPolicy: "coalesce_if_active"',
      '    catchUpPolicy: "skip_missed"',
      "    triggers:",
      "      -",
      '        kind: "schedule"',
      '        label: "Daily"',
      "        enabled: true",
      `        cronExpression: "${cron}"`,
      '        timezone: "Australia/Sydney"',
      "",
    ].join("\n"),
  };
}

describeEmbeddedPostgres("company import over existing routines", () => {
  let database: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>>;
  let db: ReturnType<typeof createDb>;
  let home: string;
  const previousHome = process.env.PAPERCLIP_HOME;
  const userId = randomUUID();

  beforeAll(async () => {
    home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "import-routines-update-")));
    process.env.PAPERCLIP_HOME = home;
    database = await startEmbeddedPostgresTestDatabase("import-routines-update-");
    db = createDb(database.connectionString);
    await db.insert(authUsers).values({ id: userId, name: "Board", email: `${userId}@example.test`, createdAt: new Date(), updatedAt: new Date() });
  }, 90_000);

  afterAll(async () => {
    if (previousHome === undefined) delete process.env.PAPERCLIP_HOME; else process.env.PAPERCLIP_HOME = previousHome;
    await database?.cleanup();
    if (home) await fs.rm(home, { recursive: true, force: true });
  });

  const include = { company: true, agents: true, projects: false, issues: true, skills: false };

  async function seedCompany(files: Record<string, string>) {
    const seeded = await companyPortabilityService(db).importBundle({
      source: { type: "inline", rootPath: "routine-co", files },
      include,
      target: { mode: "new_company", newCompanyName: `Routine Co ${randomUUID().slice(0, 6)}` },
      collisionStrategy: "rename",
    }, userId);
    const companyId = seeded.company.id;
    const [membership] = await db.select().from(companyMemberships)
      .where(and(eq(companyMemberships.companyId, companyId), eq(companyMemberships.principalId, userId)));
    if (!membership) {
      await db.insert(companyMemberships).values({ companyId, principalType: "user", principalId: userId, membershipRole: "owner" });
    }
    return companyId;
  }

  function reimport(companyId: string, files: Record<string, string>, collisionStrategy: "replace" | "skip" = "replace") {
    return companyPortabilityService(db).importBundle({
      source: { type: "inline", rootPath: "routine-co", files },
      include,
      target: { mode: "existing_company", companyId },
      collisionStrategy,
    }, userId);
  }

  async function liveRoutines(companyId: string) {
    const rows = await db.select().from(routines).where(eq(routines.companyId, companyId));
    const live = rows.filter((row) => row.status !== "archived");
    return Promise.all(live.map(async (routine) => ({
      routine,
      schedules: (await db.select().from(routineTriggers).where(eq(routineTriggers.routineId, routine.id)))
        .filter((trigger) => trigger.kind === "schedule" && !trigger.archived && trigger.enabled)
        .map((trigger) => `${trigger.cronExpression} ${trigger.timezone}`),
    })));
  }

  it("updates the routine an earlier import created instead of adding a duplicate", async () => {
    const companyId = await seedCompany(routinePackage("Check version one.", "0 7 * * *"));
    const [created] = await liveRoutines(companyId);
    expect(created?.routine.originKind).toBe(COMPANY_IMPORT_ROUTINE_ORIGIN_KIND);
    expect(created?.routine.originId).toBe("daily-check");

    // The Founder pauses it; a later import must not switch it back on.
    await db.update(routines).set({ status: "paused" }).where(eq(routines.id, created!.routine.id));

    const result = await reimport(companyId, routinePackage("Check version two.", "30 9 * * 1"));

    expect(result.routines.map((entry) => [entry.slug, entry.action])).toEqual([["daily-check", "updated"]]);
    const after = await liveRoutines(companyId);
    expect(after).toHaveLength(1);
    expect(after[0]!.routine.id).toBe(created!.routine.id);
    expect(after[0]!.routine.description).toContain("Check version two.");
    expect(after[0]!.routine.status).toBe("paused");
    expect(after[0]!.schedules).toEqual(["30 9 * * 1 Australia/Sydney"]);
  });

  it("adopts a routine created by an import from before routines carried an origin", async () => {
    const companyId = await seedCompany(routinePackage("Check version one.", "0 7 * * *"));
    const [legacy] = await liveRoutines(companyId);
    await db.update(routines).set({ originKind: "manual", originId: null }).where(eq(routines.id, legacy!.routine.id));

    const result = await reimport(companyId, routinePackage("Check version two.", "0 8 * * *"));

    expect(result.routines.map((entry) => entry.action)).toEqual(["updated"]);
    const after = await liveRoutines(companyId);
    expect(after).toHaveLength(1);
    expect(after[0]!.routine.id).toBe(legacy!.routine.id);
    expect(after[0]!.routine.originId).toBe("daily-check");
    expect(after[0]!.schedules).toEqual(["0 8 * * * Australia/Sydney"]);

    // And a third import still finds it, now by origin.
    await reimport(companyId, routinePackage("Check version three.", "0 9 * * *"));
    expect(await liveRoutines(companyId)).toHaveLength(1);
  });

  it("leaves the existing routine alone with the skip strategy", async () => {
    const companyId = await seedCompany(routinePackage("Check version one.", "0 7 * * *"));
    const result = await reimport(companyId, routinePackage("Check version two.", "0 8 * * *"), "skip");
    expect(result.routines.map((entry) => entry.action)).toEqual(["skipped"]);
    const after = await liveRoutines(companyId);
    expect(after).toHaveLength(1);
    expect(after[0]!.routine.description).toContain("Check version one.");
    expect(after[0]!.schedules).toEqual(["0 7 * * * Australia/Sydney"]);
  });

  it("creates a new routine when the only match is archived", async () => {
    const companyId = await seedCompany(routinePackage("Check version one.", "0 7 * * *"));
    const [first] = await liveRoutines(companyId);
    await db.update(routines).set({ status: "archived" }).where(eq(routines.id, first!.routine.id));

    const result = await reimport(companyId, routinePackage("Check version two.", "0 8 * * *"));

    expect(result.routines.map((entry) => entry.action)).toEqual(["created"]);
    const after = await liveRoutines(companyId);
    expect(after).toHaveLength(1);
    expect(after[0]!.routine.id).not.toBe(first!.routine.id);
  });
});
