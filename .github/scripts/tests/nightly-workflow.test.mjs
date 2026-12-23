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

// The nightly runs the full suite on one commit, so every lane checks out
// the commit the plan job resolved: the workflow_dispatch ref resolved to a
// commit, or the triggering run's head SHA on workflow_run events (github.sha
// would be the default-branch tip), or github.sha on schedule runs.
const laneJobNames = ['general_server', 'general_chat', 'workspaces_a', 'workspaces_b', 'workspaces_c', 'serialized'];

const triggersOf = (doc) => doc?.on ?? doc?.[true];

const stepRunsOf = (job) => (job?.steps ?? []).map((step) => step.run ?? '').filter(Boolean);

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
    const triggers = triggersOf(doc);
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
  const triggers = triggersOf(nightly);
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
  // push run on the same commit, so the full suite must never be a push
  // run. It follows "Soatrix CI cache writer" (which runs on each push to
  // master) via workflow_run, and that trigger is the only place the
  // triggering run's head SHA is read: on such an event github.sha is the
  // default-branch tip, not the commit under test.
  const nightly = loadWorkflows().parsed.get('nightly.yml');
  const triggers = triggersOf(nightly);
  assert.ok(!triggers.push, 'nightly.yml must not declare a push trigger');
  const workflowRun = triggers.workflow_run;
  assert.ok(workflowRun, 'nightly.yml must declare a workflow_run trigger');
  assert.deepEqual(workflowRun.workflows, ['Soatrix CI cache writer']);
  assert.deepEqual(workflowRun.types, ['completed']);
  assert.deepEqual(workflowRun.branches, ['master']);
});

