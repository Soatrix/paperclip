import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from './mini-yaml.mjs';

// Soatrix: this workflow used to run the full test suite (including the 125
// nightly-only suites) on every push to master. The paired-images deploy
// gate waits at most 10 minutes for every other push run on the same
// commit, so the multi-hour suite made every master release fail at
// "Verify exact-revision companion checks". The suite moved to nightly.yml,
// which follows this workflow with a workflow_run trigger; these tests pin
// this workflow to cache writing only, so the suite can never creep back
// into a push-triggered run here.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const workflowPath = path.join(repoRoot, '.github', 'workflows', 'soatrix-ci-cache.yml');

const load = () => parse(readFileSync(workflowPath, 'utf8'));

const stepRuns = (doc) => {
  const runs = [];
  for (const job of Object.values(doc?.jobs ?? {})) {
    for (const step of job?.steps ?? []) {
      if (typeof step?.run === 'string') runs.push(step.run);
    }
  }
  return runs;
};

test('soatrix-ci-cache workflow writes caches only (no full test suite job)', () => {
  const doc = load();
  assert.ok(doc?.jobs?.rust, 'the rust cache-writer job must stay');
  assert.equal(
    doc?.jobs?.full_test_suite,
    undefined,
    'full_test_suite must not run on push events; coverage lives in nightly.yml (workflow_run)',
  );
});

test('soatrix-ci-cache workflow never runs the test suite or enables nightly-only suites', () => {
  const doc = load();
  for (const run of stepRuns(doc)) {
    const line = run.split('\n').find((l) => l.includes('test:run:'));
    assert.ok(
      line === undefined,
      `a push-triggered workflow must not run the test suite; found: ${line}`,
    );
  }
  assert.equal(
    doc?.env?.PAPERCLIP_CI_FULL,
    undefined,
    'soatrix-ci-cache.yml must not set PAPERCLIP_CI_FULL',
  );
  for (const [jobName, job] of Object.entries(doc?.jobs ?? {})) {
    assert.equal(
      job?.env?.PAPERCLIP_CI_FULL,
      undefined,
      `job ${jobName} must not set PAPERCLIP_CI_FULL`,
    );
  }
});

test('soatrix-ci-cache workflow still saves the Rust caches on master pushes', () => {
  const doc = load();
  const triggers = doc?.on ?? doc?.[true];
  assert.match(
    JSON.stringify(triggers?.push ?? {}),
    /master/,
    'the cache writer must keep running on pushes to master',
  );
  const steps = doc?.jobs?.rust?.steps ?? [];
  const saveUses = steps
    .map((step) => String(step.uses ?? ''))
    .filter((uses) => uses.startsWith('actions/cache/save'));
  assert.ok(
    saveUses.length >= 2,
    `the rust job must keep saving the runner caches, found ${saveUses.length} cache/save steps`,
  );
  assert.match(
    String(doc?.jobs?.rust?.env?.SAVE_CACHES ?? ''),
    /master/,
    'SAVE_CACHES must stay gated to master pushes',
  );
});
