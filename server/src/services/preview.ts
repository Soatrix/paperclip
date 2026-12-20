import type { Db } from "@paperclipai/db";
import {
  agents,
  assets,
  companies,
  companyMemberships,
  companySecrets,
  documents,
  goals,
  heartbeatRuns,
  issues,
  projects,
  routines,
} from "@paperclipai/db";
import { count, eq } from "drizzle-orm";

/** A single resource kind that would be affected by deleting a company. */
export interface DeletionImpactEntry {
  kind: string;
  count: number;
}

/** Preflight report of what would be impacted by permanently deleting a company. */
export interface DeletionImpactReport {
  companyId: string;
  companyName: string | null;
  impact: DeletionImpactEntry[];
  total: number;
  hasDependents: boolean;
}

/** Tables scanned when computing a company deletion impact report. */
const DEPENDENT_RESOURCES: { kind: string; table: unknown; companyColumn: unknown }[] = [
  { kind: "agents", table: agents, companyColumn: agents.companyId },
  { kind: "projects", table: projects, companyColumn: projects.companyId },
  { kind: "issues", table: issues, companyColumn: issues.companyId },
  { kind: "assets", table: assets, companyColumn: assets.companyId },
  { kind: "secrets", table: companySecrets, companyColumn: companySecrets.companyId },
  { kind: "memberships", table: companyMemberships, companyColumn: companyMemberships.companyId },
  { kind: "runs", table: heartbeatRuns, companyColumn: heartbeatRuns.companyId },
  { kind: "goals", table: goals, companyColumn: goals.companyId },
  { kind: "routines", table: routines, companyColumn: routines.companyId },
  { kind: "documents", table: documents, companyColumn: documents.companyId },
];

export function createPreviewService(db: Db) {
  async function countCompanyRows(table: unknown, companyColumn: unknown, companyId: string): Promise<number> {
    const [row] = await db.select({ count: count() }).from(table as any).where(eq(companyColumn as any, companyId));
    return Number(row?.count ?? 0);
  }

  async function getDeletionImpact(input: { companyId: string }): Promise<DeletionImpactReport | null> {
    const { companyId } = input;

    const [company] = await db
      .select({ id: companies.id, name: companies.name })
      .from(companies)
      .where(eq(companies.id, companyId));
    if (!company) return null;

    const impact: DeletionImpactEntry[] = [];
    let total = 0;
    for (const { kind, table, companyColumn } of DEPENDENT_RESOURCES) {
      const countValue = await countCompanyRows(table, companyColumn, companyId);
      if (countValue > 0) impact.push({ kind, count: countValue });
      total += countValue;
    }

    return {
      companyId,
      companyName: company.name,
      impact,
      total,
      hasDependents: total > 0,
    };
  }

  return { getDeletionImpact };
}

export type PreviewService = ReturnType<typeof createPreviewService>;
