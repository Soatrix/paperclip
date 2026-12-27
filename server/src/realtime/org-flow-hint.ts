import { and, eq } from "drizzle-orm";
import { issues, type Db } from "@paperclipai/db";
import { sharedDeliveryRead, type LiveDeliveryReads } from "./live-event-delivery.js";

/**
 * Org flow hint: discloses whether a task is flowing out of or back into its
 * creating agent's context, based only on assignee/creator fields read from
 * the task row after authorization. Never sends titles, comments, parent ids
 * or raw activity details.
 *
 * A hint is emitted only when the event's actor is an agent
 * (`payload.actorType === "agent"`): changes by people, routines or the
 * system produce no hint. At most two indexed lookups per delivery; a failed
 * lookup returns {} without blocking the event.
 */
const ORG_FLOW_ACTIONS = new Set([
  "issue.created",
  "issue.child_created",
  "issue.updated",
  "issue.comment_added",
  // Board (headless) names for the same lifecycle changes. Their details do
  // not carry assignees, so the task row is used instead.
  "board.task.assigned",
  "board.task.created",
  "board.task.completed",
  "board.task.blocked",
  "board.comment.posted",
]);

// Statuses an assignee can move their own task to, sending it back to the requester.
const BACK_STATUSES = new Set(["in_review", "done", "blocked"]);

const ASSIGNEE_OR_STATUS_FIELDS = ["assigneeAgentId", "assigneeUserId", "status"];

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** Details are used only as a gate: did assignee or status really change? */
function assigneeOrStatusChanged(details: unknown): boolean {
  const record = asRecord(details);
  if (!record) return false;
  const changes = asRecord(record.changes);
  const previous = asRecord(record._previous);
  for (const field of ASSIGNEE_OR_STATUS_FIELDS) {
    if (changes && Object.hasOwn(changes, field)) return true;
    if (previous && Object.hasOwn(previous, field)) return true;
    if (Object.hasOwn(record, field)) return true;
  }
  return false;
}

function recordString(record: Record<string, unknown> | null, field: string): string | null {
  const value = record?.[field];
  return typeof value === "string" ? value : null;
}

function changesPair(record: Record<string, unknown> | null, field: string): { from: string | null; to: string | null } {
  const value = asRecord(record?.[field]);
  return { from: recordString(value, "from"), to: recordString(value, "to") };
}