test('nightly concurrency group keys on the commit, not the ref', () => {
  // On a workflow_run event github.ref is always refs/heads/master, so a
  // ref-keyed concurrency group makes every merge to master cancel the
  // previous commit's still-running suite — with frequent merges the full
  // suite can never complete and its pass/fail counts never land. The group
  // must key on the commit under test (the triggering run's head_sha,
  // falling back to github.sha for schedule/dispatch runs) so each commit's
  // suite runs to its own conclusion, while cancel-in-progress still lets
  // duplicates of the same commit supersede each other.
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

test('the plan job resolves exactly one commit for every lane', () => {
  const nightly = loadWorkflows().parsed.get('nightly.yml');
  const plan = nightly?.jobs?.plan;
  assert.ok(plan, 'nightly.yml must keep the plan job');
  assert.match(
    String(plan.outputs?.sha ?? ''),
    /steps\.resolve_ref\.outputs\.sha/,
    'the plan output must prefer the commit resolved from the workflow_dispatch ref',
  );
  assert.match(
    String(plan.outputs?.sha ?? ''),
    /steps\.fallback\.outputs\.sha/,
    'the plan output must fall back to the commit the trigger names',
  );
  const fallbackRuns = stepRunsOf(plan).join('\n');
  assert.match(
    fallbackRuns,
    /github\.event\.workflow_run\.head_sha\s*\|\|\s*github\.sha/,
    'without a dispatch ref the commit must come from the triggering run head SHA (workflow_run) or github.sha (schedule)',
  );
  const resolveStep = (plan.steps ?? []).find((step) => step.id === 'resolve_ref');
  assert.ok(resolveStep, 'a step with id "resolve_ref" must resolve inputs.ref to a commit');
});

test('every lane checks out the resolved commit and verifies it', () => {
  // A lane must never fall back to github.sha: on workflow_run events that
  // is the default-branch tip, not the commit the plan job resolved, so the
  // lanes would test a different commit than the concurrency group keys on.
  const nightly = loadWorkflows().parsed.get('nightly.yml');
  for (const lane of laneJobNames) {
    const job = nightly?.jobs?.[lane];
    assert.ok(job, `nightly.yml must keep the ${lane} lane`);
    assert.match(
      String(job.needs ?? ''),
      /plan/,
      `the ${lane} lane must depend on the plan job`,
    );
    const checkout = (job.steps ?? []).find((step) => String(step.uses ?? '').startsWith('actions/checkout'));
    assert.ok(checkout, `the ${lane} lane must have an actions/checkout step`);
    assert.match(
      String(checkout?.with?.ref ?? ''),
      /needs\.plan\.outputs\.sha/,
      `the ${lane} lane must check out the commit resolved by the plan job`,
    );
    const verify = (job.steps ?? []).find((step) => /Verify exact checkout identity/.test(String(step.name ?? '')));
    assert.ok(verify, `the ${lane} lane must verify the exact checkout identity`);
    assert.match(
      JSON.stringify(verify),
      /needs\.plan\.outputs\.sha/,
      `the ${lane} lane identity check must compare HEAD against the resolved commit`,
    );
  }
});

test('nightly lanes split the suite like pr.yml and stay inside the limits', () => {
  // One job running every group sequentially hit GitHub's 3-hour job cap
  // (run 51286367328) before the serialized stage even started. Each lane
  // must reuse pr.yml's sharding so it ends well inside its timeout and far
  // inside the 6-hour GitHub-hosted maximum.
  const nightly = loadWorkflows().parsed.get('nightly.yml');
  const server = nightly?.jobs?.general_server;
  const serverIncludes = server?.strategy?.matrix?.include ?? [];
  assert.equal(serverIncludes.length, 8, 'the server lane must keep pr.yml\'s 8 general server shards');
  assert.deepEqual(
    serverIncludes.map((entry) => [entry.shard_index, entry.shard_count]),
    Array.from({ length: 8 }, (_, index) => [index, 8]),
    'the server shards must cover shard indexes 0-7 of 8 with no gap or overlap',
  );
  const serialized = nightly?.jobs?.serialized;
  const serializedIncludes = serialized?.strategy?.matrix?.include ?? [];
  assert.equal(serializedIncludes.length, 4, 'the serialized lane must keep pr.yml\'s 4 serialized shards');
  assert.deepEqual(
    serializedIncludes.map((entry) => [entry.shard_index, entry.shard_count]),
    Array.from({ length: 4 }, (_, index) => [index, 4]),
    'the serialized shards must cover shard indexes 0-3 of 4 with no gap or overlap',
  );
  for (const lane of laneJobNames) {
    const job = nightly?.jobs?.[lane];
    assert.equal(
      job?.['timeout-minutes'],
      90,
      `the ${lane} lane must keep a 90-minute timeout: well inside the job and the 6-hour hosted maximum`,
    );
    assert.match(
      String(job?.if ?? ''),
      /github\.repository == 'Soatrix\/paperclip'/,
      `the ${lane} lane must keep the fork-only condition`,
    );
  }
  for (const lane of ['general_server', 'serialized']) {
    assert.equal(
      nightly?.jobs?.[lane]?.strategy?.['fail-fast'],
      false,
      `the ${lane} lane must keep fail-fast off so one red shard does not cancel the others' evidence`,
    );
  }
  assert.match(
    stepRunsOf(server).join('\n'),
    /pnpm test:run:general -- --group general-server-without-chat/,
    'the server shards must run the pr.yml general server group',
  );
  assert.match(
    stepRunsOf(nightly?.jobs?.general_chat).join('\n'),
    /pnpm test:run:general -- --group general-chat/,
    'the chat lane must run the pr.yml chat group',
  );
  assert.match(
    stepRunsOf(nightly?.jobs?.workspaces_a).join('\n'),
    /pnpm test:run:general -- --group general-workspaces-a/,
    'the workspaces-a lane must run the pr.yml workspaces-a group',
  );
  assert.match(
    stepRunsOf(nightly?.jobs?.workspaces_b).join('\n'),
    /pnpm test:run:general -- --group general-workspaces-b/,
    'the workspaces-b lane must run the pr.yml workspaces-b group',
  );
  assert.match(
    stepRunsOf(nightly?.jobs?.workspaces_c).join('\n'),
    /pnpm test:run:general -- --group general-workspaces-c/,
    'the workspaces-c lane must run the pr.yml workspaces-c (db) group',
  );
  assert.match(
    stepRunsOf(serialized).join('\n'),
    /pnpm test:run:serialized -- --shard-index/,
    'the serialized shards must run the serialized stage pr.yml runs',
  );
});

test('nightly lanes run the full suite on this fork with no shared test database', () => {
  const nightly = loadWorkflows().parsed.get('nightly.yml');
  assert.equal(nightly?.env?.PAPERCLIP_CI_FULL, '1', 'nightly.yml must keep PAPERCLIP_CI_FULL=1');
  for (const lane of laneJobNames) {
    const job = nightly?.jobs?.[lane];
    assert.ok(job, `nightly.yml must keep the ${lane} lane`);
    assert.equal(
      job?.env?.PAPERCLIP_TEST_POSTGRES_ADMIN_URL ?? '',
      '',
      `the ${lane} lane must not set PAPERCLIP_TEST_POSTGRES_ADMIN_URL: a shared long-lived cluster forces serial file execution and was the 3-hour runtime's environment`,
    );
    assert.equal(
      job?.services?.postgres ?? '',
      '',
      `the ${lane} lane must not define a postgres service: every lane boots its own short-lived test PostgreSQL through the standard wrapper, exactly like the pr.yml lanes that already run these suites`,
    );
  }
});

test('nightly workflow fails the run when a lane fails', () => {
  const nightly = loadWorkflows().parsed.get('nightly.yml');
  const summary = nightly?.jobs?.summary;
  assert.ok(summary, 'nightly.yml must keep the summary job');
  for (const lane of laneJobNames) {
    assert.match(
      String(summary.needs ?? ''),
      new RegExp(`\\b${lane}\\b`),
      `the summary job must aggregate the ${lane} lane`,
    );
  }
  const summaryRuns = stepRunsOf(summary).join('\n');
  assert.match(
    summaryRuns,
    /failed nightly lanes/,
    'the summary job must fail when any lane failed, so the run conclusion reflects the suite',
  );
});

// Every target/debug binary the nightly-only suites resolve, derived by
// sweeping the sources that run in the nightly lanes. The first split
// nightly run failed 9/9 in native-warm-checkpoint-ownership.integration
// .test.ts with runner_remote_artifact_unavailable (run 51339847967, server
// shard 2/8) because nothing in CI built paperclip-runnerd. The second
// (run 51348583098, server shard 1/8) then failed 2 tests in
// native-runner-restart-recovery.integration.test.ts with "failed to start
// ACPX provider ... file_not_found": those suites skip while
// paperclip-runnerd and fake-codex-app-server are missing
// (binariesAvailable in native-restart-fixture.ts), so the artifact that
// unskipped them exposed the next missing fixture, fake-acpx-sidecar.
// Deriving the set here instead of listing it means the next fixture
// binary referenced from the sources fails this guard, not a nightly lane.
const NIGHTLY_BINARY_SCAN_DIRS = [
  'server/src',
  'packages/paperclip-runner/src',
  'packages/paperclip-runner/runner',
  'packages/paperclip-runner/test',
  'packages/paperclip-runner/test-fixtures',
  'packages/paperclip-runner/scripts',
  'tests',
  'scripts',
];

// target/debug subdirectories that are not binaries.
const NIGHTLY_NON_BINARY_TARGET_DEBUG = new Set(['deps', 'examples']);

const NIGHTLY_BINARY_SKIP_DIRS = new Set(['.git', 'node_modules', 'target', 'dist']);

const nightlyFixtureBinaries = (() => {
  const names = new Set();
  const walk = (dir, pattern, into) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const child = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (NIGHTLY_BINARY_SKIP_DIRS.has(entry.name)) continue;
        walk(child, pattern, into);
      } else if (/\.(?:ts|tsx|mts|cts|mjs|cjs|js|rs)$/.test(entry.name)) {
        const source = readFileSync(child, 'utf8');
        for (const match of source.matchAll(pattern)) {
          if (!NIGHTLY_NON_BINARY_TARGET_DEBUG.has(match[1])) into.add(match[1]);
        }
      }
    }
  };
  for (const dir of NIGHTLY_BINARY_SCAN_DIRS) {
    walk(path.join(repoRoot, dir), /target\/debug\/([A-Za-z][A-Za-z0-9._-]*)/g, names);
  }
  return [...names].sort();
})();

