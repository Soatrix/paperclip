import { and, eq } from "drizzle-orm";
import { issues, type Db } from "@paperclipai/db";
import { type AuthorizationActor } from "../services/authorization.js";
import { sharedDeliveryRead, type LiveDeliveryReads } from "./live-event-delivery.js";

/**
 * Org flow hint: discloses whether a task is flowing out of or back into its
 * creating agent's context, based only on assignee/creator fields read from
 * the task row after authorization. Never sends titles, comments, parent ids
 * or raw activity details.
 */
const ORG_FLOW_ACTIONS = new Set(["issue.created", "issue.child_created", "issue.updated", "issue.comment_added"]);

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
  actor: AuthorizationActor,
  companyId: string,
  payload: Record<string, unknown>,
  reads?: LiveDeliveryReads,
): Promise<{ orgFlow: { kind: "out" | "back"; fromAgentId: string; toAgentId: string } } | {}> {
  // 1. Filter actions — return before any query.
  const action = typeof payload.action === "string" ? payload.action : null;
  if (!action || !ORG_FLOW_ACTIONS.has(action)) return {};

  // 2. For updates, require details to show assignee or status really changed.
  //    Comments are eligible on their own: the hint comes from the commenter role.
  if (action === "issue.updated" && !assigneeOrStatusChanged(payload.details)) return {};

  // 3. Browser-board connections only.
  if (actor.type !== "board") return {};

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

  // 7. Requester (the creating agent; else the parent task's assignee) and the task's assignee.
  let requesterId: string | null = task.createdByAgentId ?? null;
  let assigneeId: string | null = task.assigneeAgentId ?? null;

  // 8. Parent fallback (lookup 2, indexed): one shared lookup fills both the
  //    missing requester and/or missing assignee from the parent's assignee.
  const parentId = task.parentId;
  if (parentId && (requesterId === null || assigneeId === null)) {
    try {
      const parentRows = await sharedDeliveryRead(reads, `org-flow-parent:${parentId}`, async () =>
        db.select({ assigneeAgentId: issues.assigneeAgentId })
          .from(issues)
          .where(and(eq(issues.companyId, companyId), eq(issues.id, parentId)))
          .limit(1));
      const parentAssignee = parentRows[0]?.assigneeAgentId ?? null;
      if (requesterId === null) requesterId = parentAssignee;
      if (assigneeId === null) assigneeId = parentAssignee;
    } catch {
      // leave missing ids as null
    }
  }

  // The performer of the event, carried on the activity payload (actorId).
  const performerId = typeof payload.actorId === "string" ? payload.actorId : null;
  const createdByAgentId = task.createdByAgentId ?? null;

  let fromAgentId: string | null = null;
  let toAgentId: string | null = null;
  let kind: "out" | "back" | null = null;

  if (action === "issue.created" || action === "issue.child_created") {
    // The task flows from its requester to its assignee.
    fromAgentId = requesterId;
    toAgentId = assigneeId;
    kind = assigneeId === createdByAgentId ? "back" : "out";
  } else if (action === "issue.updated") {
    const details = asRecord(payload.details);
    const previous = asRecord(details?._previous);
    const changes = asRecord(details?.changes);
    const changesAssignee = changes ? changesPair(changes, "assigneeAgentId") : { from: null, to: null };
    const prevAssignee = recordString(previous, "assigneeAgentId") ?? changesAssignee.from;
    const nextAssignee = changesAssignee.to ?? task.assigneeAgentId ?? null;

    if (prevAssignee && nextAssignee && prevAssignee !== nextAssignee) {
      // Reassignment: out from the previous assignee to the new assignee.
      fromAgentId = prevAssignee;
      toAgentId = nextAssignee;
      kind = nextAssignee === createdByAgentId ? "back" : "out";
    } else if (
      performerId
      && performerId === task.assigneeAgentId
      && task.assigneeAgentId
      && requesterId
      && task.assigneeAgentId !== requesterId
      && BACK_STATUSES.has(task.status ?? "")
    ) {
      // The assignee moved their own task to a back status: back from the assignee to the requester.
      fromAgentId = task.assigneeAgentId;
      toAgentId = requesterId;
      kind = "back";
    } else {
      return {};
    }
  } else {
    // issue.comment_added: hint by commenter role.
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
