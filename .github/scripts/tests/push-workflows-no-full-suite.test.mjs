import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from './mini-yaml.mjs';

// The paired-images deploy gate ("Verify exact-revision companion checks")
// waits at most 10 minutes for every other `push` run on the same commit to
// finish successfully. The multi-hour full test suite therefore must never
// run on a push event: PR #90 put it in soatrix-ci-cache.yml, and both
// releases after that merge failed at the gate while the suite ran for
// hours. These tests fail if any workflow that can run on a push to master
// contains the full suite again, whether directly or through a local
// reusable workflow call, and pin the gate itself against "fixes" that
// weaken or lengthen it instead.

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

const triggersOf = (doc) => doc?.on ?? doc?.[true];

// GitHub branch filters accept globs where * matches within one path
// segment and ** matches across segments.
const globToRegExp = (pattern) => {
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === '*') {
      if (pattern[i + 1] === '*') {
        out += '.*';
        i++;
      } else {
        out += '[^/]*';
      }
    } else {
      out += pattern[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${out}$`);
};

const pushRunsOnMaster = (triggers) => {
  const push = triggers?.push;
  if (push === undefined) return false;
  const ignore = Array.isArray(push?.['branches-ignore']) ? push['branches-ignore'] : [];
  if (ignore.some((pattern) => globToRegExp(pattern).test('master'))) return false;
  const branches = Array.isArray(push?.branches) ? push.branches : null;
  if (branches === null) return true; // no branch filter: every branch, including master
  return branches.some((pattern) => globToRegExp(pattern).test('master'));
};

const testRunsIn = (doc) => {
  const runs = [];
  for (const job of Object.values(doc?.jobs ?? {})) {
    for (const step of job?.steps ?? []) {
      if (typeof step?.run === 'string') runs.push(step.run);
    }
  }
  return runs;
};

// The full suite is PAPERCLIP_CI_FULL=1 (which turns on the 125
// nightly-only suites) applied to a step that runs the test commands, or a
// single workflow running both commands.
const fullSuiteMarkers = (doc) => {
  const markers = [];
  const runs = testRunsIn(doc);
  const hasGeneral = runs.some((run) => run.includes('pnpm test:run:general'));
  const hasSerialized = runs.some((run) => run.includes('pnpm test:run:serialized'));
  if (hasGeneral && hasSerialized) {
    markers.push('runs both pnpm test:run:general and pnpm test:run:serialized');
  }
  const envs = [];
  const pushEnv = (env, where) => {
    if (env && typeof env === 'object' && String(env.PAPERCLIP_CI_FULL ?? '') === '1') {
      envs.push(where);
    }
  };
  pushEnv(doc?.env, 'workflow env');
  for (const [jobName, job] of Object.entries(doc?.jobs ?? {})) {
    pushEnv(job?.env, `job ${jobName} env`);
    for (const [index, step] of (job?.steps ?? []).entries()) {
      pushEnv(step?.env, `job ${jobName} step ${index} env`);
    }
  }
  if (envs.length && (hasGeneral || hasSerialized)) {
    markers.push(`PAPERCLIP_CI_FULL=1 in ${envs.join(', ')} alongside test commands`);
  }
  return markers;
};

const localReusableCalls = (doc) => {
  const calls = [];
  for (const job of Object.values(doc?.jobs ?? {})) {
    const match = String(job?.uses ?? '').match(/^\.\/\.github\/workflows\/([A-Za-z0-9._-]+\.ya?ml)(?:@.*)?$/);
    if (match) calls.push(match[1]);
  }
  return calls;
};

test('no workflow that can run on a push to master contains the full test suite', () => {
  const { parsed, errors } = loadWorkflows();
  assert.deepEqual(errors, [], 'workflows must parse before this check runs');
  const offenders = [];
  const visited = new Set();
  const visit = (name, via) => {
    if (visited.has(name)) return;
    visited.add(name);
    const doc = parsed.get(name);
    if (!doc) {
      offenders.push(`${name} (via ${via}): referenced workflow not found`);
      return;
    }
    const markers = fullSuiteMarkers(doc);
    if (markers.length) offenders.push(`${name} (via ${via}): ${markers.join('; ')}`);
    for (const called of localReusableCalls(doc)) visit(called, `${name} uses`);
  };
  for (const [name, doc] of parsed) {
    if (pushRunsOnMaster(triggersOf(doc))) visit(name, 'push to master');
  }
  assert.deepEqual(
    offenders,
    [],
    `The deploy gate waits at most 10 minutes for every other push run on the same commit; ` +
      `the multi-hour full suite must only run from nightly.yml (schedule / workflow_dispatch / ` +
      `workflow_run), never from a push-triggered workflow:\n  ${offenders.join('\n  ')}`,
  );
});

test('the paired-images deploy gate keeps its push-only companion wait', () => {
  const companion = loadWorkflows().parsed
    .get('soatrix-paired-images.yml')
    ?.jobs?.deploy?.steps
    ?.find((step) => /Verify exact-revision companion checks/.test(String(step.name ?? '')));
  assert.ok(companion, 'the companion-checks gate step must stay in the deploy job');
  const script = String(companion.run ?? '');
  assert.match(
    script,
    /event=push/,
    'the gate must keep waiting only on push runs; workflow_run-triggered runs must never block it',
  );
  assert.match(script, /for attempt in \{1\.\.60\}/, 'the gate wait budget must stay 60 attempts');
  assert.match(script, /sleep 10/, 'the gate poll interval must stay 10 seconds');
});
