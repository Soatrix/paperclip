import type { Db } from "@paperclipai/db";
import { createStoredObjectDeletion } from "./tool-access/connections/stored-object-deletion.js";
import type { RunLogStore } from "./run-log-store.js";
import type { StorageService } from "../storage/types.js";

const DEFAULT_RETRY_MS = 30_000;

/**
 * StorageCleanupService garbage-collects orphaned objects via the
 * `stored_object_deletions` queue. Rows are inserted into that table by
 * company deletion and issue attachment deletion flows; this service drains
 * them, removing the underlying objects from storage, and removes the queue
 * rows once deletion succeeds. Failed deletions are retried with exponential
 * backoff.
 */
export class StorageCleanupService {
  private readonly storedObjects: ReturnType<typeof createStoredObjectDeletion>;

  constructor(db: Db, deps: {
    runLogStore: () => RunLogStore;
    storage: () => StorageService;
    retryMs?: number;
  }) {
    this.storedObjects = createStoredObjectDeletion(db, {
      runLogStore: deps.runLogStore,
      storage: deps.storage,
      retryMs: deps.retryMs ?? DEFAULT_RETRY_MS,
    });
  }

  /** Drain one batch of due stored-object deletions. Throws on any failure. */
  async drain(signal: AbortSignal): Promise<void> {
    await this.storedObjects.drain(signal);
  }

  /** Returns the earliest due deadline for pending deletions, or null. */
  async nextDeadline(): Promise<number | null> {
    return this.storedObjects.nextDeadline();
  }
}
