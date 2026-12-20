import { describe, expect, it } from "vitest";
import { heldRetryOffersRetry, isProvableTaskRetryPreWorkStop } from "./task-retry-eligibility.js";
import { taskRetryWaitMessage } from "./task-interruption-presentation.js";

/** SOAA-226 incident class: a task Retry whose source run is a completed turn
 * or a run cancelled before the provider was invoked must not be refused as
 * "previous execution unverified". The refusal stays reserved for genuinely
 * uncertain prior side effects, and the hold names the safe recovery path. */

const suppressedRepairSource = {
  status: "cancelled", errorCode: "legacy_disposition_repair_suppressed", startedAt: new Date("2026-12-20T05:15:45Z"),
};

describe("task Retry source classification", () => {
  it("treats a dispatch-suppressed disposition repair as a provable pre-work stop", () => {
    expect(isProvableTaskRetryPreWorkStop(suppressedRepairSource)).toBe(true);
  });

  it("treats an unstarted superseded run as a provable pre-work stop", () => {
    expect(isProvableTaskRetryPreWorkStop({
      status: "cancelled", errorCode: "issue_disposition_repair_superseded", startedAt: null,
    })).toBe(true);
    expect(isProvableTaskRetryPreWorkStop({
      status: "cancelled", errorCode: "issue_execution_lock_changed", startedAt: null,
    })).toBe(true);
  });

  it("still refuses sources with genuinely uncertain side effects", () => {
    // A cancelled run that started and carries no stop proof: provider work
    // may have happened, so the record alone proves nothing.
    expect(isProvableTaskRetryPreWorkStop({
      status: "cancelled", errorCode: "execution_reconciliation_required", startedAt: new Date("2026-12-20T05:15:45Z"),
    })).toBe(false);
    // A superseded code on a run that did start is not a pre-work stop.
    expect(isProvableTaskRetryPreWorkStop({
      status: "cancelled", errorCode: "issue_execution_lock_changed", startedAt: new Date("2026-12-20T05:15:45Z"),
    })).toBe(false);
    expect(isProvableTaskRetryPreWorkStop({
      status: "failed", errorCode: "legacy_disposition_repair_suppressed", startedAt: null,
    })).toBe(false);
  });

  it("keeps the unverified refusal beyond what another click can change", () => {
    expect(heldRetryOffersRetry("previous_execution_unverified")).toBe(false);
  });

  it("names the safe recovery path when automatic replay is unsafe", () => {
    const message = taskRetryWaitMessage("previous_execution_unverified");
    expect(message).toContain("can't confirm that the previous attempt stopped before it started work");
    expect(message).toContain("Send a new message");
    // The path must stay protective: no replay of prior work, single delivery.
    expect(message).toContain("delivered once");
    expect(message).toContain("no prior work is replayed");
  });
});
