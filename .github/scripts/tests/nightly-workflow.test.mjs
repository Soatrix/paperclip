import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from './mini-yaml.mjs';

// Soatrix: the nightly workflow shipped with an unquoted colon in its
// workflow_dispatch input description ("(default: master)"), so GitHub
// rejected the whole file and every nightly run failed with 0 jobs while
// the old text-search test kept passing. These tests parse every workflow
// in .github/workflows with a real YAML parser, so an invalid workflow can
// never pass again, and then assert the nightly workflow's semantics on
// the parsed structure.
//
// The parser is vendored (./mini-yaml.mjs) because the CI policy job runs
// `node --test '.github/scripts/tests/*.test.mjs'` without node_modules.
// It is strict and fails closed: unsupported YAML constructs throw with a
// line number instead of being guessed at, so a workflow GitHub cannot
// load never passes these tests either.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const workflowsDir = path.join(repoRoot, '.github', 'workflows');

const workflowNames = readdirSync(workflowsDir)
  .filter((name) => /\.ya?ml$/.test(name))
  .sort();

const loadWorkflows = () => {
  const parsed = new Map();
  const errors = [];
  for (const name of workflowNames) {
    try {
      parsed.set(name, parse(readFileSync(path.join(workflowsDir, name), 'utf8')));
    } catch (error) {
      errors.push(`${name}: ${error.message}`);
    }
  }
  return { parsed, errors };
};

test('every workflow file parses as YAML', () => {
  const { errors } = loadWorkflows();
  assert.deepEqual(
    errors,
    [],
    `GitHub rejects invalid workflow files, so their runs start with 0 jobs:\n  ${errors.join('\n  ')}`,
  );
});

test('every workflow declares at least one trigger and one job', () => {
  const { parsed, errors } = loadWorkflows();
  assert.deepEqual(errors, [], 'workflows must parse before structural assertions run');
  const problems = [];
  for (const [name, doc] of parsed) {
    // YAML 1.2 keeps the trigger key as "on"; YAML 1.1 parsers read it as
    // boolean true. Accept either so the check holds for every parser.
    const triggers = doc?.on ?? doc?.[true];
    if (!triggers || (typeof triggers === 'object' && Object.keys(triggers).length === 0)) {
      problems.push(`${name}: no trigger under "on:"`);
    }
    if (!doc?.jobs || typeof doc.jobs !== 'object' || Object.keys(doc.jobs).length === 0) {
      problems.push(`${name}: no jobs`);
    }
  }
  assert.deepEqual(problems, [], `Workflows missing triggers or jobs:\n  ${problems.join('\n  ')}`);
});

test('nightly workflow exists with expected triggers', () => {
  const nightly = loadWorkflows().parsed.get('nightly.yml');
  assert.ok(nightly, 'nightly.yml must exist in .github/workflows');
  assert.equal(nightly.name, 'Nightly Full Test Suite');
  const triggers = nightly.on ?? nightly[true];
  assert.ok(triggers, 'nightly.yml must declare triggers');
  const crons = (triggers.schedule ?? []).map((entry) => entry.cron);
  assert.ok(
    crons.includes('30 3 * * *'),
    `nightly.yml must keep the 03:30 UTC schedule, found: ${JSON.stringify(crons)}`,
  );
  const refInput = triggers.workflow_dispatch?.inputs?.ref;
  assert.ok(refInput, 'nightly.yml must keep the workflow_dispatch "ref" input');
  assert.equal(refInput.required, false);
  assert.match(
    refInput.description,
    /Commit SHA, branch, or tag/,
    'the ref input must keep documenting that branch and tag names resolve',
  );
});

test('nightly workflow follows the cache writer instead of running on push', () => {
  // The paired-images deploy gate waits at most 10 minutes for every other
  // push run on the same commit, so the multi-hour full suite must never be
  // a push run. It follows "Soatrix CI cache writer" (which runs on each
  // push to master) via workflow_run, and on that event checks out the
  // triggering run's head SHA because github.sha would be the branch tip.
  const nightly = loadWorkflows().parsed.get('nightly.yml');
  const triggers = nightly.on ?? nightly[true];
  assert.ok(!triggers.push, 'nightly.yml must not declare a push trigger');
  const workflowRun = triggers.workflow_run;
  assert.ok(workflowRun, 'nightly.yml must declare a workflow_run trigger');
  assert.deepEqual(workflowRun.workflows, ['Soatrix CI cache writer']);
  assert.deepEqual(workflowRun.types, ['completed']);
  assert.deepEqual(workflowRun.branches, ['master']);

  const steps = nightly?.jobs?.nightly_tests?.steps ?? [];
  const checkout = steps.find((step) => String(step.uses ?? '').startsWith('actions/checkout'));
  assert.match(
    String(checkout?.with?.ref ?? ''),
    /github\.event\.workflow_run\.head_sha/,
    'workflow_run runs must check out the triggering run head SHA, not github.sha',
  );
  const verify = steps.find((step) => /Verify exact checkout identity/.test(String(step.name ?? '')));
  assert.match(
    JSON.stringify(verify),
    /github\.event\.workflow_run\.head_sha/,
    'the identity check must expect the triggering run head SHA on workflow_run events',
  );
});