// The plugin Runner suites resolve the daemon and the fake Codex app-server at
// target/release (a local cargo build's location) and skip that build only
// while a nightly lane marks the binaries provisioned, so the release
// references are derived here the same way: a new release fixture binary must
// fail this guard, not a nightly lane. The first nightly with the split
// lanes showed why the build cannot stay in the suite (51380987886, server
// shard 4/8): the lane has no cargo cache, the beforeAll recompilation made
// no test progress for 8 minutes and the file-stall watchdog stopped the run
// mid-build.
const nightlyReleaseFixtureBinaries = (() => {
  const names = new Set();
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const child = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (NIGHTLY_BINARY_SKIP_DIRS.has(entry.name)) continue;
        walk(child);
      } else if (/\.(?:ts|tsx|mts|cts|mjs|cjs|js|rs)$/.test(entry.name)) {
        const source = readFileSync(child, 'utf8');
        for (const match of source.matchAll(/target\/release\/([A-Za-z][A-Za-z0-9._-]*)/g)) {
          if (!NIGHTLY_NON_BINARY_TARGET_DEBUG.has(match[1])) names.add(match[1]);
        }
      }
    }
  };
  for (const dir of NIGHTLY_BINARY_SCAN_DIRS) walk(path.join(repoRoot, dir));
  return [...names].sort();
})();

