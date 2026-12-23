import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const workflowPath = join(process.cwd(), ".github/workflows/label-integration-prs.yml");

test("label integration PRs workflow exists", () => {
  const content = readFileSync(workflowPath, "utf8");
  if (!content.includes("name: Label Integration PRs")) {
    throw new Error("Workflow name mismatch");
  }
});

test("workflow triggers on PR opened/synchronize/reopened", () => {
  const content = readFileSync(workflowPath, "utf8");
  if (!content.includes("types: [opened, synchronize, reopened]")) {
    throw new Error("Missing PR trigger types");
  }
});

test("workflow only runs on Soatrix/paperclip", () => {
  const content = readFileSync(workflowPath, "utf8");
  if (!content.includes("github.repository == 'Soatrix/paperclip'")) {
    throw new Error("Missing repository guard");
  }
});

test("workflow only labels upstream/sync-* branches", () => {
  const content = readFileSync(workflowPath, "utf8");
  if (!content.includes("startsWith(github.head_ref, 'upstream/sync-')")) {
    throw new Error("Missing upstream/sync-* branch filter");
  }
});

test("workflow adds full-ci label", () => {
  const content = readFileSync(workflowPath, "utf8");
  if (!content.includes("labels: ['full-ci']")) {
    throw new Error("Missing full-ci label");
  }
});

test("workflow has pull-requests write permission", () => {
  const content = readFileSync(workflowPath, "utf8");
  if (!content.includes("pull-requests: write")) {
    throw new Error("Missing pull-requests write permission");
  }
});
