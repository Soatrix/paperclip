import {
  browserUseBrowsers,
  browserUseRuns,
  browserUseSessions,
  browserUseSettings,
  companySkillTestRuns,
  completionContracts,
  decisionArchiveNotificationOutbox,
  decisionBundles,
  decisionQueueItems,
  decisionQueues,
  decisionRetention,
  decisionTriage,
  decisionTriageEvents,
  decisions,
  grokBotRoutines,
  inboxDismissals,
  managedAgentProfiles,
  nativeRunFinalizations,
  nativeRunResults,
  statusDecisionEffects,
  statusDecisions,
  workAssessments,
  workspaceRuntimeServices,
} from "@paperclipai/db";
import { eq, getTableName } from "drizzle-orm";
import type { CompanyDeletionParticipant } from "../lib/company-deletion.js";

/**
 * Records whose foreign keys to runs, issues, agents, secrets or the company
 * neither cascade nor clear. One row left in any of them rolls back the whole
 * company deletion, so they go first, children before parents.
 */
const RESTRICTING_TABLES = [
  decisionTriageEvents,
  decisionTriage,
  decisionRetention,
  decisionArchiveNotificationOutbox,
  decisionQueueItems,
  decisionQueues,
  decisions,
  decisionBundles,
  nativeRunFinalizations,
  statusDecisionEffects,
  statusDecisions,
  workAssessments,
  nativeRunResults,
  completionContracts,
  browserUseRuns,
  browserUseBrowsers,
  browserUseSessions,
  browserUseSettings,
  companySkillTestRuns,
  managedAgentProfiles,
  grokBotRoutines,
  workspaceRuntimeServices,
  inboxDismissals,
] as const;

export const RESTRICTING_TABLE_NAMES = RESTRICTING_TABLES.map((table) => getTableName(table));

export const restrictingRecordsCompanyDeletion: CompanyDeletionParticipant = {
  async deleteCompanyData(tx, companyId) {
    for (const table of RESTRICTING_TABLES) {
      await tx.delete(table).where(eq(table.companyId, companyId));
    }
  },
};