// The usage-delivery suite resolves its recovery-fixture example through the
// templated profile path (target/${fixtureProfile}/examples/...), which the
// release sweep above cannot see. Sweep the examples segment explicitly so a
// new example fixture referenced from the sources fails this guard, not a
// nightly lane.
const nightlyReleaseExampleFixtures = (() => {
  const names = new Set();
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const child = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (NIGHTLY_BINARY_SKIP_DIRS.has(entry.name)) continue;
        walk(child);
      } else if (/\.(?:ts|tsx|mts|cts|mjs|cjs|js|rs)$/.test(entry.name)) {
        const source = readFileSync(child, 'utf8');
        for (const match of source.matchAll(/(?:target\/release|target\/\$\{[^}]+\})\/examples\/([A-Za-z][A-Za-z0-9._-]*)/g)) {
          names.add(match[1]);
        }
      }
    }
  };
  for (const dir of NIGHTLY_BINARY_SCAN_DIRS) walk(path.join(repoRoot, dir));
  return [...names].sort();
})();

test('nightly lanes get the Runner daemon the nightly-only suites require', () => {
  // The nightly-only native suites resolve the daemon and the fake fixture
  // binaries at packages/paperclip-runner/runner/target/debug/ — the paths
  // a local cargo build produces. PR CI never runs those suites, so nothing
  // else in CI provides them. The required set is derived above from the
  // target/debug references in the sources, so a new fixture binary fails
  // this guard instead of a nightly lane.
  assert.ok(
    nightlyFixtureBinaries.includes('paperclip-runnerd') && nightlyFixtureBinaries.length > 1,
    `the binary sweep must find the target/debug fixtures, found: ${nightlyFixtureBinaries.join(', ')}`,
  );
  assert.ok(
    nightlyReleaseFixtureBinaries.includes('paperclip-runnerd')
      && nightlyReleaseFixtureBinaries.includes('fake-codex-app-server'),
    `the release binary sweep must find the plugin Runner fixtures, found: ${nightlyReleaseFixtureBinaries.join(', ')}`,
  );
  const nightly = loadWorkflows().parsed.get('nightly.yml');
  const builder = nightly?.jobs?.runner_binaries;
  assert.ok(builder, 'nightly.yml must keep the runner_binaries job');
  const builderCheckout = (builder.steps ?? []).find((step) =>
    String(step.uses ?? '').startsWith('actions/checkout'),
  );
  assert.ok(
    builderCheckout &&
      /needs\.plan\.outputs\.sha/.test(String(builderCheckout.with?.ref ?? '')),
    'the runner_binaries job must build from the commit the plan job resolved',
  );
  const builderRuns = stepRunsOf(builder).join('\n');
  const upload = (builder.steps ?? []).find((step) => /Upload the Runner daemon artifact/.test(String(step.name ?? '')));
  assert.ok(
    upload && upload.with?.['if-no-files-found'] === 'error',
    'the runner_binaries job must fail loudly when the binaries are missing',
  );
  const uploadPaths = String(upload?.with?.path ?? '');
  for (const binary of [...nightlyFixtureBinaries, ...nightlyReleaseFixtureBinaries]) {
    assert.match(
      builderRuns,
      new RegExp(`--bin ${binary}\\b`),
      `the runner_binaries job must build ${binary}, which the nightly fixtures resolve in target/`,
    );
    assert.match(
      uploadPaths,
      new RegExp(`target/release/${binary}\\b`),
      `the runner_binaries artifact must carry ${binary}`,
    );
  }
  for (const example of nightlyReleaseExampleFixtures) {
    assert.match(
      builderRuns,
      new RegExp(`--example ${example}\\b`),
      `the runner_binaries job must build the ${example} example, which the nightly fixtures resolve in target/release/examples/`,
    );
    assert.match(
      uploadPaths,
      new RegExp(`target/release/examples/${example}\\b`),
      `the runner_binaries artifact must carry the ${example} example`,
    );
  }
  for (const lane of laneJobNames) {
    const job = nightly?.jobs?.[lane];
    assert.ok(job, `nightly.yml must keep the ${lane} lane`);
    assert.match(
      String(job.needs ?? ''),
      /runner_binaries/,
      `the ${lane} lane must wait for the Runner daemon build`,
    );
    const download = (job.steps ?? []).find((step) => /Runner daemon for nightly-only suites/.test(String(step.name ?? '')));
    assert.ok(download, `the ${lane} lane must download the Runner daemon artifact`);
    const withJson = JSON.stringify(download.with ?? {});
    assert.match(withJson, /nightly-runner-daemon-linux-x64/, `the ${lane} lane must download the daemon artifact by name`);
    assert.match(withJson, /target\/debug/, `the ${lane} lane must place the daemon at the target/debug path the fixtures resolve`);
    const chmodStep = (job.steps ?? []).find((step) => /chmod \+x/.test(String(step.run ?? '')));
    assert.ok(chmodStep, `the ${lane} lane must restore the executable bit artifacts do not preserve`);
    const chmodRun = String(chmodStep.run ?? '');
    for (const binary of nightlyFixtureBinaries) {
      assert.match(
        chmodRun,
        new RegExp(`target/debug/${binary}\\b`),
        `the ${lane} lane must chmod ${binary} (artifacts do not preserve the executable bit)`,
      );
    }
    // The plugin Runner suites resolve their fixtures at target/release and
    // build them themselves when the lane carries no cargo cache — a build
    // long enough to trip the file-stall watchdog mid-run. Each lane must
    // place the same artifact at target/release, chmod it, and mark the
    // shard step so the suite trusts the provisioned binaries.
    const releaseDownload = (job.steps ?? []).find((step) =>
      /Runner release binaries for the plugin Runner suites/.test(String(step.name ?? '')),
    );
    assert.ok(
      releaseDownload,
      `the ${lane} lane must download the Runner release binaries the plugin Runner suites resolve`,
    );
    const releaseDownloadJson = JSON.stringify(releaseDownload.with ?? {});
    assert.match(
      releaseDownloadJson,
      /nightly-runner-daemon-linux-x64/,
      `the ${lane} lane must download the release binaries from the daemon artifact`,
    );
    assert.match(
      releaseDownloadJson,
      /target\/release/,
      `the ${lane} lane must place the release binaries at the path the plugin Runner suites resolve`,
    );
    const releaseChmod = (job.steps ?? []).find((step) =>
      /Make the Runner release binaries executable/.test(String(step.name ?? '')),
    );
    assert.ok(releaseChmod, `the ${lane} lane must chmod the release binaries (artifacts do not preserve the executable bit)`);
    const releaseChmodRun = String(releaseChmod.run ?? '');
    for (const binary of nightlyReleaseFixtureBinaries) {
      assert.match(
        releaseChmodRun,
        new RegExp(`target/release/${binary}\\b`),
        `the ${lane} lane must chmod ${binary} at target/release`,
      );
    }
    for (const example of nightlyReleaseExampleFixtures) {
      assert.match(
        releaseChmodRun,
        new RegExp(`target/release/examples/${example}\\b`),
        `the ${lane} lane must chmod the ${example} example at target/release/examples (artifacts do not preserve the executable bit)`,
      );
    }
    const shard = (job.steps ?? []).find((step) => /test:run:(general|serialized)/.test(String(step.run ?? '')));
    assert.ok(shard, `the ${lane} lane must run a test shard`);
    assert.equal(
      shard.env?.PAPERCLIP_RUNNER_RELEASE_BINARIES_PROVISIONED,
      '1',
      `the ${lane} lane must mark the release binaries provisioned so the plugin Runner suite skips its cargo build`,
    );
  }
  assert.match(
    String(nightly?.jobs?.summary?.needs ?? ''),
    /runner_binaries/,
    'the summary job must aggregate the runner_binaries job so its failure fails the run',
  );
});
