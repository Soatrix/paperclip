import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const workflowPath = join(process.cwd(), ".github/workflows/nightly.yml");

test("nightly workflow exists", () => {
  const content = readFileSync(workflowPath, "utf8");
  if (!content.includes("name: Nightly Full Test Suite")) {
    throw new Error("Workflow name mismatch");
  }
});

test("nightly workflow runs on schedule", () => {
  const content = readFileSync(workflowPath, "utf8");
  if (!content.includes("cron: '30 3 * * *'")) {
    throw new Error("Missing nightly schedule");
  }
});

test("nightly workflow sets PAPERCLIP_CI_FULL=1", () => {
  const content = readFileSync(workflowPath, "utf8");
  if (!content.includes('PAPERCLIP_CI_FULL: "1"')) {
    throw new Error("Missing PAPERCLIP_CI_FULL=1");
  }
});

test("nightly workflow runs general and serialized tests", () => {
  const content = readFileSync(workflowPath, "utf8");
  if (!content.includes("pnpm test:run:general")) {
    throw new Error("Missing general tests");
  }
  if (!content.includes("pnpm test:run:serialized")) {
    throw new Error("Missing serialized tests");
  }
});

test("nightly workflow only runs on Soatrix/paperclip", () => {
  const content = readFileSync(workflowPath, "utf8");
  if (!content.includes("github.repository == 'Soatrix/paperclip'")) {
    throw new Error("Missing repository guard");
  }
});

test("nightly workflow has PostgreSQL service for tests", () => {
  const content = readFileSync(workflowPath, "utf8");
  if (!content.includes("services:")) {
    throw new Error("Missing services section");
  }
  if (!content.includes("postgres:")) {
    throw new Error("Missing postgres service");
  }
  if (!content.includes("postgres:18")) {
    throw new Error("Missing postgres:18 image");
  }
  if (!content.includes("PAPERCLIP_TEST_POSTGRES_ADMIN_URL")) {
    throw new Error("Missing PAPERCLIP_TEST_POSTGRES_ADMIN_URL");
  }
});
