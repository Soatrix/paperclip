import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from './mini-yaml.mjs';
import { loadNightlyOnlySuites } from '../../../scripts/ci/nightly-only-suites.mjs';

// SOAA-1157: the nightly suite was split from one 3-hour sequential job into
// parallel lanes that reuse pr.yml's sharding. This test proves the split
// loses no suite: it parses the lane matrices straight out of
// .github/workflows/nightly.yml, replays every shard through
// `run-vitest-stable.mjs --dry-run` in the nightly environment
// (PAPERCLIP_CI_FULL=1, no shared test database), and asserts the union
// covers every suite exactly once — including every entry of the
// nightly-only suites manifest.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const runnerScript = path.join(repoRoot, 'scripts', 'run-vitest-stable.mjs');
const nightlyManifestPath = path.join(repoRoot, 'scripts', 'ci', 'nightly-only-suites.json');

const nightlyWorkflow = () =>
  parse(readFileSync(path.join(repoRoot, '.github', 'workflows', 'nightly.yml'), 'utf8'));

// Pin the environment the nightly lanes actually run in: the full suite with
// the nightly workflow name (which keeps the native-runner suites inside the
// general server group) and no shared test database, so nothing that only
// holds on the 3-hour single-job setup can hide here.
const nightlyEnv = () => {
  const env = { ...process.env };
  env.GITHUB_WORKFLOW = 'Nightly Full Test Suite';
  env.PAPERCLIP_CI_FULL = '1';
  for (const key of [
    'PAPERCLIP_CI_EXCLUDE_NIGHTLY',
    'PAPERCLIP_CI_NIGHTLY_SUITES_FILE',
    'PAPERCLIP_CI_TEST_SELECTION',
    'PAPERCLIP_CI_SELECTION_HASH',
    'PAPERCLIP_TEST_POSTGRES_ADMIN_URL',
    'PAPERCLIP_VITEST_MAX_WORKERS',
    'PAPERCLIP_VITEST_CPU_COUNT',
  ]) {
    delete env[key];
  }
  for (const key of Object.keys(env)) {
    if (key.startsWith('PAPERCLIP_') && key.endsWith('_TEST_DATABASE_URL')) delete env[key];
  }
  return env;
};

function dryRunJson(args) {
  const result = spawnSync(process.execPath, [runnerScript, ...args, '--dry-run'], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: nightlyEnv(),
  });
  assert.equal(result.status, 0, `dry run failed for ${args.join(' ')}: ${result.stderr}`);
  return JSON.parse(result.stdout);
}

function runStepOf(job) {
  return (job?.steps ?? []).map((step) => step.run ?? '').find((run) => run.includes('pnpm test:run:'));
}

function groupOf(job) {
  const match = String(runStepOf(job) ?? '').match(/--group\s+([a-z0-9-]+)/);
  assert.ok(match, `the lane must name its test group on the command line`);
  return match[1];
}

function laneShards(job) {
  const includes = job?.strategy?.matrix?.include ?? [];
  assert.ok(includes.length > 0, 'the sharded lane must declare its matrix in the workflow');
  return includes.map((entry) => [Number(entry.shard_index), Number(entry.shard_count)]);
}

function assertPartition(shardFiles, expectedFiles, label) {
  const expected = new Set(expectedFiles);
  const seen = new Set();
  for (const [index, files] of shardFiles.entries()) {
    for (const file of files) {
      assert.ok(!seen.has(file), `${label} shard ${index + 1}: suite assigned to more than one shard: ${file}`);
      seen.add(file);
    }
  }
  assert.deepEqual(
    [...seen].sort(),
    [...expected].sort(),
    `${label} shards must cover the full suite set exactly once`,
  );
  return seen;
}

test('nightly server shards cover the general server group exactly once', () => {
  const nightly = nightlyWorkflow();
  const group = groupOf(nightly.jobs.general_server);
  const shards = laneShards(nightly.jobs.general_server).map(([index, count]) =>
    dryRunJson(['--mode', 'general', '--group', group, '--shard-index', String(index), '--shard-count', String(count)]),
  );
  const whole = dryRunJson(['--mode', 'general', '--group', group, '--shard-index', '0', '--shard-count', '1']);
  const seen = assertPartition(
    shards.map((shard) => shard.selectedGeneralServerSuites ?? []),
    whole.selectedGeneralServerSuites ?? [],
    'server',
  );
  // Chat suites belong to the chat lane: none may hide inside a server shard.
  const chat = dryRunJson(['--mode', 'general', '--group', groupOf(nightly.jobs.general_chat)]);
  for (const file of seen) {
    assert.ok(
      !(chat.selectedChatSuites ?? []).includes(file),
      `chat suite must stay in the chat lane, not a server shard: ${file}`,
    );
  }
});

