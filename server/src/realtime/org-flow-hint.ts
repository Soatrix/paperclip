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

  // 2. For updates/comments, require details to show assignee or status really changed.
  if ((action === "issue.updated" || action === "issue.comment_added") && !assigneeOrStatusChanged(payload.details)) {
    return {};
  }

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
    assigneeUserId: string | null;
    createdByAgentId: string | null;
    createdByUserId: string | null;
    conversationAgentId: string | null;
    parentId: string | null;
  } | undefined;
  try {
    const rows = await sharedDeliveryRead(reads, `org-flow:${issueId}`, async () =>
      db.select({
        assigneeAgentId: issues.assigneeAgentId,
        assigneeUserId: issues.assigneeUserId,
        createdByAgentId: issues.createdByAgentId,
        createdByUserId: issues.createdByUserId,
        conversationAgentId: issues.conversationAgentId,
        parentId: issues.parentId,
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

  // 7. Determine fromAgentId / toAgentId from the task row (and details for previous assignee).
  let fromAgentId: string | null = null;
  let toAgentId: string | null = null;

  if (action === "issue.created" || action === "issue.child_created") {
    fromAgentId = task.createdByAgentId ?? null;
    toAgentId = task.assigneeAgentId ?? null;
  } else {
    // issue.updated or issue.comment_added: previous assignee comes from details.
    const details = asRecord(payload.details);
    const previous = asRecord(details?._previous);
    const changes = asRecord(details?.changes);
    const changesAssignee = asRecord(changes?.assigneeAgentId);
    fromAgentId =
      (previous && typeof previous.assigneeAgentId === "string" ? previous.assigneeAgentId : null)
      ?? (changesAssignee && typeof changesAssignee.from === "string" ? changesAssignee.from : null);
    toAgentId =
      (changesAssignee && typeof changesAssignee.to === "string" ? changesAssignee.to : null)
      ?? task.assigneeAgentId ?? null;
  }

  // 8. Parent fallback (lookup 2, indexed): if no assignee on the task, use the parent's assignee.
  // Capture in a const so the type stays narrowed inside the sharedDeliveryRead callback.
  const parentId = task.parentId;
  if (!toAgentId && parentId) {
    try {
      const parentRows = await sharedDeliveryRead(reads, `org-flow-parent:${parentId}`, async () =>
        db.select({ assigneeAgentId: issues.assigneeAgentId })
          .from(issues)
          .where(and(eq(issues.companyId, companyId), eq(issues.id, parentId)))
          .limit(1));
      toAgentId = parentRows[0]?.assigneeAgentId ?? null;
    } catch {
      // leave toAgentId as null
    }
  }

  // 9. Same agent at both ends, or missing ids — no flow to report.
  if (!fromAgentId || !toAgentId || fromAgentId === toAgentId) return {};

  // 10. Kind: "back" when assigned back to its creator, otherwise "out".
  const kind = toAgentId === task.createdByAgentId ? "back" : "out";

  return { orgFlow: { kind, fromAgentId, toAgentId } };
}
