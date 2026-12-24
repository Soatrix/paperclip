import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import type { Db } from "@paperclipai/db";
import {
  LEGACY_CONTROLLER_INITIAL_DEADLINE_FLOOR_MS,
  LegacyControllerLeaseLostError,
  legacyControllerBootId,
  watchLegacyControllerLease,
} from "./legacy-controller-lease.js";

// The renewal statement is faked at the transaction boundary: the watch talks
// to `controllerLeaseDb(db)`, which returns the given db unchanged when no
// private pool factory is registered for it, so a plain object with a
// `transaction` method reaches the batch flush untouched.

type RenewalRow = { id: string; renewed: boolean; examined: boolean };

function leaseDbThatRenews(runId: string, renewed: boolean, latencyMs: number): Db {
  return {
    async transaction(work: (tx: unknown) => Promise<unknown>) {
      return await work({
        async execute(): Promise<RenewalRow[]> {
          await delay(latencyMs);
          return [{ id: runId, renewed, examined: true }];
        },
      });
    },
  } as unknown as Db;
}

function watchedRun(expiresAt: Date) {
  return {
    id: randomUUID(), companyId: randomUUID(), runtimeMode: "legacy",
    controllerBootId: legacyControllerBootId, controllerLeaseExpiresAt: expiresAt,
  };
}

describe("watchLegacyControllerLease initial deadline", () => {
  it("renews a lease the database still holds even when this clock sees it as expired", async () => {
    // The maintenance harness's fake clock runs ahead of the database's real
    // clock, so the watch can start on a lease whose local remaining time is
    // negative while the database holds a fresh lease. The first renewal is
    // already in flight; the initial deadline must not fire inside it.
    const run = watchedRun(new Date(Date.now() - 30_000));
    expect(LEGACY_CONTROLLER_INITIAL_DEADLINE_FLOOR_MS).toBeGreaterThan(25);
    const controller = new AbortController();
    const watch = watchLegacyControllerLease(leaseDbThatRenews(run.id, true, 25), run, controller);
    try {
      await watch.assertOwned("dispatching");
      await delay(50);
      expect(controller.signal.aborted).toBe(false);
    } finally { watch.stop(); }
  });

  it("still aborts promptly when the database no longer holds the lease", async () => {
    const run = watchedRun(new Date(Date.now() - 30_000));
    const controller = new AbortController();
    const watch = watchLegacyControllerLease(leaseDbThatRenews(run.id, false, 25), run, controller);
    try {
      const reason = await watch.assertOwned("dispatching").then(() => null, (error: unknown) => error);
      expect(reason).toBeInstanceOf(LegacyControllerLeaseLostError);
      expect(controller.signal.aborted).toBe(true);
      expect((reason as LegacyControllerLeaseLostError).leaseLossCause).toBe("renewal_rejected");
    } finally { watch.stop(); }
  });
});
