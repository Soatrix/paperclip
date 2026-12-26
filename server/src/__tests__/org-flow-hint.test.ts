import { describe, expect, it, vi } from "vitest";
import { orgFlowHint } from "../realtime/org-flow-hint.js";
import { type AuthorizationActor } from "../services/authorization.js";
import { type Db } from "@paperclipai/db";

const companyId = "company-1";
const issueId = "11111111-1111-1111-1111-111111111111";
const parentId = "22222222-2222-2222-2222-222222222222";

const boardActor: AuthorizationActor = {
  type: "board",
  userId: "user-1",
  companyId,
};

const agentActor: AuthorizationActor = {
  type: "agent",
  agentId: "agent-1",
  companyId,
};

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

function issueEvent(action: string, details?: unknown, actorId?: string): Record<string, unknown> {
  return { action, entityType: "issue", entityId: issueId, actorId, details };
}

describe("orgFlowHint", () => {
  it("returns nothing for non-issue actions before any query", async () => {
    const db = makeDb(null);
    const result = await orgFlowHint(db, boardActor, companyId, { action: "issue.deleted", entityType: "issue", entityId: issueId });
    expect(result).toEqual({});
    expect(db.select).not.toHaveBeenCalled();
  });

  it("reassignment vs unrelated edit", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-a", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    // Unrelated edit: no assignee/status change in details
    let result = await orgFlowHint(db, boardActor, companyId, issueEvent("issue.updated", { changes: { description: { from: "x", to: "y" } } }));
    expect(result).toEqual({});
    // Reassignment: assignee changed in _previous
    result = await orgFlowHint(db, boardActor, companyId, issueEvent("issue.updated", {
      _previous: { assigneeAgentId: "agent-a", assigneeUserId: null },
      changes: { assigneeAgentId: { from: "agent-a", to: "agent-b" } },
    }));
    expect(result).toEqual({ orgFlow: { kind: "out", fromAgentId: "agent-a", toAgentId: "agent-b" } });
  });

  it("returns nothing when same agent at both ends", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-a", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    // Created by same agent who is assigned
    let result = await orgFlowHint(db, boardActor, companyId, issueEvent("issue.created"));
    expect(result).toEqual({});
    // Reassignment to same agent
    result = await orgFlowHint(db, boardActor, companyId, issueEvent("issue.updated", {
      _previous: { assigneeAgentId: "agent-a" },
      changes: { assigneeAgentId: { from: "agent-a", to: "agent-a" } },
    }));
    expect(result).toEqual({});
  });

  it("handles person vs system actor", async () => {
    // System-created task: createdByAgentId set
    const systemTask = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    let result = await orgFlowHint(makeDb(systemTask), boardActor, companyId, issueEvent("issue.created"));
    expect(result).toEqual({ orgFlow: { kind: "out", fromAgentId: "agent-a", toAgentId: "agent-b" } });

    // Person-created task: createdByUserId set, no createdByAgentId, no parent -> no requester agent
    const personTask = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: null, createdByUserId: "user-1", conversationAgentId: null, parentId: null, status: "backlog",
    };
    result = await orgFlowHint(makeDb(personTask), boardActor, companyId, issueEvent("issue.created"));
    expect(result).toEqual({});
  });

  it("falls back to parent assignee when task has no assignee", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: null, assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId, status: "backlog",
    };
    const parentRow = {
      id: parentId, companyId, assigneeAgentId: "agent-parent", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow, parentRow);
    const result = await orgFlowHint(db, boardActor, companyId, issueEvent("issue.created"));
    expect(result).toEqual({ orgFlow: { kind: "out", fromAgentId: "agent-a", toAgentId: "agent-parent" } });
  });

  it("uses the parent's assignee as requester for a person-created task", async () => {
    // Person-created task (no creating agent): the requester is the parent task's assignee.
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: null, createdByUserId: "user-1", conversationAgentId: null, parentId, status: "backlog",
    };
    const parentRow = {
      id: parentId, companyId, assigneeAgentId: "agent-parent", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow, parentRow);
    const result = await orgFlowHint(db, boardActor, companyId, issueEvent("issue.created"));
    expect(result).toEqual({ orgFlow: { kind: "out", fromAgentId: "agent-parent", toAgentId: "agent-b" } });
  });

  it("excludes agent chat (conversationAgentId set)", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: "chat-agent-1", parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, boardActor, companyId, issueEvent("issue.created"));
    expect(result).toEqual({});
  });

  it("returns nothing for non-board actors (viewer who cannot read)", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, agentActor, companyId, issueEvent("issue.created"));
    expect(result).toEqual({});
    expect(db.select).not.toHaveBeenCalled();
  });

  it("payload contains no extra fields", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, boardActor, companyId, issueEvent("issue.created"));
    expect(Object.keys(result)).toEqual(["orgFlow"]);
    const flow = result as { orgFlow: { kind: string; fromAgentId: string; toAgentId: string } };
    expect(Object.keys(flow.orgFlow)).toEqual(["kind", "fromAgentId", "toAgentId"]);
  });

  it("returns back when assigned back to creator", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-a", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, boardActor, companyId, issueEvent("issue.updated", {
      _previous: { assigneeAgentId: "agent-b" },
      changes: { assigneeAgentId: { from: "agent-b", to: "agent-a" } },
    }));
    expect(result).toEqual({ orgFlow: { kind: "back", fromAgentId: "agent-b", toAgentId: "agent-a" } });
  });

  it("returns out when reassigned away from creator", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-c", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, boardActor, companyId, issueEvent("issue.updated", {
      _previous: { assigneeAgentId: "agent-b" },
      changes: { assigneeAgentId: { from: "agent-b", to: "agent-c" } },
    }));
    expect(result).toEqual({ orgFlow: { kind: "out", fromAgentId: "agent-b", toAgentId: "agent-c" } });
  });

  it("moves back to the requester when the assignee sets done", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "done",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, boardActor, companyId, issueEvent("issue.updated", {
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
      const result = await orgFlowHint(db, boardActor, companyId, issueEvent("issue.updated", {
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
    const result = await orgFlowHint(db, boardActor, companyId, issueEvent("issue.updated", {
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
    const result = await orgFlowHint(db, boardActor, companyId, issueEvent("issue.updated", {
      _previous: { status: "in_progress" },
      changes: { status: { from: "in_progress", to: "done" } },
    }, "agent-c"));
    expect(result).toEqual({});
  });

  it("returns nothing when the assignee sets done on a task with no requester agent", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: null, createdByUserId: "user-1", conversationAgentId: null, parentId: null, status: "done",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, boardActor, companyId, issueEvent("issue.updated", {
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
    const result = await orgFlowHint(db, boardActor, companyId, issueEvent("issue.comment_added", { commentId: "comment-1" }, "agent-a"));
    expect(result).toEqual({ orgFlow: { kind: "out", fromAgentId: "agent-a", toAgentId: "agent-b" } });
  });

  it("comment by the assignee flows back to the requester", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, boardActor, companyId, issueEvent("issue.comment_added", { commentId: "comment-1" }, "agent-b"));
    expect(result).toEqual({ orgFlow: { kind: "back", fromAgentId: "agent-b", toAgentId: "agent-a" } });
  });

  it("comment by a third agent produces no hint", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, boardActor, companyId, issueEvent("issue.comment_added", { commentId: "comment-1" }, "agent-c"));
    expect(result).toEqual({});
  });

  it("comment with no performer produces no hint", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId: null, status: "backlog",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, boardActor, companyId, issueEvent("issue.comment_added", { commentId: "comment-1" }));
    expect(result).toEqual({});
  });

  it("lookup failure returns nothing and never blocks the event", async () => {
    const db = makeDb(null, null, true);
    const result = await orgFlowHint(db, boardActor, companyId, issueEvent("issue.created"));
    expect(result).toEqual({});
  });

  it("handles issue.child_created", async () => {
    const taskRow = {
      id: issueId, companyId, assigneeAgentId: "agent-b", assigneeUserId: null,
      createdByAgentId: "agent-a", createdByUserId: null, conversationAgentId: null, parentId, status: "backlog",
    };
    const db = makeDb(taskRow);
    const result = await orgFlowHint(db, boardActor, companyId, issueEvent("issue.child_created"));
    expect(result).toEqual({ orgFlow: { kind: "out", fromAgentId: "agent-a", toAgentId: "agent-b" } });
  });
});
