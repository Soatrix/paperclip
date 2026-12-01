import { notifyDeferredExecutionWork } from "../deferred-execution-notifications.js";
import { z } from "zod";
import { and, asc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { agentWakeupRequests, chatActions, chatConversations, chatEndpoints, heartbeatRuns, issueComments, issues, type Db } from "@paperclipai/db";
import type { DbOrTransaction } from "./runtime-types.js";
import { notifyChatInboundWakeNotices } from "../chat-inbound-wake-notice-notifications.js";
import { assertDurableChatWakeupReceipt, createDurableChatWakeupRequest } from "../durable-chat-wakeup.js";
import { deliveredQueuedCommentIds } from "../queued-comment-delivery.js";
import { queuedCommentIdsFromRunContext, withQueuedCommentIdsInWakePayload } from "../../lib/queued-comment-context.js";

export const taskRetryInputSchema = z.object({
  // This is a server-selected snapshot of the durable queue, not client input.
  // Truncating it strands older requests or makes the newer-input guard reject
  // every Retry. Dispatch already carries the full queue with bounded inline text.
  sourceActionIds: z.array(z.string().uuid()).refine(ids => new Set(ids).size === ids.length),
  skippedActionIds: z.array(z.string().uuid()).optional(),
  runtimeFence: z.object({ generation: z.number().int().nonnegative(),
    credentialFingerprint: z.string().regex(/^[a-f0-9]{64}$/) }).optional(),
}).refine(value => !value.skippedActionIds || (
  new Set(value.skippedActionIds).size === value.skippedActionIds.length &&
  value.skippedActionIds.every(id => value.sourceActionIds.includes(id))
));
export type TaskRetryInput = z.infer<typeof taskRetryInputSchema>;

export async function selectTaskRetryInput(tx: DbOrTransaction, input: {
  companyId: string; issueId: string; agentId: string; failedRunId: string;
}) {
  const [conversation] = await tx.select({ id: chatConversations.id, runCreatedAt: heartbeatRuns.createdAt }).from(chatConversations)
    .innerJoin(chatEndpoints, eq(chatEndpoints.id, chatConversations.endpointId))
    .innerJoin(chatActions, and(eq(chatActions.companyId, chatConversations.companyId),
      eq(chatActions.conversationId, chatConversations.id)))
    .innerJoin(heartbeatRuns, and(eq(heartbeatRuns.companyId, chatConversations.companyId),
      eq(heartbeatRuns.wakeupRequestId, chatActions.id))).where(and(
      eq(chatConversations.companyId, input.companyId), eq(chatConversations.issueId, input.issueId),
      eq(heartbeatRuns.id, input.failedRunId), eq(heartbeatRuns.agentId, input.agentId),
      eq(chatEndpoints.provider, "github"), eq(chatEndpoints.assignedAgentId, input.agentId),
      eq(chatEndpoints.externalExecutionPolicy, "restricted"),
    )).limit(1);
  if (!conversation) return undefined;
  const pending = await tx.select({ id: chatActions.id, status: agentWakeupRequests.status }).from(chatActions)
    .innerJoin(agentWakeupRequests, and(eq(agentWakeupRequests.companyId, chatActions.companyId),
      eq(agentWakeupRequests.id, chatActions.id))).where(and(
      eq(chatActions.companyId, input.companyId), eq(chatActions.conversationId, conversation.id),
      eq(chatActions.kind, "inbound_wakeup"), eq(agentWakeupRequests.agentId, input.agentId),
      or(and(eq(chatActions.status, "processed"), eq(agentWakeupRequests.status, "deferred_issue_execution")),
        and(eq(chatActions.status, "failed"), eq(agentWakeupRequests.status, "skipped"),
          inArray(agentWakeupRequests.reason, ["budget.blocked", "agent.not_invokable"]),
          sql`${chatActions.payload}->>'requestedByActorType' = 'user'`,
          gt(chatActions.createdAt, conversation.runCreatedAt))),
      isNull(agentWakeupRequests.runId),
    )).orderBy(asc(chatActions.createdAt), asc(chatActions.id)).for("update", { of: agentWakeupRequests });
  return taskRetryInputSchema.parse({ sourceActionIds: pending.map(row => row.id),
    skippedActionIds: pending.filter(row => row.status === "skipped").map(row => row.id) });
}

/** Called only by the final provider gate's refusal transaction, while the
 * issue and successor are locked and before any provider handoff. Preserve the
 * exact independently admitted chat receipts, not the failed historical turn.
 * A hold is not fresh inbound authority and does not authorize another run. */
export async function preserveRefusedRetryChatInput(tx: Db, run: typeof heartbeatRuns.$inferSelect,
  issueId: string, details: Record<string, unknown>, now: Date) {
  const scope = z.object({ requestId: z.string().uuid(), sourceRunId: z.string().uuid() }).safeParse(details);
  if (!scope.success || !run.wakeupRequestId || run.retryOfRunId !== scope.data.sourceRunId) return;
  const { requestId, sourceRunId } = scope.data;
  const [retry] = await tx.select().from(chatActions).where(and(
    eq(chatActions.companyId, run.companyId), eq(chatActions.id, run.wakeupRequestId),
    eq(chatActions.kind, "failed_run_retry"),
    sql`${chatActions.payload}->>'taskRetryIntentId' = ${requestId}`,
    sql`${chatActions.payload}->>'failedRunId' = ${sourceRunId}`,
    sql`${chatActions.payload}->>'issueId' = ${issueId}`,
    sql`${chatActions.payload}->>'agentId' = ${run.agentId}`,
  ));
  const selection = taskRetryInputSchema.safeParse(retry?.payload.taskRetryInput);
  if (!retry || !retry.conversationId || !selection.success || !selection.data.sourceActionIds.length) return;
  const [source] = await tx.select().from(heartbeatRuns).where(and(
    eq(heartbeatRuns.companyId, run.companyId), eq(heartbeatRuns.agentId, run.agentId),
    eq(heartbeatRuns.id, sourceRunId), sql`${heartbeatRuns.contextSnapshot}->>'issueId' = ${issueId}`,
  ));
  if (!source) return;
  const oldComments = new Set([...queuedCommentIdsFromRunContext(source.contextSnapshot), source.contextSnapshot?.wakeCommentId]);
  const successorComments = new Set(queuedCommentIdsFromRunContext(run.contextSnapshot));
  const receipts = await tx.select({ wake: agentWakeupRequests, action: chatActions }).from(agentWakeupRequests)
    .innerJoin(chatActions, and(eq(chatActions.companyId, agentWakeupRequests.companyId),
      eq(chatActions.id, agentWakeupRequests.id))).where(and(
      eq(agentWakeupRequests.companyId, run.companyId), eq(agentWakeupRequests.agentId, run.agentId),
      eq(agentWakeupRequests.runId, run.id), eq(agentWakeupRequests.status, "coalesced"),
      eq(agentWakeupRequests.requestedByActorType, "user"),
      sql`${agentWakeupRequests.payload}->>'coalescedIntoWakeupRequestId' = ${retry.id}`,
      sql`${agentWakeupRequests.payload}->>'issueId' = ${issueId}`,
      inArray(agentWakeupRequests.id, selection.data.sourceActionIds),
      eq(chatActions.kind, "inbound_wakeup"), eq(chatActions.status, "processed"),
      eq(chatActions.endpointId, retry.endpointId), eq(chatActions.conversationId, retry.conversationId),
      sql`${chatActions.payload}->>'issueId' = ${issueId}`,
      sql`${chatActions.payload}->>'agentId' = ${run.agentId}`,
    )).for("update", { of: agentWakeupRequests });
  for (const { wake, action } of receipts) {
    const commentId = z.string().uuid().safeParse(action.payload.commentId);
    if (!commentId.success || oldComments.has(commentId.data) || !successorComments.has(commentId.data) ||
        action.payload.requestedByActorType !== "user" || !wake.requestedByActorId ||
        action.payload.requestedByActorId !== wake.requestedByActorId ||
        // queueIssueAssignmentWakeup persists wakeCommentId on the inbound
        // receipt; commentId belongs to the original chat action. The
        // independently recomputed receipt key below binds that same ID.
        wake.payload?.wakeCommentId !== commentId.data) continue;
    try {
      assertDurableChatWakeupReceipt(createDurableChatWakeupRequest({
        id: action.id, companyId: run.companyId, agentId: run.agentId, issueId,
        commentId: commentId.data, requestedByActorType: "user", requestedByActorId: wake.requestedByActorId,
        requestedAt: action.createdAt, authorize: async () => {},
      }), wake);
    } catch { continue; }
    const [comment] = await tx.select({ id: issueComments.id }).from(issueComments).where(and(
      eq(issueComments.companyId, run.companyId), eq(issueComments.issueId, issueId), eq(issueComments.id, commentId.data),
      eq(issueComments.authorType, "user"), eq(issueComments.authorUserId, wake.requestedByActorId),
      isNull(issueComments.deletedAt), isNull(issueComments.createdByRunId),
    ));
    if (!comment || (await deliveredQueuedCommentIds(tx, {
      companyId: run.companyId, agentId: run.agentId, issueId, commentIds: [commentId.data],
    })).has(commentId.data)) continue;
    // A coalesced receipt may contain only its original wakeCommentId.
    // Restore the exact already-validated comment as queued input so the
    // ordinary deferred admission path can recognize it. Do not copy the
    // refused successor's historical comments or continuation context.
    const payload = withQueuedCommentIdsInWakePayload({
      ...wake.payload,
      automaticRetryInputHold: { refusedRunId: run.id, sourceRunId, retryActionId: retry.id },
      executionWait: { reason: "automatic_retry_input_held",
        message: "Your connected message is saved. The earlier execution must be reconciled before continuation." },
    }, [commentId.data], { preserveSource: true });
    delete payload.coalescedIntoWakeupRequestId;
    delete payload.chatResume;
    await tx.update(agentWakeupRequests).set({
      status: "deferred_issue_execution", runId: null, claimedAt: null, finishedAt: null, error: null,
      payload, updatedAt: now,
    }).where(and(eq(agentWakeupRequests.companyId, run.companyId), eq(agentWakeupRequests.id, wake.id),
      eq(agentWakeupRequests.runId, run.id), eq(agentWakeupRequests.status, "coalesced")));
  }
}

export async function claimTaskRetryInput(tx: DbOrTransaction, input: {
  companyId: string; retryActionId: string; sourceActionIds: string[];
}) {
  if (!input.sourceActionIds.length) return;
  await tx.update(agentWakeupRequests).set({ status: "coalesced", updatedAt: new Date(),
    payload: sql`coalesce(${agentWakeupRequests.payload}, '{}'::jsonb) || ${JSON.stringify({
      coalescedIntoWakeupRequestId: input.retryActionId })}::jsonb`,
  }).where(and(eq(agentWakeupRequests.companyId, input.companyId),
    inArray(agentWakeupRequests.id, input.sourceActionIds), eq(agentWakeupRequests.status, "deferred_issue_execution"),
    isNull(agentWakeupRequests.runId),
    sql`${agentWakeupRequests.payload}->'automaticRetryInputHold' is null`));
}

export async function settleTaskRetryInput(tx: DbOrTransaction, input: { companyId: string; retryActionId: string; runId: string | null }) {
  if (!input.runId) return;
  await tx.update(agentWakeupRequests).set({ runId: input.runId, updatedAt: new Date() }).where(and(
    eq(agentWakeupRequests.companyId, input.companyId), eq(agentWakeupRequests.status, "coalesced"),
    isNull(agentWakeupRequests.runId),
    sql`${agentWakeupRequests.payload}->>'coalescedIntoWakeupRequestId' = ${input.retryActionId}`,
  ));
}

export async function releaseUnadmittedTaskRetryInput(db: Db, input: { companyId: string; retryActionId: string }) {
  await db.transaction(async tx => {
    const [snapshot] = await tx.select({ payload: chatActions.payload }).from(chatActions).where(and(
      eq(chatActions.companyId, input.companyId), eq(chatActions.id, input.retryActionId),
    ));
    const issueId = z.string().uuid().safeParse(snapshot?.payload.issueId);
    if (!issueId.success) return;
    const [issue] = await tx.select({ id: issues.id }).from(issues).where(and(
      eq(issues.companyId, input.companyId), eq(issues.id, issueId.data),
    )).for("update");
    if (!issue) return;
    const [action] = await tx.select().from(chatActions).where(and(eq(chatActions.companyId, input.companyId),
      eq(chatActions.id, input.retryActionId), eq(chatActions.kind, "failed_run_retry"),
      sql`${chatActions.payload}->>'issueId' = ${issue.id}`,
      inArray(chatActions.status, ["failed", "cancelled"]))).for("update");
    if (!action || typeof action.payload.taskRetryIntentId !== "string") return;
    const [receipt] = await tx.select({ runId: agentWakeupRequests.runId }).from(agentWakeupRequests).where(and(
      eq(agentWakeupRequests.companyId, input.companyId), eq(agentWakeupRequests.id, input.retryActionId),
    )).for("update");
    if (receipt?.runId) return;
    await notifyChatInboundWakeNotices(tx, { companyId: input.companyId, issueId: issue.id });
    await notifyDeferredExecutionWork(tx, { companyId: input.companyId });
    await tx.update(agentWakeupRequests).set({ status: "deferred_issue_execution", finishedAt: null,
      payload: sql`${agentWakeupRequests.payload} - 'coalescedIntoWakeupRequestId'`, updatedAt: new Date(),
    }).where(and(eq(agentWakeupRequests.companyId, input.companyId), eq(agentWakeupRequests.status, "coalesced"),
      isNull(agentWakeupRequests.runId),
      sql`${agentWakeupRequests.payload}->>'coalescedIntoWakeupRequestId' = ${input.retryActionId}`));
    const { settleRefusedTaskChatRetry } = await import("../task-retry.js");
    await settleRefusedTaskChatRetry(tx as unknown as Db, action);
  });
}
