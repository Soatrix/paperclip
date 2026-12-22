import { test } from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const workflowPath = join(process.cwd(), ".github/workflows/soatrix-ci-cache.yml");

test("soatrix-ci-cache workflow has full_test_suite job", () => {
  const content = readFileSync(workflowPath, "utf8");
  if (!content.includes("full_test_suite:")) {
    throw new Error("Missing full_test_suite job");
  }
});

test("full_test_suite job runs on master push to Soatrix/paperclip", () => {
  const content = readFileSync(workflowPath, "utf8");
  if (!content.includes("github.repository == 'Soatrix/paperclip'")) {
    throw new Error("Missing repository guard");
  }
  if (!content.includes("github.ref == 'refs/heads/master'")) {
    throw new Error("Missing master branch guard");
  }
  if (!content.includes("github.event_name == 'push'")) {
    throw new Error("Missing push event guard");
  }
});

test("full_test_suite job depends on rust job", () => {
  const content = readFileSync(workflowPath, "utf8");
  if (!content.includes("needs: [rust]")) {
    throw new Error("Missing needs: [rust]");
  }
});

test("full_test_suite job sets PAPERCLIP_CI_FULL=1", () => {
  const content = readFileSync(workflowPath, "utf8");
  if (!content.includes('PAPERCLIP_CI_FULL: "1"')) {
    throw new Error("Missing PAPERCLIP_CI_FULL=1");
  }
});

test("full_test_suite job has PostgreSQL service", () => {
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
});

test("full_test_suite job runs general and serialized tests", () => {
  const content = readFileSync(workflowPath, "utf8");
  if (!content.includes("pnpm test:run:general")) {
    throw new Error("Missing general tests");
  }
  if (!content.includes("pnpm test:run:serialized")) {
    throw new Error("Missing serialized tests");
  }
});

test("full_test_suite job has PAPERCLIP_TEST_POSTGRES_ADMIN_URL", () => {
  const content = readFileSync(workflowPath, "utf8");
  if (!content.includes("PAPERCLIP_TEST_POSTGRES_ADMIN_URL")) {
    throw new Error("Missing PAPERCLIP_TEST_POSTGRES_ADMIN_URL");
  }
});

test("full_test_suite job sets PAPERCLIP_VITEST_RETRY=1", () => {
  const content = readFileSync(workflowPath, "utf8");
  if (!content.includes('PAPERCLIP_VITEST_RETRY: "1"')) {
    throw new Error("Missing PAPERCLIP_VITEST_RETRY=1");
  }
});

test("workflow comment documents nightly suite execution", () => {
  const content = readFileSync(workflowPath, "utf8");
  if (!content.includes("125 nightly-only suites")) {
    throw new Error("Missing documentation about nightly suites");
  }
});
