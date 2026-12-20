import { count, eq } from "drizzle-orm";
import type { Db } from "@paperclipai/db";
import {
  agents,
  activityLog,
  assets,
  companies,
  agentApiKeys,
  agentRuntimeState,
  agentTaskSessions,
  agentWakeupRequests,
  approvals,
  approvalComments,
  budgetIncidents,
  budgetPolicies,
  cases,
  companyLogos,
  companyMemberships,
  companySecrets,
  companySkills,
  costEvents,
  decisionInvocations,
  documents,
  executionWorkspaces,
  financeEvents,
  goals,
  heartbeatRuns,
  heartbeatRunEvents,
  issueComments,
  issueReadStates,
  issues,
  invites,
  joinRequests,
  principalPermissionGrants,
  projects,
  routines,
  routineRevisions,
  routineRuns,
  routineTriggers,
} from "@paperclipai/db";
import { deleteCompany } from "./company-deletion.js";
import { notFound } from "../errors.js";

export type DeleteMode = "preview" | "soft" | "hard";

export interface DeletionPreviewTable {
  table: string;
  rows: number;
}

export interface DeletionPreview {
  companyId: string;
  companyName: string | null;
  mode: "preview";
  tables: DeletionPreviewTable[];
  totalRows: number;
}

export interface DeleteResult {
  companyId: string;
  mode: DeleteMode;
  deletedAt: Date | null;
}

/**
 * Dependent tables in the order they are removed by a hard delete. The caller
 * holds the company lock and removes dependent records before the company row
 * itself, so this same order describes what a preview would remove.
 */
const dependentTables = [
  { table: financeEvents, name: "financeEvents" },
  { table: decisionInvocations, name: "decisionInvocations" },
  { table: costEvents, name: "costEvents" },
  { table: budgetIncidents, name: "budgetIncidents" },
  { table: budgetPolicies, name: "budgetPolicies" },
  { table: cases, name: "cases" },
  { table: heartbeatRunEvents, name: "heartbeatRunEvents" },
  { table: agentTaskSessions, name: "agentTaskSessions" },
  { table: activityLog, name: "activityLog" },
  { table: issues, name: "issues" },
  { table: issueComments, name: "issueComments" },
  { table: approvalComments, name: "approvalComments" },
  { table: approvals, name: "approvals" },
  { table: issueReadStates, name: "issueReadStates" },
  { table: companySecrets, name: "companySecrets" },
  { table: joinRequests, name: "joinRequests" },
  { table: invites, name: "invites" },
  { table: principalPermissionGrants, name: "principalPermissionGrants" },
  { table: companyMemberships, name: "companyMemberships" },
  { table: companySkills, name: "companySkills" },
  { table: routineRuns, name: "routineRuns" },
  { table: routineTriggers, name: "routineTriggers" },
  { table: routineRevisions, name: "routineRevisions" },
  { table: routines, name: "routines" },
  { table: documents, name: "documents" },
  { table: companyLogos, name: "companyLogos" },
  { table: assets, name: "assets" },
  { table: goals, name: "goals" },
  { table: executionWorkspaces, name: "executionWorkspaces" },
  { table: projects, name: "projects" },
  { table: heartbeatRuns, name: "heartbeatRuns" },
  { table: agentWakeupRequests, name: "agentWakeupRequests" },
  { table: agentApiKeys, name: "agentApiKeys" },
  { table: agentRuntimeState, name: "agentRuntimeState" },
  { table: agents, name: "agents" },
] as const;

/**
 * Company deletion in three modes:
 *
 * - `preview` reports what a hard delete would remove, per table in dependency
 *   order, without mutating anything.
 * - `soft` marks the company deleted (`deleted_at`) and hides it from the
 *   company directory without removing any data.
 * - `hard` runs the dependency-order removal (delegates to `deleteCompany`).
 */
export class DeleteService {
  constructor(private readonly db: Db) {}

  async preview(companyId: string): Promise<DeletionPreview> {
    const [company] = await this.db
      .select({ id: companies.id, name: companies.name })
      .from(companies)
      .where(eq(companies.id, companyId));
    if (!company) throw notFound("Company not found");

    const tables: DeletionPreviewTable[] = [];
    let totalRows = 0;
    for (const { table, name } of dependentTables) {
      const [{ count: rows }] = await this.db
        .select({ count: count() })
        .from(table as any)
        .where(eq((table as any).companyId, companyId));
      const rowsCount = Number(rows ?? 0);
      tables.push({ table: name, rows: rowsCount });
      totalRows += rowsCount;
    }
    return { companyId, companyName: company.name, mode: "preview", tables, totalRows };
  }

  async softDelete(companyId: string, actorUserId?: string | null): Promise<DeleteResult> {
    const [updated] = await this.db
      .update(companies)
      .set({ deletedAt: new Date(), updatedAt: new Date() })
      .where(eq(companies.id, companyId))
      .returning();
    if (!updated) throw notFound("Company not found");
    return { companyId, mode: "soft", deletedAt: updated.deletedAt ?? null };
  }

  async hardDelete(companyId: string, actorUserId?: string | null): Promise<DeleteResult> {
    const deleted = await deleteCompany(this.db, companyId, actorUserId);
    if (!deleted) throw notFound("Company not found");
    return { companyId, mode: "hard", deletedAt: null };
  }
}
