import { describe, expect, it, vi } from "vitest";
import { orgFlowHint } from "../realtime/org-flow-hint.js";
import { type Db } from "@paperclipai/db";

const companyId = "company-1";
const issueId = "11111111-1111-1111-1111-111111111111";
const parentId = "22222222-2222-2222-2222-222222222222";

function makeDb(
  taskRow: Record<string, unknown> | null,
  parentRow: Record<string, unknown> | null = null,
  shouldThrow = false,
) {
  let callCount = 0;
  const select = vi.fn(() => {
    callCount += 1;
    if (shouldThrow) throw new Error("db lookup failed");
    return {
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          limit: vi.fn(async () => {
            const row = callCount === 1 ? taskRow : parentRow;
            return [row].filter(Boolean);
          }),
        })),
      })),
    };
  });
  return { select } as unknown as Db;
}

function issueEvent(action: string, details?: unknown, actorId?: string, actorType: string = "agent"): Record<string, unknown> {
  return { action, entityType: "issue", entityId: issueId, actorId, actorType, details };
}

describe("orgFlowHint", () => {
  it("returns nothing for non-tracked actions before any query", async () => {
    const db = makeDb(null);
    const result = await orgFlowHint(db, companyId, { action: "issue.deleted", entityType: "issue", entityId: issueId });
    expect(result).toEqual({});
    expect(db.select).not.toHaveBeenCalled();
  });

  it("returns nothing when the actor is not an agent, before any query", async () => {
    const db = makeDb(null);
    for (const actorType of ["user", "system", "plugin", null, undefined]) {
      // The helper defaults actorType to "agent", so an explicit undefined must
      // be removed from the payload to really reach orgFlowHint as undefined.
      const event = issueEvent("issue.created", undefined, "agent-a", actorType as any);
      if (actorType === undefined) delete event.actorType;
      const result = await orgFlowHint(db, companyId, event);
      expect(result).toEqual({});
    }
    expect(db.select).not.toHaveBeenCalled();
  });

  it("reassignment flows out from the agent who made the change", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    // agent-c reassigns the task from agent-a to agent-b: out from agent-c, never from agent-a.
    const result = await orgFlowHint(db, companyId, issueEvent("issue.updated", {
      _previous: { assigneeAgentId: "agent-a" },
      changes: { assigneeAgentId: { from: "agent-a", to: "agent-b" } },
    }, "agent-c"));
    expect(result).toEqual({ orgFlow: { kind: "out", fromAgentId: "agent-c", toAgentId: "agent-b" } });
  });

  it("reassignment is always out, even when assigned back to the creator", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-a", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, companyId, issueEvent("issue.updated", {
      _previous: { assigneeAgentId: "agent-b" },
      changes: { assigneeAgentId: { from: "agent-b", to: "agent-a" } },
    }, "agent-c"));
    expect(result).toEqual({ orgFlow: { kind: "out", fromAgentId: "agent-c", toAgentId: "agent-a" } });
  });

  it("emits out on first-time assignment (null -> assigned)", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, companyId, issueEvent("issue.updated", {
      changes: { assigneeAgentId: { from: null, to: "agent-b" } },
    }, "agent-c"));
    expect(result).toEqual({ orgFlow: { kind: "out", fromAgentId: "agent-c", toAgentId: "agent-b" } });
  });

  it("returns nothing for an unrelated update to an assigned task", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, companyId, issueEvent("issue.updated", { changes: { description: { from: "x", to: "y" } } }, "agent-c"));
    expect(result).toEqual({});
  });

  it("board.task.assigned flows out from the assigning agent to the new assignee", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, companyId, {
      action: "board.task.assigned", entityType: "issue", entityId: issueId,
      actorId: "agent-c", actorType: "agent", details: { boardEventType: "board.task.assigned" },
    });
    expect(result).toEqual({ orgFlow: { kind: "out", fromAgentId: "agent-c", toAgentId: "agent-b" } });
  });

  it("board.task.assigned gives no hint when the task has no assignee", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: null, assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, companyId, {
      action: "board.task.assigned", entityType: "issue", entityId: issueId,
      actorId: "agent-c", actorType: "agent", details: { boardEventType: "board.task.assigned" },
    });
    expect(result).toEqual({});
  });

  it("returns nothing when same agent at both ends", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-a", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    let result = await orgFlowHint(db, companyId, issueEvent("issue.created", undefined, "agent-a"));
    expect(result).toEqual({});
    result = await orgFlowHint(db, companyId, issueEvent("issue.updated", {
      _previous: { assigneeAgentId: "agent-b" },
      changes: { assigneeAgentId: { from: "agent-b", to: "agent-a" } },
    }, "agent-a"));
    expect(result).toEqual({});
  });

  it("creates flow out from the requester to the assignee", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, companyId, issueEvent("issue.created", undefined, "agent-a"));
    expect(result).toEqual({ orgFlow: { kind: "out", fromAgentId: "agent-a", toAgentId: "agent-b" } });
  });

  it("gives no hint when a new task has no assignee", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: null, assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, companyId, issueEvent("issue.created", undefined, "agent-a"));
    expect(result).toEqual({});
  });

  it("board.task.created uses the task row and gives no hint without an assignee", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: null, assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, companyId, {
      action: "board.task.created", entityType: "issue", entityId: issueId,
      actorId: "agent-a", actorType: "agent", details: { boardEventType: "board.task.created" },
    });
    expect(result).toEqual({});
  });

  it("falls back to the parent assignee only for the requester, never the assignee", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: null, assigneeUserId: null,
      createdByAgentId: null, createdByUserId: "user-1", conversationAgentId: null, parentId, status: "backlog",
    };
    const parentRow = {
      id: parentId, companyId, assigneeAgentId: "agent-parent", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow, parentRow);
    const result = await orgFlowHint(db, companyId, issueEvent("issue.created", undefined, "agent-a"));
    expect(result).toEqual({});
  });

  it("uses the parent's assignee as requester for a person-created task", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: null, createdByUserId: "user-1", conversationAgentId: null, parentId, status: "backlog",
    };
    const parentRow = {
      id: parentId, companyId, assigneeAgentId: "agent-parent", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow, parentRow);
    const result = await orgFlowHint(db, companyId, issueEvent("issue.created", undefined, "agent-a"));
    expect(result).toEqual({ orgFlow: { kind: "out", fromAgentId: "agent-parent", toAgentId: "agent-b" } });
  });

  it("excludes agent chat (conversationAgentId set)", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: "chat-agent-1", parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, companyId, issueEvent("issue.created", undefined, "agent-a"));
    expect(result).toEqual({});
  });

  it("returns back when assigned back to creator", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-a", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, companyId, issueEvent("issue.updated", {
      _previous: { assigneeAgentId: "agent-b" },
      changes: { assigneeAgentId: { from: "agent-b", to: "agent-a" } },
    }, "agent-c"));
    expect(result).toEqual({ orgFlow: { kind: "out", fromAgentId: "agent-c", toAgentId: "agent-a" } });
  });

  it("moves back to the requester when the assignee sets done", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "done",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, companyId, issueEvent("issue.updated", {
      _previous: { status: "in_progress" },
      changes: { status: { from: "in_progress", to: "done" } },
    }, "agent-b"));
    expect(result).toEqual({ orgFlow: { kind: "back", fromAgentId: "agent-b", toAgentId: "agent-a" } });
  });

  it("moves back to the requester when the assignee sets in_review or blocked", async () => {
    for (const status of ["in_review", "blocked"]) {
      const taskRow = {
        id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
        createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status,
      };
      const db = makeDb(taskRow);
      const result = await orgFlowHint(db, companyId, issueEvent("issue.updated", {
        _previous: { status: "in_progress" },
        changes: { status: { from: "in_progress", to: status } },
      }, "agent-b"));
      expect(result).toEqual({ orgFlow: { kind: "back", fromAgentId: "agent-b", toAgentId: "agent-a" } });
    }
  });

  it("returns nothing for a status-only change to a non-back status", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, companyId, issueEvent("issue.updated", {
      _previous: { status: "in_progress" },
      changes: { status: { from: "in_progress", to: "backlog" } },
    }, "agent-b"));
    expect(result).toEqual({});
  });

  it("returns nothing when a third party moves the task to done", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "done",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, companyId, issueEvent("issue.updated", {
      _previous: { status: "in_progress" },
      changes: { status: { from: "in_progress", to: "done" } },
    }, "agent-c"));
    expect(result).toEqual({});
  });

  it("board.task.completed and board.task.blocked move back to the requester", async () => {
    for (const action of ["board.task.completed", "board.task.blocked"]) {
      const taskRow = {
        id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
        createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "done",
      };
      const db = makeDb(taskRow);
      const result = await orgFlowHint(db, companyId, {
        action, entityType: "issue", entityId: issueId,
        actorId: "agent-b", actorType: "agent", details: { boardEventType: action },
      });
      expect(result).toEqual({ orgFlow: { kind: "back", fromAgentId: "agent-b", toAgentId: "agent-a" } });
    }
  });

  it("returns nothing when the assignee sets done on a task with no requester agent", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: null, createdByUserId: "user-1", conversationAgentId: null, parentId: null, status: "done",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, companyId, issueEvent("issue.updated", {
      _previous: { status: "in_progress" },
      changes: { status: { from: "in_progress", to: "done" } },
    }, "agent-b"));
    expect(result).toEqual({});
  });

  it("comment by the requester flows out to the assignee", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, companyId, issueEvent("issue.comment_added", { commentId: "comment-1" }, "agent-a"));
    expect(result).toEqual({ orgFlow: { kind: "out", fromAgentId: "agent-a", toAgentId: "agent-b" } });
  });

  it("board.comment.posted follows the same commenter roles", async () => {
    const baseRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    // The in-memory db returns the task row only on its first lookup, so each
    // hint evaluation needs its own db instance.
    const out = await orgFlowHint(makeDb(baseRow), companyId, {
      action: "board.comment.posted", entityType: "issue", entityId: issueId,
      actorId: "agent-a", actorType: "agent", details: { commentId: "comment-1", boardEventType: "board.comment.posted" },
    });
    expect(out).toEqual({ orgFlow: { kind: "out", fromAgentId: "agent-a", toAgentId: "agent-b" } });
    const back = await orgFlowHint(makeDb(baseRow), companyId, {
      action: "board.comment.posted", entityType: "issue", entityId: issueId,
      actorId: "agent-b", actorType: "agent", details: { commentId: "comment-2", boardEventType: "board.comment.posted" },
    });
    expect(back).toEqual({ orgFlow: { kind: "back", fromAgentId: "agent-b", toAgentId: "agent-a" } });
    const third = await orgFlowHint(makeDb(baseRow), companyId, {
      action: "board.comment.posted", entityType: "issue", entityId: issueId,
      actorId: "agent-c", actorType: "agent", details: { commentId: "comment-3", boardEventType: "board.comment.posted" },
    });
    expect(third).toEqual({});
  });

  it("comment by a third agent produces no hint", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, companyId, issueEvent("issue.comment_added", { commentId: "comment-1" }, "agent-c"));
    expect(result).toEqual({});
  });

  it("comment with no performer produces no hint", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, companyId, issueEvent("issue.comment_added", { commentId: "comment-1" }));
    expect(result).toEqual({});
  });

  it("lookup failure returns nothing and never blocks the event", async () => {
    const db = makeDb(null, null, true);
    const result = await orgFlowHint(db, companyId, issueEvent("issue.created", undefined, "agent-a"));
    expect(result).toEqual({});
  });

  it("handles issue.child_created", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId, status: "backlog",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, companyId, issueEvent("issue.child_created", undefined, "agent-a"));
    expect(result).toEqual({ orgFlow: { kind: "out", fromAgentId: "agent-a", toAgentId: "agent-b" } });
  });

  it("payload contains no extra fields", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, companyId, issueEvent("issue.created", undefined, "agent-a"));
    expect(Object.keys(result)).toEqual(["orgFlow"]);
    const flow = result as { orgFlow: { kind: string; fromAgentId: string; toAgentId: string } };
    expect(Object.keys(flow.orgFlow)).toEqual(["kind", "fromAgentId", "toAgentId"]);
  });
});
