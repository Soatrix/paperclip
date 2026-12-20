import type { Db } from "@paperclipai/db";
import { DELIVERY_QUEUES } from "./delivery-work-notifications.js";
import { registerDeadlineWork } from "./deadline-work.js";
import type { createDeliveryWorkCoordinator } from "./delivery-work-coordinator.js";
import { registerIdleLocalWorkProbe } from "./idle-local-work.js";
import { getRunLogStore } from "./run-log-store.js";
import { StorageCleanupService } from "./storage-cleanup-service.js";
import { getStorageService } from "../storage/index.js";

export function registerStorageCleanupWork(
  db: Db,
  coordinator: ReturnType<typeof createDeliveryWorkCoordinator>,
  canRun: () => boolean,
) {
  const cleanup = new StorageCleanupService(db, {
    runLogStore: getRunLogStore,
    storage: getStorageService,
  });
  let deadline: number | null | undefined;
  const unregister = registerIdleLocalWorkProbe(() => {
    if (deadline === undefined) return "unknown";
    return deadline === null ? "none" : "present";
  });
  const worker = registerDeadlineWork(coordinator, DELIVERY_QUEUES.storedObjectCleanup, {
    canRun,
    retryMs: 30_000,
    continuationMs: 250,
    onSettled: () => {
      deadline = undefined;
    },
    run: (signal) => signal.aborted ? Promise.resolve() : cleanup.drain(signal),
    next: async () => {
      deadline = await cleanup.nextDeadline();
      return deadline;
    },
  });
  return {
    ...worker,
    stop: async () => {
      unregister();
      await worker.stop();
    },
  };
}
