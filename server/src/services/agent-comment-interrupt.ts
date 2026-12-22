import { and, desc, eq, gt, sql } from "drizzle-orm";
import { agentWakeupRequests, heartbeatRuns, type Db } from "@paperclipai/db";
import { claimedAdapterType, isConversationAdapter } from "./conversation-continuation.js";
import { queuedCommentIdsFromWakePayload } from "../lib/queued-comment-context.js";

/** An agent chose to stop another agent's run so its comment is read now. */
export const AGENT_INTERRUPTED_CODE = "agent_interrupted";

/**
 * After one agent interrupt, the task's assignee gets this long to work before
 * another agent may interrupt it again. Without it, two agents that disagree
 * can keep restarting the same task and neither side makes progress.
 */
export const AGENT_INTERRUPT_COOLDOWN_MS = 10 * 60_000;

type Run = typeof heartbeatRuns.$inferSelect;

export type AgentInterruptRefusal = {
  code:
    | "agent_interrupt_own_task"
    | "agent_interrupt_not_assignee_run"
    | "agent_interrupt_task_closed"
    | "agent_interrupt_not_permitted"
    | "agent_interrupt_unsupported_runtime"
    | "agent_interrupt_run_starting"
    | "agent_interrupt_cooldown";
  message: string;
};

export type AgentInterruptOutcome = {
  interrupted: boolean;
  runId: string | null;
  /** Why nothing was stopped; the comment is saved and delivered normally. */
  reason?: "no_running_run" | "run_already_finished" | "message_not_queued" | "stop_failed";
};

const QUEUE_INSTEAD = "The comment was not posted. Post it again without `interrupt` and it is delivered when the current run ends.";

/**
 * Whether an agent may stop this run with a comment. The stop is only useful
 * when the assignee is certain to continue afterwards with the comment, so any
 * run whose continuation needs a person (native and process runs) is refused.
 */
export function agentInterruptRefusal(input: {
  actorAgentId: string | null;
  actorRunId: string | null;
  assigneeAgentId: string | null;
  issueClosed: boolean;
  /** A limited, report-only comment permission does not extend to stopping work. */
  reportOnlyAccess: boolean;
  run: Pick<Run, "id" | "agentId" | "runtimeMode" | "executionStage" | "runnerProfileJson">;
  assigneeAdapterType: string | null;
  lastAgentInterruptAt: Date | null;
  now: Date;
}): AgentInterruptRefusal | null {
  const { run } = input;
  if (run.id === input.actorRunId || (input.actorAgentId !== null && input.assigneeAgentId === input.actorAgentId)) {
    return { code: "agent_interrupt_own_task", message: `You cannot interrupt your own task. ${QUEUE_INSTEAD}` };
  }
  if (input.reportOnlyAccess) {
    return { code: "agent_interrupt_not_permitted", message: `Your access to this task only allows a report comment. ${QUEUE_INSTEAD}` };
  }
  if (input.issueClosed) {
    return { code: "agent_interrupt_task_closed", message: `This task is already closed, so there is no work to interrupt. ${QUEUE_INSTEAD}` };
  }
  if (run.agentId !== input.assigneeAgentId) {
    return { code: "agent_interrupt_not_assignee_run",
      message: `The active run belongs to another agent, such as a reviewer, not to the task's assignee. ${QUEUE_INSTEAD}` };
  }
  const adapterType = claimedAdapterType(run) ?? input.assigneeAdapterType;
  // hermes_gateway needs a remote stop receipt before it may continue.
  if (run.runtimeMode === "native" || !adapterType || !isConversationAdapter(adapterType) || adapterType === "hermes_gateway") {
    return { code: "agent_interrupt_unsupported_runtime",
      message: `Only a user can interrupt this agent's runtime, because its stopped run waits for a user to continue it. ${QUEUE_INSTEAD}` };
  }
  if (run.executionStage === "preparing") {
    return { code: "agent_interrupt_run_starting", message: `The assignee's run is still starting. ${QUEUE_INSTEAD}` };
  }
  if (input.lastAgentInterruptAt) {
    const waitMs = input.lastAgentInterruptAt.getTime() + AGENT_INTERRUPT_COOLDOWN_MS - input.now.getTime();
    if (waitMs > 0) {
      return { code: "agent_interrupt_cooldown",
        message: `An agent already interrupted this task recently. It can be interrupted again in ${Math.ceil(waitMs / 60_000)} min. ${QUEUE_INSTEAD}` };
    }
  }
  return null;
}

