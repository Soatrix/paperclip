import { Router } from "express";
import type { Db } from "@paperclipai/db";
import { notFound } from "../errors.js";
import { assertCompanyAccess, assertBoard } from "./authz.js";
import { createPreviewService } from "../services/preview.js";

export function previewDeletionRoutes(db: Db) {
  const router = Router();
  const service = createPreviewService(db);

  /** Preflight deletion impact report for a company. Read-only: no data is deleted. */
  router.post("/companies/:companyId/preview-deletion", async (req, res) => {
    const companyId = req.params.companyId as string;
    assertCompanyAccess(req, companyId);
    assertBoard(req);

    const report = await service.getDeletionImpact({ companyId });
    if (!report) throw notFound("Company not found");

    res.json(report);
  });

  return router;
}