export async function orgFlowHint(
  db: Db,
  companyId: string,
  payload: Record<string, unknown>,
  reads?: LiveDeliveryReads,
): Promise<{ orgFlow: { kind: "out" | "back"; fromAgentId: string; toAgentId: string } } | {}> {
  // 1. Filter actions — return before any query.
  const action = typeof payload.action === "string" ? payload.action : null;
  if (!action || !ORG_FLOW_ACTIONS.has(action)) return {};

  // 2. Agent actors only. The browser-board connection restriction is gone:
  //    changes by people, routines and the system still produce a hint when
  //    the event's actor is an agent, and nothing does otherwise.
  if (typeof payload.actorType !== "string" || payload.actorType !== "agent") return {};

  // 3. For updates, require details to show assignee or status really changed.
  //    Comments are eligible on their own: the hint comes from the commenter role.
  if (action === "issue.updated" && !assigneeOrStatusChanged(payload.details)) return {};

  // 4. Resolve the issue id from the payload.
  const issueId =
    payload.entityType === "issue" && typeof payload.entityId === "string"
      ? payload.entityId
      : typeof payload.issueId === "string" ? payload.issueId : null;
  if (!issueId) return {};

  // 5. Lookup 1 (indexed: companyId + id): read the task row.
  let task: {
    assigneeAgentId: string | null;
    createdByAgentId: string | null;
    conversationAgentId: string | null;
    parentId: string | null;
    status: string | null;
  } | undefined;
  try {
    const rows = await sharedDeliveryRead(reads, `org-flow:${issueId}`, async () =>
      db.select({
        assigneeAgentId: issues.assigneeAgentId,
        createdByAgentId: issues.createdByAgentId,
        conversationAgentId: issues.conversationAgentId,
        parentId: issues.parentId,
        status: issues.status,
      })
        .from(issues)
        .where(and(eq(issues.companyId, companyId), eq(issues.id, issueId)))
        .limit(1));
    task = rows[0];
  } catch {
    return {};
  }
  if (!task) return {};

  // 6. Agent chat excluded.
  if (task.conversationAgentId) return {};

  // 7. Requester (the creating agent; else the parent task's assignee) and the
  //    task's assignee, both from the task row.
  let requesterId: string | null = task.createdByAgentId ?? null;
  let assigneeId: string | null = task.assigneeAgentId ?? null;

  // 8. Parent fallback (lookup 2, indexed): fills only a missing requester
  //    from the parent task's assignee — never a missing assignee. An
  //    unassigned task gives no hint.
  const parentId = task.parentId;
  if (parentId && requesterId === null) {
    try {
      const parentRows = await sharedDeliveryRead(reads, `org-flow-parent:${parentId}`, async () =>
        db.select({ assigneeAgentId: issues.assigneeAgentId })
          .from(issues)
          .where(and(eq(issues.companyId, companyId), eq(issues.id, parentId)))
          .limit(1));
      requesterId = parentRows[0]?.assigneeAgentId ?? null;
    } catch {
      // leave the requester missing
    }
  }

  // The performer of the event, carried on the activity payload (actorId).
  const performerId = typeof payload.actorId === "string" ? payload.actorId : null;
  const createdByAgentId = task.createdByAgentId ?? null;

  let fromAgentId: string | null = null;
  let toAgentId: string | null = null;
  let kind: "out" | "back" | null = null;

  if (action === "issue.created" || action === "issue.child_created" || action === "board.task.created") {
    // The task flows from its requester to its assignee. No assignee: no hint.
    if (!assigneeId) return {};
    fromAgentId = requesterId;
    toAgentId = assigneeId;
    kind = assigneeId === createdByAgentId ? "back" : "out";
  } else if (action === "issue.updated") {
    const details = asRecord(payload.details);
    const previous = asRecord(details?._previous);
    const changes = asRecord(details?.changes);
    const changesAssignee = changes ? changesPair(changes, "assigneeAgentId") : { from: null, to: null };
    // An assignment counts only when the event's own details show the assignee
    // changing (including null -> assigned). A status-only update on an already
    // assigned task must never count as an assignment; do not fall back to the
    // task row's current assignee.
    const assigneeChanged = changesAssignee.to !== null && changesAssignee.to !== changesAssignee.from;
    if (performerId && assigneeChanged) {
      fromAgentId = performerId;
      toAgentId = changesAssignee.to;
      kind = "out";
    } else if (
      performerId
      && performerId === task.assigneeAgentId
      && task.assigneeAgentId
      && requesterId
      && task.assigneeAgentId !== requesterId
      && BACK_STATUSES.has(task.status ?? "")
    ) {
      // The assignee moved their own task to a back status: back to the requester.
      fromAgentId = task.assigneeAgentId;
      toAgentId = requesterId;
      kind = "back";
    } else {
      return {};
    }
  } else if (action === "board.task.assigned") {
    // The task row carries the new assignee; the details do not. Assigning to a
    // task that had no assignee gives no hint; kind is always out.
    if (!assigneeId) return {};
    fromAgentId = performerId;
    toAgentId = assigneeId;
    kind = "out";
  } else if (action === "board.task.completed" || action === "board.task.blocked") {
    // The assignee sent their own task back to the requester.
    if (
      performerId
      && performerId === task.assigneeAgentId
      && task.assigneeAgentId
      && requesterId
      && task.assigneeAgentId !== requesterId
    ) {
      fromAgentId = task.assigneeAgentId;
      toAgentId = requesterId;
      kind = "back";
    } else {
      return {};
    }
  } else {
    // issue.comment_added / board.comment.posted: hint by commenter role.
    if (performerId && requesterId && performerId === requesterId && assigneeId && performerId !== assigneeId) {
      // The requester commented on their task: out from the requester to the assignee.
      fromAgentId = requesterId;
      toAgentId = assigneeId;
      kind = "out";
    } else if (performerId && assigneeId && performerId === assigneeId && requesterId && performerId !== requesterId) {
      // The assignee commented on their own task: back from the assignee to the requester.
      fromAgentId = assigneeId;
      toAgentId = requesterId;
      kind = "back";
    } else {
      return {};
    }
  }

  // 9. Same agent at both ends, or missing ids — no flow to report.
  if (!fromAgentId || !toAgentId || fromAgentId === toAgentId) return {};

  return { orgFlow: { kind, fromAgentId, toAgentId } };
}