test('nightly concurrency group keys on the commit, not the ref', () => {
  // On a workflow_run event github.ref is always refs/heads/master, so a
  // ref-keyed concurrency group makes every merge to master cancel the
  // previous commit's still-running multi-hour suite — with frequent merges
  // the full suite can never complete and its pass/fail counts never land.
  // The group must key on the commit under test (the triggering run's
  // head_sha, falling back to github.sha for schedule/dispatch runs) so
  // each commit's suite runs to its own conclusion, while cancel-in-progress
  // still lets duplicates of the same commit supersede each other.
  const nightly = loadWorkflows().parsed.get('nightly.yml');
  const group = nightly?.concurrency?.group;
  assert.equal(
    nightly?.concurrency?.['cancel-in-progress'],
    true,
    'nightly.yml must keep cancel-in-progress so duplicate runs of the same commit supersede each other',
  );
  assert.match(
    String(group),
    /github\.event\.workflow_run\.head_sha/,
    'the concurrency group must key on the triggering run head SHA on workflow_run events',
  );
  assert.match(
    String(group),
    /\|\|\s*github\.sha/,
    'the concurrency group must fall back to github.sha for schedule and workflow_dispatch runs',
  );
  assert.doesNotMatch(
    String(group),
    /github\.ref/,
    'the concurrency group must not key on github.ref: on workflow_run events it is always refs/heads/master, so each merge would cancel the previous commit in-progress suite',
  );
});

test('nightly workflow runs the full suite on this fork only', () => {
  const nightly = loadWorkflows().parsed.get('nightly.yml');
  const job = nightly?.jobs?.nightly_tests;
  assert.ok(job, 'nightly.yml must keep the nightly_tests job');
  assert.match(String(job.if ?? ''), /github\.repository == 'Soatrix\/paperclip'/);
  assert.equal(nightly.env?.PAPERCLIP_CI_FULL, '1');
  const stepRuns = (job.steps ?? []).map((step) => step.run ?? '');
  assert.ok(
    stepRuns.some((run) => run.includes('pnpm test:run:general')),
    'nightly job must run pnpm test:run:general',
  );
  assert.ok(
    stepRuns.some((run) => run.includes('pnpm test:run:serialized')),
    'nightly job must run pnpm test:run:serialized',
  );
});

test('nightly workflow keeps its PostgreSQL test service', () => {
  const job = loadWorkflows().parsed.get('nightly.yml')?.jobs?.nightly_tests;
  assert.ok(job, 'nightly_tests job must exist');
  const postgres = job.services?.postgres;
  assert.ok(postgres, 'nightly_tests job must define a postgres service');
  assert.match(String(postgres.image ?? ''), /postgres:18/);
  assert.ok(
    job.env?.PAPERCLIP_TEST_POSTGRES_ADMIN_URL,
    'nightly_tests job must export PAPERCLIP_TEST_POSTGRES_ADMIN_URL',
  );
});

test('nightly workflow checks out an exact resolved commit', () => {
  // The "ref" input allows branch and tag names, but actions/checkout
  // resolves those to a commit, so comparing HEAD against the raw input
  // string fails for anything but a full SHA. The workflow must resolve
  // the input to a commit first and check out that commit.
  const nightly = loadWorkflows().parsed.get('nightly.yml');
  const steps = nightly?.jobs?.nightly_tests?.steps ?? [];
  const checkoutIndex = steps.findIndex((step) => String(step.uses ?? '').startsWith('actions/checkout'));
  assert.ok(checkoutIndex >= 0, 'nightly_tests must have an actions/checkout step');

  const resolveIndex = steps.findIndex((step) => step.id === 'resolve_ref');
  assert.ok(resolveIndex >= 0, 'a step with id "resolve_ref" must resolve inputs.ref to a commit');
  assert.ok(
    resolveIndex < checkoutIndex,
    'resolve_ref must run before checkout so the checkout uses the resolved commit',
  );
  assert.match(
    String(steps[checkoutIndex].with?.ref ?? ''),
    /steps\.resolve_ref\.outputs\.sha/,
    'checkout must use the resolved commit',
  );

  const verify = steps.find((step) => /Verify exact checkout identity/.test(String(step.name ?? '')));
  assert.ok(verify, 'the "Verify exact checkout identity" step must exist');
  assert.match(
    JSON.stringify(verify),
    /resolve_ref\.outputs\.sha/,
    'the identity check must compare HEAD against the resolved commit, not the raw input',
  );
});
