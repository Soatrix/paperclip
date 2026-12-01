import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { heartbeatRunEvents, heartbeatRuns, type Db } from "@paperclipai/db";
import { parseNativeExecutionInput, validatePrpEvent, type PrpTerminalState } from "../../vendor/paperclip-runner/index.js";
import { nativeSha256 } from "./canonical.js";
import { createNativeProviderFailureObservation, nativeProviderUsageLimitFromEvent } from "./native-provider-failure.js";

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

async function observePersistedNativeTurnFailure(
  db: Db,
  run: typeof heartbeatRuns.$inferSelect,
  turnId: string | null,
  terminal: PrpTerminalState,
) {
  if (run.runtimeMode !== "native" || !turnId || !run.nativeSessionId || !run.runnerInstanceId ||
      terminal.turnTerminalState !== "failed" || terminal.runTerminalState !== "failed") return null;
  let execution;
  try { execution = parseNativeExecutionInput(record(run.runnerProfileJson).nativeExecutionInput); } catch { return null; }
  if (execution.binding.runId !== run.id || execution.binding.companyId !== run.companyId ||
      execution.binding.agentId !== run.agentId || execution.binding.issueId !== run.nativeIssueId ||
      execution.session.normalizedSessionId !== run.nativeSessionId ||
      execution.completionContract.id !== run.completionContractId ||
      execution.completionContract.sha256 !== run.completionContractSha256) return null;

  const [row] = await db.select().from(heartbeatRunEvents).where(and(
    eq(heartbeatRunEvents.companyId, run.companyId), eq(heartbeatRunEvents.runId, run.id),
    eq(heartbeatRunEvents.sourceInstanceId, run.runnerInstanceId), eq(heartbeatRunEvents.eventType, "turn.failed"),
    sql`${heartbeatRunEvents.payload}->'prpEvent'->>'turnId' = ${turnId}`,
  )).orderBy(desc(heartbeatRunEvents.seq)).limit(1);
  if (!row) return null;
  const event = boundNativeFailedTurnEvent(run, row);
  if (!event || event.turnId !== turnId) return null;
  const observed = createNativeProviderFailureObservation(execution.provider);
  observed.observe(event);
  return { observed, providerTerminalUnobserved: event.payload.status === "failed" && event.payload.providerTerminalObserved === false };
}

/** Re-derive authority from immutable run-bound evidence, including after restart. */
export async function readPersistedNativeProviderFailure(
  ...args: Parameters<typeof observePersistedNativeTurnFailure>
) {
  const [, , turnId, terminal] = args;
  return (await observePersistedNativeTurnFailure(...args))?.observed.forTerminal(turnId, terminal) ?? null;
}

/**
 * Recovery can finalize before heartbeat saves the adapter result. Rebuild the
 * classified failure and the diagnostics-only turn failure from one event.
 */
export async function readPersistedNativeFailureEvidence(
  ...args: Parameters<typeof observePersistedNativeTurnFailure>
) {
  const [, , turnId, terminal] = args;
  const evidence = await observePersistedNativeTurnFailure(...args);
  const observed = evidence?.observed;
  return {
    providerFailure: observed?.forTerminal(turnId, terminal) ?? null,
    turnFailure: observed?.unclassifiedTurnFailure(turnId, terminal) ?? null,
    providerExplanation: observed?.providerFailureForTerminal(turnId, terminal) ?? null,
    providerTerminalUnobserved: evidence?.providerTerminalUnobserved ?? false,
  };
}

const TURN_LIFECYCLE_EVENT_TYPES = [
  "turn.submitted", "turn.started", "turn.accepted", "turn.completed", "turn.failed", "turn.interrupted", "turn.cancelled",
] as const;

type NativeUsageLimitBinding = Pick<typeof heartbeatRuns.$inferSelect, "id" | "companyId"> &
  Partial<Pick<typeof heartbeatRuns.$inferSelect, "runtimeMode" | "nativeSessionId" | "runnerInstanceId">>;
type NativeUsageLimitReceipt = Pick<typeof heartbeatRunEvents.$inferSelect,
  "companyId" | "runId" | "eventType" | "payload" | "sourceInstanceId" | "sourceEventId" | "sourceSeq" | "sourcePayloadSha256">;

/** A terminal's provenance is authoritative only on the exact bound runner receipt. */
export function boundNativeFailedTurnEvent(run: NativeUsageLimitBinding, row: NativeUsageLimitReceipt) {
  if (run.runtimeMode !== "native" || !run.nativeSessionId || !run.runnerInstanceId ||
      row.companyId !== run.companyId || row.runId !== run.id ||
      row.eventType !== "turn.failed" || row.sourceInstanceId !== run.runnerInstanceId) return null;
  const parsed = validatePrpEvent(record(row.payload).prpEvent);
  if (!parsed.ok || parsed.event.runId !== run.id || parsed.event.normalizedSessionId !== run.nativeSessionId ||
      parsed.event.sourceKind !== "runner" || parsed.event.sourceInstanceId !== run.runnerInstanceId ||
      parsed.event.sourceEventId !== row.sourceEventId || parsed.event.sourceSeq !== row.sourceSeq ||
      parsed.event.eventType !== row.eventType || row.sourcePayloadSha256 !== nativeSha256(parsed.event)) return null;
  return parsed.event;
}

/** Both immediate classification and delayed recovery use this same canonical receipt proof. */
export function boundNativeUsageLimitEvent(run: NativeUsageLimitBinding, row: NativeUsageLimitReceipt) {
  const event = boundNativeFailedTurnEvent(run, row);
  return event && nativeProviderUsageLimitFromEvent(event) ? event : null;
}

/** Read only the latest lifecycle receipt: a historical failure cannot
 * authorize or prohibit recovery of a different, later turn. */
async function readLatestBoundNativeFailedTurn(db: Db, run: NativeUsageLimitBinding): Promise<ReturnType<typeof boundNativeFailedTurnEvent>> {
  if (run.runtimeMode !== "native" || !run.nativeSessionId || !run.runnerInstanceId) return null;
  const [row] = await db.select().from(heartbeatRunEvents).where(and(
    eq(heartbeatRunEvents.companyId, run.companyId), eq(heartbeatRunEvents.runId, run.id),
    sql`${heartbeatRunEvents.sourceInstanceId} is not null`,
    inArray(heartbeatRunEvents.eventType, [...TURN_LIFECYCLE_EVENT_TYPES]),
  )).orderBy(desc(heartbeatRunEvents.seq)).limit(1);
  // A later turn, or one from another runner, means this failure did not end the run.
  return row ? boundNativeFailedTurnEvent(run, row) : null;
}

/** True only for the run's latest canonical failed turn with provider-limit evidence. */
export async function readPersistedNativeTerminalUsageLimit(db: Db, run: NativeUsageLimitBinding): Promise<boolean> {
  const event = await readLatestBoundNativeFailedTurn(db, run);
  return event !== null && nativeProviderUsageLimitFromEvent(event);
}

/** A retired provider with an explicitly unknown terminal must not be replayed
 * by an automatic task Retry, even before finalization projects its diagnosis. */
export async function readPersistedNativeUnobservedTerminal(db: Db, run: NativeUsageLimitBinding): Promise<boolean> {
  const event = await readLatestBoundNativeFailedTurn(db, run);
  return event?.payload.status === "failed" && event.payload.providerTerminalObserved === false;
}

export async function readPersistedNativeModelRejection(
  ...args: Parameters<typeof readPersistedNativeProviderFailure>
) {
  const failure = await readPersistedNativeProviderFailure(...args);
  return failure?.errorCode === "native_provider_model_rejected" ? failure : null;
}