test('nightly serialized shards cover the serialized suite list exactly once', () => {
  const nightly = nightlyWorkflow();
  const shards = laneShards(nightly.jobs.serialized).map(([index, count]) =>
    dryRunJson(['--mode', 'serialized', '--shard-index', String(index), '--shard-count', String(count)]),
  );
  const whole = dryRunJson(['--mode', 'serialized', '--shard-index', '0', '--shard-count', '1']);
  assertPartition(
    shards.map((shard) => shard.selectedSerializedSuites ?? []),
    whole.selectedSerializedSuites ?? [],
    'serialized',
  );
});

test('every server test file lands in exactly one nightly lane', () => {
  const nightly = nightlyWorkflow();
  const serverGroup = groupOf(nightly.jobs.general_server);
  const serverWhole = dryRunJson(['--mode', 'general', '--group', serverGroup, '--shard-index', '0', '--shard-count', '1']);
  const chat = dryRunJson(['--mode', 'general', '--group', groupOf(nightly.jobs.general_chat)]);
  const serializedWhole = dryRunJson(['--mode', 'serialized', '--shard-index', '0', '--shard-count', '1']);
  const covered = new Set([
    ...(serverWhole.selectedGeneralServerSuites ?? []),
    ...(chat.selectedChatSuites ?? []),
    ...(serializedWhole.selectedSerializedSuites ?? []),
  ]);
  const total = serverWhole.generalServerSuiteCount + serializedWhole.serializedSuiteCount;
  assert.equal(
    covered.size,
    total,
    'server shards + chat + serialized must cover every server test file exactly once',
  );
});

test('every nightly-only suite is scheduled by the split, exactly once', () => {
  const nightly = nightlyWorkflow();
  const serverGroup = groupOf(nightly.jobs.general_server);
  const serverWhole = dryRunJson(['--mode', 'general', '--group', serverGroup, '--shard-index', '0', '--shard-count', '1']);
  const chat = dryRunJson(['--mode', 'general', '--group', groupOf(nightly.jobs.general_chat)]);
  const serializedWhole = dryRunJson(['--mode', 'serialized', '--shard-index', '0', '--shard-count', '1']);
  const laneOf = new Map();
  for (const file of serverWhole.selectedGeneralServerSuites ?? []) laneOf.set(file, 'server shards');
  for (const file of chat.selectedChatSuites ?? []) {
    assert.ok(!laneOf.has(file), `suite scheduled twice (server and chat lanes): ${file}`);
    laneOf.set(file, 'chat lane');
  }
  for (const file of serializedWhole.selectedSerializedSuites ?? []) {
    assert.ok(!laneOf.has(file), `suite scheduled twice (general and serialized lanes): ${file}`);
    laneOf.set(file, 'serialized shards');
  }
  const nightlyOnlySuites = [...loadNightlyOnlySuites(nightlyManifestPath)];
  assert.ok(
    nightlyOnlySuites.length > 100,
    `expected the full nightly-only manifest, found ${nightlyOnlySuites.length} entries`,
  );
  const missing = nightlyOnlySuites.filter((suite) => !laneOf.has(suite));
  assert.deepEqual(
    missing,
    [],
    `nightly-only suites not scheduled by any nightly lane:\n  ${missing.join('\n  ')}`,
  );
});

test('nightly workspace lanes keep the disjoint project split', () => {
  const nightly = nightlyWorkflow();
  const projects = ['general_workspaces_a', 'general_workspaces_b', 'general_workspaces_c']
    .map((key) => nightly.jobs[`workspaces_${key.slice(-1)}`])
    .map((job) => dryRunJson(['--mode', 'general', '--group', groupOf(job)]).workspaceProjects ?? []);
  const seen = new Set();
  for (const [index, group] of projects.entries()) {
    for (const project of group) {
      assert.ok(!seen.has(project), `workspace project runs in more than one lane: ${project}`);
      seen.add(project);
    }
  }
  assert.ok(seen.has('@paperclipai/db'), 'the db project must stay in the workspaces-c lane');
  assert.ok(seen.has('@paperclipai/ui'), 'the ui project must stay in the workspaces-a lane');
});
