import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { eq, desc } from "drizzle-orm";
import { Readable } from "node:stream";
import { createDb, applyPendingMigrations } from "@paperclipai/db";
import { storedObjectDeletions } from "@paperclipai/db";
import { StorageCleanupService } from "../storage-cleanup-service.js";
import {
  getEmbeddedPostgresTestSupport,
  startEmbeddedPostgresTestDatabase,
} from "../../__tests__/helpers/embedded-postgres.js";

const external = process.env.PAPERCLIP_STORAGE_CLEANUP_TEST_DATABASE_URL;
const embeddedPostgresSupport = external
  ? { supported: true, reason: undefined }
  : await getEmbeddedPostgresTestSupport();
const describeEmbeddedPostgres = embeddedPostgresSupport.supported ? describe : describe.skip;

if (!embeddedPostgresSupport.supported) {
  console.warn(
    `Skipping StorageCleanupService tests on this host: ${embeddedPostgresSupport.reason ?? "unsupported environment"}`,
  );
}

describeEmbeddedPostgres("StorageCleanupService", () => {
  let db!: ReturnType<typeof createDb>;
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let cleanup: StorageCleanupService;
  let companyId: string;

  const deletedKeys: string[] = [];
  const removedLogs: { store: string; logRef: string }[] = [];
  let failNext = false;

  beforeAll(async () => {
    if (external) await applyPendingMigrations(external);
    else tempDb = await startEmbeddedPostgresTestDatabase("paperclip-storage-cleanup-");
    db = createDb(external ?? tempDb!.connectionString);
    cleanup = new StorageCleanupService(db, {
      runLogStore: () => ({
        begin: async () => ({ store: "local_file", logRef: "" }),
        append: async () => {},
        finalize: async () => ({ bytes: null, compressed: false }),
        read: async () => ({ content: "" }),
        remove: async (handle) => {
          removedLogs.push(handle);
        },
      }),
      storage: () => ({
        provider: "s3",
        deleteObject: async (_companyId, objectKey, _options) => {
          deletedKeys.push(objectKey);
          if (failNext) throw new Error("storage failure");
        },
        putFile: async () => ({
          provider: "s3",
          objectKey: "",
          contentType: "",
          byteSize: 0,
          sha256: "",
          originalFilename: null,
        }),
        getObject: async () => ({
          stream: Readable.from([]),
          contentType: "",
          contentLength: 0,
        }),
        headObject: async () => ({ exists: false }),
      }),
    });
  }, 20_000);

  afterEach(async () => {
    await db.delete(storedObjectDeletions);
    deletedKeys.length = 0;
    removedLogs.length = 0;
    failNext = false;
  });

  afterAll(async () => {
    await tempDb?.cleanup();
  });

  beforeEach(async () => {
    const [created] = await db
      .insert(storedObjectDeletions)
      .values({
        companyId: "00000000-0000-0000-0000-000000000001",
        kind: "asset",
        objectKey: "00000000-0000-0000-0000-000000000001/assets/test.txt",
        notBefore: new Date(),
      })
      .returning();
    companyId = created.companyId;
  });

  it("nextDeadline returns null when no rows exist", async () => {
    await db.delete(storedObjectDeletions);
    const deadline = await cleanup.nextDeadline();
    expect(deadline).toBeNull();
  });

  it("nextDeadline returns the earliest due notBefore", async () => {
    const later = new Date(Date.now() + 60_000);
    await db
      .insert(storedObjectDeletions)
      .values({
        companyId,
        kind: "asset",
        objectKey: `${companyId}/assets/later.txt`,
        notBefore: later,
      });
    const deadline = await cleanup.nextDeadline();
    expect(deadline).not.toBeNull();
    expect(deadline!).toBeLessThanOrEqual(later.getTime());
  });

  it("drain deletes due assets and removes the queue rows", async () => {
    const controller = new AbortController();
    await cleanup.drain(controller.signal);

    const remaining = await db
      .select()
      .from(storedObjectDeletions)
      .where(eq(storedObjectDeletions.companyId, companyId));
    expect(remaining).toHaveLength(0);
    expect(deletedKeys).toContain(`${companyId}/assets/test.txt`);
  });

  it("drain deletes run_log objects via the run log store", async () => {
    await db
      .insert(storedObjectDeletions)
      .values({
        companyId,
        kind: "run_log",
        logStore: "local_file",
        objectKey: "runs/run-123.log",
        notBefore: new Date(),
      });
    const controller = new AbortController();
    await cleanup.drain(controller.signal);

    expect(removedLogs).toHaveLength(1);
    expect(removedLogs[0]).toEqual({ store: "local_file", logRef: "runs/run-123.log" });
  });

  it("drain retries failed deletions with backoff", async () => {
    failNext = true;
    const controller = new AbortController();
    await expect(cleanup.drain(controller.signal)).rejects.toThrow("storage failure");

    const row = await db
      .select()
      .from(storedObjectDeletions)
      .where(eq(storedObjectDeletions.companyId, companyId))
      .orderBy(desc(storedObjectDeletions.attempts))
      .limit(1);
    expect(row).toHaveLength(1);
    expect(row[0]!.attempts).toBe(1);
    expect(row[0]!.lastError).toBe("storage failure");
    expect(row[0]!.notBefore!.getTime()).toBeGreaterThan(Date.now());
  });

  it("drain deletes successfully after retry", async () => {
    failNext = true;
    const controller1 = new AbortController();
    await expect(cleanup.drain(controller1.signal)).rejects.toThrow("storage failure");

    // The failed drain pushed notBefore into the future; reset it so the row is due again.
    await db
      .update(storedObjectDeletions)
      .set({ notBefore: new Date() })
      .where(eq(storedObjectDeletions.companyId, companyId));

    failNext = false;
    const controller2 = new AbortController();
    await cleanup.drain(controller2.signal);

    const remaining = await db
      .select()
      .from(storedObjectDeletions)
      .where(eq(storedObjectDeletions.companyId, companyId));
    expect(remaining).toHaveLength(0);
    expect(deletedKeys).toContain(`${companyId}/assets/test.txt`);
  });
});
