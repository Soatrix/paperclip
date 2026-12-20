import { notFound } from "../../errors.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { companies, createDb, applyPendingMigrations } from "@paperclipai/db";
import { companyService } from "../index.js";
import { DeleteService } from "../delete-service.js";
import {
  getEmbeddedPostgresTestSupport,
  startEmbeddedPostgresTestDatabase,
} from "../../__tests__/helpers/embedded-postgres.js";
import { eq } from "drizzle-orm";

const external = process.env.PAPERCLIP_DELETE_SERVICE_TEST_DATABASE_URL;
const embeddedPostgresSupport = external
  ? { supported: true, reason: undefined }
  : await getEmbeddedPostgresTestSupport();
const describeEmbeddedPostgres = embeddedPostgresSupport.supported ? describe : describe.skip;

if (!embeddedPostgresSupport.supported) {
  console.warn(
    `Skipping DeleteService tests on this host: ${embeddedPostgresSupport.reason ?? "unsupported environment"}`,
  );
}

describeEmbeddedPostgres("DeleteService", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let deleteSvc: DeleteService;
  let companyId: string;

  beforeAll(async () => {
    if (external) await applyPendingMigrations(external);
    else tempDb = await startEmbeddedPostgresTestDatabase("paperclip-delete-service-");
    db = createDb(external ?? tempDb!.connectionString);
    deleteSvc = new DeleteService(db);
  }, 20_000);

  afterEach(async () => {
    await db.delete(companies).where(eq(companies.id, companyId));
  });

  afterAll(async () => {
    await tempDb?.stop();
  });

  beforeEach(async () => {
    const [created] = await db
      .insert(companies)
      .values({ name: "Delete Service Test Co", issuePrefix: "DST" })
      .returning();
    companyId = created.id;
  });

  it("preview reports per-table row counts for an existing company", async () => {
    const preview = await deleteSvc.preview(companyId);
    expect(preview.companyId).toBe(companyId);
    expect(preview.mode).toBe("preview");
    expect(Array.isArray(preview.tables)).toBe(true);
    expect(preview.tables.length).toBeGreaterThan(0);
    expect(typeof preview.totalRows).toBe("number");
    // The company row itself is not a dependent table.
    const companiesTable = preview.tables.find((t) => t.table === "companies");
    expect(companiesTable).toBeUndefined();
    // assets must be among the dependent tables previewed (it is imported and
    // listed in dependentTables; dropping it must fail this test).
    const assetsTable = preview.tables.find((t) => t.table === "assets");
    expect(assetsTable).toBeDefined();
    expect(typeof assetsTable!.rows).toBe("number");
  });

  it("preview throws notFound for a missing company", async () => {
    await expect(deleteSvc.preview("00000000-0000-0000-0000-000000000000")).rejects.toThrow(notFound);
  });

  it("softDelete marks the company deleted and returns deletedAt", async () => {
    const result = await deleteSvc.softDelete(companyId);
    expect(result.mode).toBe("soft");
    expect(result.companyId).toBe(companyId);
    expect(result.deletedAt).not.toBeNull();

    const row = await db
      .select({ id: companies.id, deletedAt: companies.deletedAt })
      .from(companies)
      .where(eq(companies.id, companyId))
      .then((rows) => rows[0]);
    expect(row!.deletedAt).not.toBeNull();
  });

  it("softDelete hides the company from the directory", async () => {
    await deleteSvc.softDelete(companyId);
    const listed = await companyService(db).list();
    expect(listed.find((c) => c.id === companyId)).toBeUndefined();
  });

  it("softDelete throws notFound for a missing company", async () => {
    await expect(
      deleteSvc.softDelete("00000000-0000-0000-0000-000000000000"),
    ).rejects.toThrow(notFound);
  });

  it("hardDelete throws notFound for a missing company", async () => {
    await expect(
      deleteSvc.hardDelete("00000000-0000-0000-0000-000000000000"),
    ).rejects.toThrow(notFound);
  });
});