/** The run facts the refusal needs; run-control projections omit some of them. */
export async function readInterruptibleRun(db: Db, companyId: string, runId: string) {
  const [run] = await db.select({
    id: heartbeatRuns.id, agentId: heartbeatRuns.agentId, runtimeMode: heartbeatRuns.runtimeMode,
    executionStage: heartbeatRuns.executionStage,
    runnerProfileJson: sql<Run["runnerProfileJson"]>`jsonb_build_object('adapterDispatch', ${heartbeatRuns.runnerProfileJson}->'adapterDispatch')`,
  }).from(heartbeatRuns).where(and(
    eq(heartbeatRuns.companyId, companyId), eq(heartbeatRuns.id, runId), eq(heartbeatRuns.status, "running"),
  ));
  return run ?? null;
}

export async function lastAgentInterruptAt(db: Db, input: { companyId: string; issueId: string; now: Date }): Promise<Date | null> {
  const [row] = await db.select({ finishedAt: heartbeatRuns.finishedAt }).from(heartbeatRuns).where(and(
    eq(heartbeatRuns.companyId, input.companyId),
    sql`coalesce(${heartbeatRuns.contextSnapshot}->>'issueId', ${heartbeatRuns.contextSnapshot}->>'taskId') = ${input.issueId}`,
    eq(heartbeatRuns.errorCode, AGENT_INTERRUPTED_CODE),
    gt(heartbeatRuns.finishedAt, new Date(input.now.getTime() - AGENT_INTERRUPT_COOLDOWN_MS)),
  )).orderBy(desc(heartbeatRuns.finishedAt)).limit(1);
  return row?.finishedAt ?? null;
}

/** The saved wake that delivers this comment once the assignee's run ends. */
export async function findDeferredCommentWake(db: Db, input: {
  companyId: string; issueId: string; agentId: string; commentId: string;
}): Promise<string | null> {
  const wakes = await db.select({ id: agentWakeupRequests.id, payload: agentWakeupRequests.payload })
    .from(agentWakeupRequests).where(and(
      eq(agentWakeupRequests.companyId, input.companyId),
      eq(agentWakeupRequests.agentId, input.agentId),
      eq(agentWakeupRequests.status, "deferred_issue_execution"),
      sql`${agentWakeupRequests.payload}->>'issueId' = ${input.issueId}`,
    ));
  return wakes.find(wake => queuedCommentIdsFromWakePayload(wake.payload).includes(input.commentId))?.id ?? null;
}

export function agentInterruptCancelOptions(input: { issueId: string; actorAgentId: string; commentId: string; queueId: string }) {
  return {
    // The run may finish by itself first; never cancel anything but live work.
    expectedStatus: "running" as const,
    errorCode: AGENT_INTERRUPTED_CODE,
    resultJson: {
      interruptionSource: "issue_comment_interrupt",
      interruptedIssueId: input.issueId,
      interruptedByActorType: "agent",
      interruptedByActorId: input.actorAgentId,
      interruptedByCommentId: input.commentId,
      // Releasing the stopped run promotes exactly this saved comment batch.
      queuedCommentInterruptQueueId: input.queueId,
    },
    eventMessage: "run interrupted by another agent's comment",
    eventPayload: {
      issueId: input.issueId,
      source: "issue_comment_interrupt",
      interruptedByActorType: "agent",
      interruptedByActorId: input.actorAgentId,
      commentId: input.commentId,
    },
  };
}
