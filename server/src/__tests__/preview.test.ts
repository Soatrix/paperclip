import { describe, expect, it, vi } from "vitest";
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
import { createPreviewService } from "../services/preview.js";

const RESOURCE_TABLES = [
  agents, assets, companyMemberships, companySecrets, documents, goals,
  heartbeatRuns, issues, projects, routines,
];

function buildDb(
  foundCompany: { id: string; name: string } | null,
  counts: number[],
): Db {
  const countByTable = new Map<unknown, number>(RESOURCE_TABLES.map((table, i) => [table, counts[i]]));
  const db = {
    select: vi.fn().mockImplementation(() => ({
      from: vi.fn().mockImplementation((table: unknown) => ({
        where: vi.fn().mockImplementation(() => {
          if (table === companies) return Promise.resolve(foundCompany ? [foundCompany] : []);
          return Promise.resolve([{ count: String(countByTable.get(table) ?? 0) }]);
        }),
      })),
    })),
  } as unknown as Db;
  return db;
}

describe("PreviewService", () => {
  it("reports the deletion impact for a company with dependents", async () => {
    const db = buildDb({ id: "c-1", name: "Acme" }, [2, 0, 3, 1, 0, 4, 0, 0, 1, 0]);
    const service = createPreviewService(db);
    const report = await service.getDeletionImpact({ companyId: "c-1" });
    expect(report).toEqual({
      companyId: "c-1",
      companyName: "Acme",
      impact: [
        { kind: "agents", count: 2 },
        { kind: "issues", count: 3 },
        { kind: "assets", count: 1 },
        { kind: "memberships", count: 4 },
        { kind: "routines", count: 1 },
      ],
      total: 11,
      hasDependents: true,
    });
  });

  it("returns null when the company does not exist", async () => {
    const db = buildDb(null, []);
    const service = createPreviewService(db);
    expect(await service.getDeletionImpact({ companyId: "nope" })).toBeNull();
  });

  it("reports zero impact when a company has no dependents", async () => {
    const db = buildDb({ id: "c-2", name: "Empty" }, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const service = createPreviewService(db);
    const report = await service.getDeletionImpact({ companyId: "c-2" });
    expect(report).not.toBeNull();
    expect(report!.impact).toEqual([]);
    expect(report!.total).toBe(0);
    expect(report!.hasDependents).toBe(false);
  });
});
