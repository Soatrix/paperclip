# Soatrix fork non-regression inventory

This file records what the Soatrix fork changes relative to upstream
`paperclipai/paperclip`, why, and which tests protect each change. Read it
before an upstream integration, and update it in the same pull request as any
fork-specific change.

Baseline: fork master `3a1fa712` diverged from upstream at `508f8552`
(2026-12-07). PR #43 integrated upstream through `191a5c452c` (2026-12-19);
PR #65 integrated upstream through `18d081f6` (2026-12-21, squash-merged, so
upstream commits through that sha live in master's tree but not its ancestry);
PR #66 likewise squash-merged upstream through `0bb512cd` (2026-12-21); PR
#67 likewise squash-merged upstream through `ab0dab4808` (2026-12-21); PR
#69 likewise squash-merged upstream through `eab0d82b25` (2026-12-22); PR
#74 merged upstream through `0bc8f6fc833f` (2026-12-22, a real merge, which
moved git's merge-base with upstream off `76e76061fa`); PR #84 merged
upstream through `8f02f0d03b` (2026-12-22, a real merge); the next merge
integrated upstream through `6dfa6a5952` (2026-12-22, 53 commits: the
task-named `b412ef4716da` batch grew to 36 commits through `29bc22ddac`
between task creation and merge, and 17 more commits landed through
`6dfa6a5952` while the merge was in flight, plus fork master's own PR #82);
this merge integrates upstream through `711bb82007` (2026-12-23, 50 commits)
and, re-fetched while in flight, through `ea82ca0d2e` (1 more commit); the
next merge integrates upstream through `ff3cdfe8a9` (2026-12-23, 22 commits:
the task-named `3c772f494c` batch plus one commit that landed while the merge
was in flight); the next merge integrates upstream through `f0579a6a74`
(2026-12-23, 6 commits); this merge integrates upstream through `043c3bdde5`
(2026-12-23, 12 commits: the task-named `8dfbe4ea03` batch plus one commit that
landed while the merge was in flight — the `f0579a6a74` merge had already
carried the range's first 6 commits, so this merge completes it). PR #109
merged upstream through `142fe05cb4` (2026-12-24, 18 commits, a real merge);
the next merge integrates upstream through `f238d02c1a` (2026-12-24,
1 commit) and, re-fetched while the merge was in flight, through
`46959e9eb4` (1 more commit; that merge went out as PR #112); this merge
integrates upstream through `96ae46aa` (2026-12-24, 4 commits, a real
merge).
That batch renumbers upstream's `0576_messy_celestials` to fork `0580` (fork
numbers are append-only; its `client.ts` top-level-statements entry follows
the new name — it builds `CREATE INDEX CONCURRENTLY`), and its snapshot lands
as `meta/0580_snapshot.json` patched with the fork's soft-delete columns
(`archived_at`/`deleted_at` on agents, companies, documents, goals, issues,
routines, copied verbatim from `meta/0579_snapshot.json`) so
`migration-snapshot-drift.test.ts` still compares the merged schema.
Upstream also trimmed its own rolling snapshot window (its
`meta/0571_snapshot.json` became its `meta/0576_snapshot.json`, colliding
with the fork's); the fork's snapshot set keeps its own `0571`/`0576` files,
and upstream's journal entry is renumbered to fork idx 580.
The next merge integrates upstream through `97e84de5ae`
(2026-12-24, 4 commits: the task-named `7a58e9a269` batch of 3 plus
`97e84de5ae`, which landed while the merge was in flight; real merges). The
batch adds no migrations, retired-workflow or lock-content changes; it lands
upstream's bundled `packages/routines-catalog` workspace package (covered by
the `packages/*` workspace glob; its shard weight entries are added where the
fork lists workspaces), upstream's UI layout-shift and Tasks-default-view
work, and the experimental installable-routines directory. Seven files were
changed by both sides since the previous baseline; six auto-merged with both
sides' disjoint edits: `Dockerfile` keeps the fork's plugin-nextcloud-talk
copy/build lines and Sentry optional-peer stage while upstream's
routines-catalog copy lands; `scripts/ci/reviewed-test-dependencies.mjs`
keeps the fork's Soatrix fingerprint comment — both sides independently
recorded the same drizzle-orm@0.45.4 hashes, so the entries collapse to one;
`scripts/run-vitest-stable.mjs`, `vitest.config.ts` and
`tests/runner-e2e/source-sdk-public-inputs.json` keep the fork's entries and
add upstream's; `ui/src/components/Layout.tsx` keeps the fork's
`previousIssuePrefixes` fallback while upstream's skeleton fallbacks land.
The seventh, `scripts/ci/workspaces-b-shard.mjs`, was the one content
conflict — two disjoint weight entries added at the same line — resolved by
keeping both `@paperclipai/plugin-nextcloud-talk` (fork) and
`@paperclipai/routines-catalog` (upstream). In the in-flight merge
`tests/runner-e2e/source-sdk-public-inputs.json` again conflicted on
`packages/shared/src/constants.ts` and `packages/shared/src/index.ts` and now
holds the merged tree's blob hashes (880 entries: upstream's new
`routine-templates` types, validators and their test are added, no entry is
removed; `lockSha256` still equals the committed `report-lock.json` output
and every runtime pin is unchanged, verified with
`source-sdk-public-inputs.mjs --check` against the merged head).
This merge integrates upstream through `193e73e410`
(2026-12-25, 17 commits: the task-named `d062569544` batch of 16 plus
`193e73e410`, which landed while the merge was in flight) and, re-fetched
while in flight, through `af427c75af` (2 more commits: `af427c75af`
externalizes cloud infra defaults into `vars.*` expressions — its edits to
the fork-retired workflow copies `ci-profile`, `cloud-migrator-artifacts` and
`runner-protocol-live-evals` arrive via the merge because upstream maintains
those copies too — and `5239d9af83` retires the production UX labs, design
sandboxes and standalone previews into `ui/storybook/support`; no further
conflicts, no further protected-path changes; a real merge). The
batch adds no migrations and no retired-workflow changes; it does refresh
`pnpm-lock.yaml` (`efeef5209a`) together with the renewed
`tests/runner-e2e/report-lock.json` proof, so `lockfile-trust.mjs` admits the
lock and the SDK registry's `lockSha256` moves to the new report-lock output.
Eleven files were changed by both sides since the previous baseline; the
capability-inventory family dominates. `spec/capability/capabilities.yaml`
and `packages/paperclip-runner/docs/capability-contract.md` are rebuilt from
the merged `skills/paperclip/SKILL.md` and
`skills/paperclip/references/api-reference.md` (162 rows: upstream's new
"Recommend a vetted routine template (Installable Routines)" heading plus the
fork's anchor shifts); the rebuild is validated by regenerating both sides'
committed files byte-exactly from their own skill files before applying it to
the merged tree. `packages/paperclip-runner/generated/capability/*` are
regenerated with the dependency-free
`generate-capability-contract.mjs` against the merged tree.
`generated/capability/semantic-tool-contracts.json`,
`protocol/fixtures/evals/native-execution-seeded.json` and
`protocol/manifest.json` are recomputed because the merged semantic catalog
is a third state — the fork and upstream each added tools to
`semantic-action-catalog.ts` — so `catalogSha256` is now
`8d253103…ff42fc` and the manifest hashes follow; the pipeline is validated
byte-exactly against both sides' committed files first.
`scripts/general-server-shard-durations.json` keeps the fork's re-measured
weights; upstream's twenty removals cover test files the merged tree no
longer has, nineteen of which were already absent from the fork's manifest,
and the fork's one stale entry (`source-trust.test.ts`) is dropped.
`server/src/__tests__/cloud-image-sentry.test.ts` keeps the fork's version
and `scripts/assert-cloud-image-sentry.mjs` is restored: upstream retired the
runtime probe as orphaned and deleted both, but the fork's
production-app-verify Sentry audit still drives the probe — do not adopt
upstream's probe deletion while the fork's audit runs, and do not resurrect
upstream's "every @sentry/node mention sits after the production stage"
invariant, which contradicts the fork's shared-stage install.
`doc/observability.md` keeps the fork's Soatrix GlitchTip deployment
verification section and appends upstream's task execution attempts section.
`tests/runner-e2e/source-sdk-public-inputs.json` again holds the merged
blobs' hashes (880 entries: 16 changed against the fork's registry, 7 against
upstream's; `lockSha256` equals the merged `report-lock.json` output
`5e1f6dab…`, verified with `source-sdk-public-inputs.mjs --check`).
Upstream's other deletions were audited: `cloud-stack-auth.ts` is inlined
into `cloud-trial-types.ts` by upstream itself, the deleted analytics replay
modules were never touched by the fork, and the remaining orphaned script
deletions have no fork references.
The next merge integrates upstream through `1c4e552be3`
(2026-12-23, 11 commits: the task-named `4c226bbb67` batch plus two commits
(`c0466e7b34`, `1c4e552be3`) that landed while the merge was in flight). The
batch adds no migrations, retired-workflow or lock-content changes; six files
(`packages/adapter-utils/src/server-utils.ts`,
`packages/paperclip-runner/src/live/runnerd-codex-transport.ts`,
`server/src/__tests__/dot-runner.test.ts`,
`server/src/__tests__/openapi-routes.test.ts`, `server/src/app.ts`,
`server/src/routes/openapi.ts`) were changed by both sides since the
previous baseline and merged cleanly — an independent three-way re-merge of
each reproduces the merge result exactly, so neither side lost a change.
The next merge integrates upstream through `ef956e436c`
(2026-12-23, 22 commits: the task-named `75b79afa95` batch of 12 plus 10
commits that landed while the merge was in flight, through `c2aba8ee88`,
`7f6b032c6d` and `ef956e436c`). The batch adds no
migrations, retired-workflow or lock-content changes. Upstream split
`AGENT_CHAT_DIRECTIVE` into an `AGENT_CHAT_DIRECTIVE_REFERENCE` constant and
an `AGENT_CHAT_DIRECTIVE_TAIL` with a `renderAgentChatDirective` helper; the
merge keeps that structure and the fork's grouped chat-completion notice
wording in the tail paragraph. Thirteen files were changed by both sides
since the previous baseline; twelve auto-merged and an independent three-way
re-merge of each reproduces the merge result exactly, and
`server/src/services/agent-conversations.ts` resolved by hand keeps both
sides' changes. The generated
`packages/paperclip-runner/generated/capability/capability-contract.md`
conflicted on its header stats and was regenerated from the merged
`spec/capability/source-contract.json` with
`packages/paperclip-runner/scripts/generate-capability-contract.mjs`
(`check-capability-inventory.test.mjs` passes).
Upstream's storybook 11 bump (`8a325e74c5`) was deliberately not carried by
the `ff3cdfe8a9` integration: it changed `pnpm-lock.yaml` without the
reporting-lock proof renewal a fork merge must carry with it (upstream's own
refresh had not merged by `ff3cdfe8a9`, so no upstream commit held both), and
its seven files resolved to the reviewed master state (`1c7a5f302f`). The
`f0579a6a74` merge (PR #97) took upstream's refresh (`164b82bbf3`), which
renewed that proof, so the bump is carried from that merge on: the seven
files
(`packages/paperclip-runner/package.json`, `pnpm-lock.yaml`,
`scripts/storybook-button-usage.mjs`, `scripts/storybook-button-usage.test.mjs`,
`ui/package.json`, `ui/storybook/.storybook/storybook.lock`,
`ui/storybook/map-tooling.test.ts`) hold the merged upstream commit's bytes
again, and `lockfile-trust.mjs` admits the lock because every changed
lock-content file still matches `f0579a6a74` exactly (no commit through
`043c3bdde5` touched a lock-content file, and the fork-only
`packages/plugins/plugin-nextcloud-talk` has no lockfile importer and no
external dependencies, so upstream's refreshed lockfile loses nothing). The
`f0579a6a74` batch also bumps `actions/create-github-app-token` from v3.4.0
to v3.5.0; the fork applies it to the seven retired workflow copies
(`.github/retired-workflows/`), keeping `refresh-lockfile.yml`'s fork guard
(`if: github.repository == 'paperclipai/paperclip'`).
This merge integrates upstream through `7dfd6c7f0e`
(2026-12-23, 35 commits: the task-named `9913dc0dac` batch of 34 plus one
commit that landed while the merge was in flight), and, re-fetched while in
flight, through `23b49333a4` (4 more commits, no further migrations) and
`0eb1c34598` (1 more, retiring upstream's `posthog-direct` telemetry
sender). The
batch carries
upstream's `0577_material_living_tribunal`, renumbered to fork `0581`
(fork numbers are append-only; it builds `CREATE INDEX CONCURRENTLY`, so its
`client.ts` top-level-statements entry follows the new name), and its
snapshot lands as `meta/0581_snapshot.json` patched with the fork's
soft-delete columns from `meta/0580_snapshot.json` (12 keys: `archived_at`/
`deleted_at` on agents, companies, documents, goals, issues, routines) so
`migration-snapshot-drift.test.ts` still compares the merged schema.
Upstream re-trimmed its rolling snapshot window again, colliding with the
fork's `meta/0576_snapshot.json`; the fork's snapshot set keeps its own
`0576`/`0577` files, and upstream's journal entry is renumbered to fork
idx 581. Fifty files were changed by both sides since the previous baseline;
forty-five auto-merged and an independent three-way re-merge of each
reproduces the merge result exactly. Five resolved by hand follow the
recorded patterns: the journal keeps the fork's entries and appends idx 581;
the fork's `0576`/`0577` snapshots stay; `client.ts` keeps the renumbered
top-level-statements list and adds `0581`; and
`tests/runner-e2e/source-sdk-public-inputs.json` — which conflicted on
`packages/shared/src/constants.ts` and `packages/shared/src/index.ts` —
now holds the merged blobs' hashes. Upstream's `Swatinem/rust-cache`
v2.9.2 → v2.9.3 action bump is applied to the two retired workflow copies
that carry it (`.github/retired-workflows/ci-work-benchmark.yml`,
`.github/retired-workflows/runner-windows.yml`); `pnpm-lock.yaml` and
`tests/runner-e2e/report-lock.json` are untouched. Upstream's `3991af1c81`
retired the Status Cards and Summaries features and deleted their server
services; the merge resolution had kept the fork's `notifyStatusCardIssueChange`
hooks (the call in the fork's grouped chat-completion notice and the
fork-added call in heartbeat scheduling), which imported the deleted
`status-card-notifications.ts` and broke the build. The hooks are dropped to
follow the retirement — the fork's grouped server-notice delivery itself
stays — and a later integration must not resurrect them. The `client.ts`
resolution had also dropped upstream's direct-connection URL support
(`directConnectionUrl`, `hasDirectDedicatedConnection`); CI caught the loss
and the file was rebuilt as upstream plus the fork's recorded edits.
The next merge integrates upstream through `5fd5d08503`
(2026-12-24, 64 commits: the task-named `06e379fd` batch of 61 plus three
commits that landed while the merge was in flight, through `9b62b0f7d0` and
`5fd5d08503`), and folds in fork master's own PRs #104 and #105, which landed
on master mid-flight. The batch carries upstream's
`0578_strong_steel_serpent`, `0579_microsoft_teams_bot_flag_runtime_hook` and
`0580_quarantined_issues_to_private`, renumbered to fork `0582`–`0584`, and
upstream's `0581_round_northstar`, renumbered to fork `0585` (fork numbers are
append-only; `0585_round_northstar` builds `CREATE INDEX CONCURRENTLY`, so its
`client.ts` top-level-statements entry follows the new name). Upstream trimmed
its rolling snapshot window again — its `meta/0574_snapshot.json` became
`meta/0578_snapshot.json` and its `meta/0573_snapshot.json` became
`meta/0581_snapshot.json`, colliding with the fork's files of those names —
so the fork's snapshot set keeps its own `0578`/`0581` files, and upstream's
land as `meta/0582_snapshot.json`/`meta/0585_snapshot.json`, with `0585`
patched to carry the fork's soft-delete columns from the fork's `0581`
snapshot (12 keys: `archived_at`/`deleted_at` on agents, companies, documents,
goals, issues, routines) so `migration-snapshot-drift.test.ts` still compares
the merged schema; the journal keeps the fork's entries and appends idx
582–585. Sixty-four files were changed by both sides since the previous
baseline; fifty-one auto-merged and an independent three-way re-merge of each
reproduces the merge result exactly. The rest resolved by hand follow the
recorded patterns: upstream shipped the same 1 MiB `spawnSync` `maxBuffer`
bump the fork had already patched in `scripts/application-node-policy.test.mjs`,
`scripts/docker-cache-export-policy.mjs` and
`server/src/__tests__/cli-invocation-safety.test.ts`, so the fork's commented
versions stay; upstream replaced the fork's recursive-halving
`compileRedactionPatterns` in `server/src/services/run-failure-diagnostics.ts`
with bounded-chunk redaction (`MAX_CHUNK_PATTERNS`/`MAX_CHUNK_CHARS` plus
literal fallbacks) that covers the same degraded-redaction behavior, so the
fork's helper is dropped and a later integration must not resurrect it;
upstream retired the legacy cloud fast-response key store and deleted
`tests/e2e/onboarding-mobile-desktop-nudge.spec.ts`, whose only fork delta was
a slow-runner timeout comment, so the deletion stands and must not be
resurrected; and `tests/runner-e2e/source-sdk-public-inputs.json` again holds
the merged blobs' hashes (875 entries verified against the merged tree).
Upstream's `release-workflow-injection.test.ts` (`48aa5da6a`) reads
`.github/workflows/release.yml`, which the fork retired (`5d63fbdb3`), so the
test's guard covers the retained release workflows (`release-smoke.yml`,
`release-verify.yml`) instead — CI caught the missing file on the first head;
do not resurrect `release.yml` or drop the retained-workflow scoping.
Upstream's edits to its seventeen retired workflow definitions are applied to
the `.github/retired-workflows/` copies; no workflow is restored and none
newly retired. `pnpm-lock.yaml` and `tests/runner-e2e/report-lock.json` hold
upstream's exact bytes from `5fd5d08503`, which `lockfile-trust.mjs` admits
because every changed lock-content file matches that commit exactly. That
lock bumps `drizzle-orm` from `0.45.2` to `0.45.4`, which required
re-recording the two reviewed-closure fingerprints in
`scripts/ci/reviewed-test-dependencies.mjs` (`index.js` now `78267624…`,
`pg-core/index.js` now `0c6d8eec…`; full hashes in the contracts map). Those
hashes are fork-maintained: upstream does not run the fork's
`qualify_test_selection` job that enforces them, so an upstream drizzle-orm
bump arrives with stale hashes, and a later integration that bumps
drizzle-orm must recompute both entries with `dependencyFingerprint` against
the npm tarball the lock's integrity field pins, confirming the closure still
parses with no runtime loaders or external imports (the only reviewed-closure
delta this time was the version constant in `version.js`).
The next merge integrates upstream through `142fe05cb4`
(2026-12-24, 18 commits, the whole outstanding range; re-fetched while the
merge was in flight and upstream had not moved). The batch carries upstream's
`0582_quarantined_artifacts_issues_to_private`, renumbered to fork `0586`
(fork numbers are append-only). The migration is UPDATE/INSERT-only — it
builds no `CREATE INDEX CONCURRENTLY`, so it stays out of the `client.ts`
top-level-statements set — and upstream ships no snapshot for it: the fork's
snapshot set is unchanged, and upstream's journal entry is renumbered to
fork idx 586. Upstream's `low-trust-task-privacy-routes.test.ts` reads the
migration by its upstream filename and is re-pointed at the fork's
`0586_quarantined_artifacts_issues_to_private.sql` with a `Soatrix` comment.
`tests/runner-e2e/source-sdk-public-inputs.json` again holds the merged
tree's blob hashes (877 entries: upstream's new
`packages/shared/src/microsoft-teams-tools.ts` and its test are added, no
entry is removed; every runtime pin is unchanged and `lockSha256` still
equals the committed `report-lock.json` output, since no lock-content file
changed in the range), and `staleSdkPublicInputs` against the merged head
reports no stale inputs. Upstream's Phase 2 retirement of the legacy
`sourceTrust` outbound quarantine and promotion routes (`f7e9794379`) deletes
`server/src/services/source-trust.ts`,
`server/src/services/document-source-trust.ts`,
`server/src/routes/records-trust.ts`,
`server/src/__tests__/source-trust.test.ts` and
`ui/src/components/SourceTrustBadge.tsx`, none of which the fork had changed
since the previous baseline, so the deletions stand and must not be
resurrected. Twenty-three files were changed by both sides since the previous
baseline; twenty-one auto-merged and an independent three-way re-merge of
each reproduces the merge result exactly. The other two follow the recorded
patterns: the journal keeps the fork's entries and appends renumbered idx
586, and the SDK registry is regenerated from the merged tree. Upstream's
Microsoft Teams connected-agent task tools (`a9dad36226`, `142fe05cb4`) land
behind the `enableTeams` managed experimental flag; no fork-guarded behavior
in the touched files conflicts with them.
The next merge integrates upstream through `f238d02c1a`
(2026-12-24, the task-named #27137 — it honors a board Retry as human
direction for a low-trust boundary task and refuses an out-of-boundary
self-wake monitor at schedule time) and, re-fetched while the merge was in
flight, through `46959e9eb4` (1 more commit — #27148, which wraps long
inline issue and external links in markdown). The batch adds no migrations,
no retired-workflow changes, no lock-content changes and no SDK-registry
inputs, so `client.ts`, the journal, the snapshots and
`tests/runner-e2e/source-sdk-public-inputs.json` are unchanged. Two files
were changed by both sides since the previous baseline and auto-merged with
both sides' disjoint edits:
`server/src/services/native-runtime/paperclip-runner-tool-authority.ts`
keeps the fork's `comment_on_task` `interrupt` passthrough and the three
narrowed `heartbeatRuns` `.for("update")` selects while upstream's
`issueWithinResolvedLowTrustBoundary` import and `wakeKeepsTrust` boundary
check land, and `ui/src/components/MarkdownBody.tsx` keeps the fork's
`previousIssuePrefixes` known-prefixes key while upstream's link-wrapping
changes land. The batch's other files carry no fork divergence and match
upstream's tree exactly. Fork master's own #110 `LazyMarkdownEditor` test
fix does not overlap the batch.
This merge integrates upstream through `12c19ade53` (59 commits from `96ae46aa`, a real merge), bringing fork master to upstream HEAD. The batch adds the fork-renumbered migration `0586_quarantined_artifacts_issues_to_private.sql` (upstream `0582`, kept out of `MIGRATIONS_WITH_TOP_LEVEL_STATEMENTS`) and its `client.ts` `PUBLISHED_MIGRATION_HASHES` key; no retired-workflow or lock-content changes. Fork behavior is preserved where it diverges from upstream: the Docker `cloud-server-deps` Sentry optional-peer stage, `doc/observability.md` Sentry monitoring (upstream replaced it with vendor-neutral hooks the fork does not adopt), `comment_on_task` `interrupt:true` with optional `baseRevisionId` on `write_task_document`, and the `.github/workflows/sentry-contract.yml` workflow plus `server/src/__tests__/cloud-image-sentry.test.ts` file that upstream deleted but the fork retains; the fork also keeps the Sentry source modules and their wiring — `server/src/sentry.ts`, `sentry-dsn.ts`, `sentry-links.ts`, `sentry-run-failure-policy.ts`, `ui/src/lib/sentry.ts`, `ui/src/components/SentryGate.tsx`, wired into `server/src/index.ts`, the error handler, auth session, heartbeat, run-failure reporting and UI error boundaries, plus their tests — so server and browser error reporting to GlitchTip is preserved.
This merge integrates upstream through `145a2fb29e` (50 commits from `12c19ade53`, two real merges: the task-named `df3e16b470` batch of 46 plus 2 commits that landed while the first merge was in flight, through `9f395389e5`, and 2 more that landed while it was in flight, through `145a2fb29e`), bringing fork master to upstream HEAD. Upstream's `no key update` lock-mode change in `paperclip-runner-tool-authority.ts` is merged with the fork's narrowed `heartbeatRuns` selects (fork projection, upstream lock mode); its driver/transport changes in the same batch touch no capability-catalog or migration files. The batch adds three upstream migrations — `0584_confused_jack_flag` / `0585_neat_cannonball` / `0586_yielding_sway` — renumbered to fork `0588`–`0590` (fork numbers are append-only; fork 0584-0587 hold upstream's 0580-0583): `0588` joins `MIGRATIONS_WITH_TOP_LEVEL_STATEMENTS` in `client.ts` (it builds `CREATE INDEX CONCURRENTLY`), `0589`/`0590` stay out, and their snapshots land as `meta/0588_snapshot.json`–`meta/0590_snapshot.json` patched with the fork's soft-delete columns (`archived_at`/`deleted_at` on `agents`, `companies`, `documents`, `goals`, `issues`, `routines`) copied verbatim from the fork's `0587` snapshot, so `migration-snapshot-drift.test.ts` still compares the merged schema. Upstream retired its `cloud-server-deps` Docker stage, `CLOUD_BUNDLED_SERVER_DEPS` plumbing and the docker-cache-export-policy/docker-build-stamp assertions that pin it; the fork keeps the stage as the isolated Sentry install for the hosted image (the behavior PR #120 preserved), so those hunks keep the fork side. The capability family is regenerated from the merged catalog: `generated/capability/semantic-tool-contracts.json` now carries upstream's new `create_routine_template` action (81 entries) beside the fork's optional `baseRevisionId` on `write_task_document`, the seeded eval fixture's `catalogSha256` is recomputed from the merged catalog, and `protocol/manifest.json` is rebuilt (only the seeded-fixture hash differs from upstream). Upstream's lockfile-only dependency bumps in `scripts/typecheck-sandbox-providers` (modal 0.12.1, novita-sandbox 2.1.7, cbor-x 1.6.12, tar normalized to a single 8.1.10) are not adopted — the fork's reviewed lock stands, and the fork already pins `tar` 8.1.10 for the createos plugin. `tests/runner-e2e/source-sdk-public-inputs.json` is regenerated for the merge head.
This merge integrates upstream through `14c659c832` (2 commits from `145a2fb29e`, folded into open PR #128 while its first CI run was red) and repairs that first run's two root causes. The `145a2fb29e` resolution had left every lock-content file at fork bytes while the nested `scripts/typecheck-sandbox-providers/pnpm-lock.yaml` auto-merged into a third state matching neither side; the policy job rejected it ("do not commit … pnpm-lock.yaml") and every frozen install failed with `ERR_PNPM_LOCKFILE_CONFIG_MISMATCH` (the merged `pnpm-workspace.yaml`/`patches/` state is upstream's, which the fork's pre-`#27257` lock does not describe). The repair takes upstream's exact bytes for every changed lock-content file — `pnpm-lock.yaml`, the nested provider lock, and the `tests/runner-e2e/report-lock.json`/`.patch` proof — which `lockfile-trust.mjs` admits through its upstream-merge rule (every changed lock-content blob equals the merged upstream commit `14c659c832`), and the SDK registry's `lockSha256`/`pnpm-lock.yaml` pins move to the new report-lock output via `tests/runner-e2e/source-sdk-public-inputs.mjs --write`. The provider bumps the previous passage declined are adopted with the lock they belong to; the fork's provider manifests are untouched, so the reviewed-lock concern does not apply. The same first run also failed typecheck and the UI build with `TS2307: Cannot find module './plugin-module-origins'`: upstream's orphan retirement (`c28eaa4a4a`) deleted `ui/src/lib/plugin-module-origins.ts`/`.test.ts` — dead upstream because upstream had already retired `ui/src/lib/sentry.ts` before the previous baseline — while the fork's own `ui/src/lib/sentry.ts`/`sentry.test.ts` still import them; both files are restored from fork master (unmodified since the fork added them), and a sweep of every path that commit deleted finds no other fork references. The `14c659c832` merge conflicts once, in `server/src/services/task-interruption-presentation.ts`: upstream's `AI_PROVIDER_BUDGET_EXHAUSTED_ERROR_CODE` import and its budget-exhausted projection land beside the fork's `captureTaskInterruptionFailure` routing, with a Soatrix comment marking the fork's reporter substitution.

This PR's post-QA repair on the open integration PR (Soatrix/paperclip#128): the upstream merge (12c19ade53 → 14c659c832) had dropped the fork's org-chart flow-lights feature, which upstream's tree does not contain. FlowLayer.tsx, flow.ts, FlowLayer.test.tsx, flow.test.ts, flow-lights.stories.tsx and motion-tokens.css are restored byte-identical to fork master (2c0874c5d4, PR #127 "Draw org chart flow lights on reporting lines"), and OrgChart.tsx, server/src/realtime/org-flow-hint.ts, server/src/realtime/live-events-ws.ts and ui/src/lib/page-visibility.ts now match fork master exactly, so this integration deletes or modifies nothing from fork master. The fork-specific recovery fix is kept: server/src/services/recovery/assigned-work-sweep.ts excludes `fresh_continuation_limit_reached` marker holds from the no-replay reconciliation-hold scan (loadFacts and listSuspects, `IS DISTINCT FROM`) so only holds whose person-owned fresh-continuation check hit the unattended-work limit are excluded; every other resolved no-replay reconciliation hold stays a person's wait (protects assigned-work-invariant.test.ts / unattended-work-stress.test.ts). Upstream does not touch this file in-range. Baseline remains 14c659c832 (upstream HEAD integrated by this PR); upstream commits after it belong to the next chain.

This merge integrates upstream through `50ddda9042` (2026-12-27, 20 commits from `14c659c832`, a real merge; branch `upstream/sync-50ddda9042` off fork master `86bd514f9a`), bringing fork master to upstream HEAD. The merge-base is the previous baseline, so there are no textual conflicts; upstream adds no migrations and no retired-workflow changes. The batch refreshes `pnpm-lock.yaml` (`1ebd89f8ed`) together with the renewed `tests/runner-e2e/report-lock.json`/`.patch` proof; the merge takes upstream's exact bytes for all three (byte-identical to `50ddda9042`), which `lockfile-trust.mjs` admits through its upstream-merge rule, and `tests/runner-e2e/source-sdk-public-inputs.mjs --write` against the merged head reports `changed:false`/`lockPinChanged:false`/`runtimePinsChanged:false` — the fork's re-hashed `packages/plugins/sdk/*` and `packages/shared/src/constants.ts` registry entries stand beside upstream's refreshed `feature-catalog.ts`, `types/instance.ts`, `validators/instance.*` and `pnpm-lock.yaml` entries. Seventeen files were changed by both sides since the previous baseline; every one auto-merges to the exact ideal three-way result (verified with `git merge-file fork base upstream` against the merged tree), so both sides' edits are present in each: `server/src/services/heartbeat.ts` keeps the fork's `taskRetryRequestId` continuation-ownership extension and `retiring` stop-blocker option while upstream's `deferResumedRunForReviewedChatBinding` wait and `exitedBeforeProviderTurn` stop recovery land; `server/src/services/heartbeat/run-control.ts` keeps the fork's `retiring` option, `automaticRetryInputHold` skip and `captureException` substitution beside upstream's `localExecutorExitedBeforeProviderTurn` acknowledgement; `server/src/services/native-runtime/native-session-executor.ts` keeps the fork's Soatrix-marked provider-installation admission rejection and interrupt-failed-turn handling beside upstream's `beforeProviderTurn` native stop recovery; `server/src/services/run-failure-report.ts` keeps the fork's GlitchTip import split beside upstream's named scheduled-retry receipt-limit diagnostics (upstream's plugin-checkpoint-status additions to `run-failure-diagnostics.ts` land wholesale; the fork's only change there is a blank line); `ui/src/context/LiveUpdatesProvider.tsx` keeps the fork's `agent_interrupted` toast suppression beside upstream's `invalidateQueries` migration; `tests/e2e/onboarding-resume.spec.ts` keeps the fork's `ignoreErrors` unroute beside upstream's afterEach drain; `.github/scripts/tests/ci-routing.test.mjs` keeps the fork's `retired-workflows/` paths beside upstream's paperclip-lockfile-bot allowlist case; the rest (`doc/ci-workflows.md`, `docs/api/issues.md`, `server/src/__tests__/server-git-inventory.test.ts`, `server/src/routes/issues.ts`, `server/src/routes/openapi.ts`, `ui/src/index.css`, `ui/src/pages/IssueDetail.tsx`) carry both sides likewise. The files that differ from fork master all lie inside the upstream range, so the fork's org-chart flow-lights feature and the `assigned-work-sweep.ts` fresh-continuation recovery fix carry over untouched.

This merge integrates upstream through `9f49a087ce` (2026-12-27, 3 commits from `50ddda9042`, a real merge; branch `upstream/sync-9f49a087` off fork master `c82594d52`), bringing fork master to upstream HEAD. The merge-base is the previous baseline, so no ancestry repair was needed; the range touches no migrations, no retired-workflow changes and no lock-content files, so `lockfile-trust.mjs` admits the lock unchanged. One file was changed by both sides since the previous baseline: `server/src/services/native-runtime/paperclip-runner-tool-authority.ts` resolved by hand — upstream's `retryTransientLockContention` / `reclaimReservation` deadlock-retry structure for the API capture settlement path lands together with the fork's narrowed `heartbeatRuns` column projection and guard order (`reclaimReservation == cleaned && !storageAttempted`, so the reservation-delete condition is unchanged). The files that differ from fork master all lie inside the upstream range, so the fork's org-chart flow-lights feature, the `assigned-work-sweep.ts` fresh-continuation recovery fix, the Docker `cloud-server-deps` Sentry stage and the GlitchTip/Sentry wiring carry over untouched.

This merge integrates upstream through `9753421d` (2026-12-27, 22 commits from `9f49a087ce`, a real merge; branch `upstream/sync-9753421d` off fork master `152a1adf94`), bringing fork master to upstream HEAD. The merge-base is the previous baseline, so no ancestry repair was needed; the range touches no migrations, no retired-workflow changes and no lock-content files, so `lockfile-trust.mjs` admits the lock unchanged. Two files were changed by both sides since the previous baseline and resolved by hand: `doc/observability.md` keeps the fork's Sentry Error Monitoring section (bundled audited SDK for Soatrix images) instead of upstream's vendor-neutral hooks framing, and `server/src/middleware/error-handler.ts` keeps the fork's `reportToSentry`/`captureException` path instead of upstream's `reportToErrorReporter`/`reportServerError` rename. The files that differ from fork master all lie inside the upstream range, so the fork's org-chart flow-lights feature, the `assigned-work-sweep.ts` fresh-continuation recovery fix, the Docker `cloud-server-deps` Sentry stage and the GlitchTip/Sentry wiring carry over untouched.

This merge integrates upstream through `4e03010730c` (upstream/master HEAD, 416 commits from `9753421d`; branch `upstream/sync-4e03010730c` off fork master `35d7b80d3af`), bringing fork master to upstream HEAD. The merge-base is `9753421d`, the previous baseline; `git merge -s ours --no-edit 9753421d` was recorded first to preserve ancestry since earlier integrations were squash-merged. The range touches no migrations and no retired-workflow changes. Lock-content files (`pnpm-lock.yaml`, `patches/`) changed; patch hashes under `patchedDependencies` were updated accordingly (verified gate (a)). No new `#[ignore]` subprocess helpers appear in the Rust suites, so gate (b) requires no helpers-set change. Forty-two files were changed by both sides and resolved by hand: UI files kept the fork's LazyMarkdownEditor `handingOff` focus-transfer mechanism (`LazyMarkdownEditor.tsx`), the Companies bulk archive/restore/delete UI (`Companies.tsx`), the InlineEditor conflict-guarded autosave (`InlineEditor.tsx`, `InlineEditor.test.tsx`), and the TaskChatComposer `holdReady`-based editor swap tests (`TaskChatComposer.lazy.test.tsx`); e2e tests kept the fork's agent-chat-projects-repositories handoff test (`agent-chat-projects-repositories.spec.ts`), the chat-adapters retry-in-place flow (`chat-adapters-ui-providers.spec.ts`), and the completed-task-paused-assignee navigation timeout (`completed-task-paused-assignee.spec.ts`); CI shard durations retained fork-hosted-runner measurements (`general-server-shard-durations.json`); IssueDetail's unused `IssueDetailActivityTab` was removed to match upstream. All fork-specific migrations, retired workflows, capability contracts, and the source-sdk-public-inputs lock were preserved.

This merge integrates upstream through `3cc5d7214c7` (upstream/master HEAD, 13 commits from `4e03010730c`; branch `upstream/sync-4e03010730c` off fork master `35d7b80d3af`), bringing fork master to upstream HEAD. The merge-base is `4e03010730c`, the previous baseline, so no ancestry repair was needed. The range carries upstream's migrations `0587_fancy_the_leader` through `0604_giant_namorita`, which collide with the fork's own `0587_crazy_rachel_grey`–`0590_yielding_sway` (fork numbers are append-only); they are renumbered to fork `0591`–`0608` (`.sql` files, `meta/` snapshots and `_journal.json` idx entries), and `0607_gray_strong_guy.sql` (`CREATE INDEX CONCURRENTLY`) joins `MIGRATIONS_WITH_TOP_LEVEL_STATEMENTS` in `packages/db/src/client.ts` with its `client.test.ts` reference re-pointed. Fork migrations `0587`–`0590` and their snapshots/journal entries are untouched. Lock-content files (`pnpm-lock.yaml`, `patches/`) changed; patch hashes under `patchedDependencies` were updated accordingly (`@grpc/grpc-js` 1.14.5→1.14.6; verified gate (a)). No new `#[ignore]` subprocess helpers appear in the Rust suites, so gate (b) requires no helpers-set change. Conflicts resolved by hand: `_journal.json` keeps the fork's entries and appends idx 591–608; `ui/src/components/LazyMarkdownEditor.tsx` keeps upstream's explicit fallback-textarea handlers together with the fork's editor-handoff refs and logic; `tests/runner-e2e/source-sdk-public-inputs.json` took the fork `lockSha256` side and was regenerated with `source-sdk-public-inputs.mjs --write`. All fork-specific migrations, retired workflows, capability contracts, and the source-sdk-public-inputs lock were preserved.

Until PR #74 the
prior PRs were squash-merged, so git's merge-base with upstream stayed at
`76e76061fa` even though master's tree already held upstream through
`eab0d82b25`, and every integration re-conflicted on fork-patched regions:
resolve each conflict hunk by keeping the fork side when the batch did not
touch that region (check `git diff <previous baseline>..<target> --
<file>`), taking upstream's side when the fork never patched it, and merging
both when they overlap. From PR #74 on the merge-base is the previous
integration point, so a merge only conflicts where both sides changed a file
since it. The PR #74 batch (`eab0d82b25` through `0bc8f6fc833f`) and the PR
#84 batch (`0bc8f6fc833f` through `8f02f0d03b`) add no migrations. This batch
(`8f02f0d03b` through `6dfa6a5952`) carries upstream's
`0573_narrow_jasper_sitwell`, renumbered to fork `0577` (fork numbers are
append-only; fork 0572-0576 hold upstream's 0568-0572, so upstream's 0573
clashed) — its `client.ts` top-level-statements entry follows the new name
(it builds `CREATE INDEX CONCURRENTLY`), and its snapshot lands as
`meta/0577_snapshot.json` patched with the fork's soft-delete columns from
`0576` so `migration-snapshot-drift.test.ts` still compares the merged
schema. Fork
migrations `0564_soft_delete_companies` and `0565_add_archived_deleted_at_
to_entities` are renumbered to `0567`/`0568` here because upstream claimed
0564-0566 first, and upstream's `0564_jazzy_spacker_dave` /
`0565_first_obadiah_stane` are in turn renumbered to `0569`/`0570` because
the target branch already contains migrations through `0565` (numbers are
append-only; their `client.ts` top-level-statements entry follows the new
name). Content is unchanged, and the runtime migrator skips already-applied
migrations by content hash or name. The renumbering also reorders the applied
sequence (upstream ran jazzy → obadiah → low_mentallo; here low_mentallo at
`0566` applies first), so the newest snapshot `meta/0570_snapshot.json` —
which upstream generated before `low_mentallo`'s partial indexes and without
the fork's soft-delete columns — is patched to the merged schema state
(soft-delete columns copied verbatim from the fork's `0563` snapshot, the
five `execution_workspace*`/`workspace_operations` partial indexes from
`0566`) to keep `migration-snapshot-drift.test.ts` green. The drift test's
"commit the generated migration" advice does not apply to an integration:
its generated `ALTER TABLE ... ADD COLUMN` statements would re-add columns
the renumbered `0567`/`0568` already create and fail on a fresh database.
The `0bb512cd` integration renumbers upstream's `0568_heavy_morlun` through
`0572_wise_frightful_four` to fork `0572`–`0576` (fork numbers are
append-only; their `client.ts` top-level-statements entries follow the new
names, and their snapshots land as `meta/0572_snapshot.json`–
`meta/0576_snapshot.json`, with `0576` patched to carry the fork's
soft-delete columns from `0571`), and drops the merge-re-introduced upstream
copies `0564_jazzy_spacker_dave`, `0565_first_obadiah_stane` and
`0567_minor_nebula` that the fork already integrates under `0569`/`0570`/
`0571`. The `711bb82007` integration renumbers upstream's
`0574_busy_stephen_strange` / `0575_tan_loners` to fork `0578`/`0579` (fork
numbers are append-only; upstream renumbered its own snapshots too — its
`meta/0569_snapshot.json`/`meta/0570_snapshot.json` became `meta/0574_`/
`meta/0575_`, clashing with fork's — so both sides had added
`meta/0574_snapshot.json`/`meta/0575_snapshot.json`; the fork's stay, and
upstream's land as `meta/0578_snapshot.json`/`meta/0579_snapshot.json`, with
`0579` patched to carry the fork's soft-delete columns from `0577` since the
drift test reads only the newest snapshot). Their `client.ts`
top-level-statements entries follow the new names.

The two blocks at the end are machine-checked by
`.github/scripts/tests/soatrix-fork-inventory.test.mjs`, which runs in the
`ci / policy` job. An integration that deletes a listed test file, or a listed
fork test by name, fails that job. If a fork behavior is deliberately retired,
remove its entries here in the same commit and say why in the PR.

## How to integrate upstream without losing fork behavior

Integrate the whole outstanding range in one merge, up to the current upstream
HEAD, however many commits that is. Do not cap, split or cherry-pick it: a
later upstream commit often fixes an earlier one, so a partial range creates
conflicts and failures that upstream has already resolved. If CI fails on
upstream code, look for a newer upstream fix and merge the new HEAD before
writing one here.

1. Set `BASE` to the last integrated upstream commit (the Baseline above) and
   `TARGET` to upstream HEAD, and branch from fork master. If
   `git merge-base HEAD $TARGET` is not `BASE`, an earlier integration was
   squash-merged and git no longer knows that `BASE` is in the tree. Record it
   first, then merge:

   ```sh
   git merge -s ours --no-edit $BASE   # ancestry only, changes no file
   git merge --no-ff $TARGET
   ```

   Without the first command git compares against a much older base. For
   `eab0d82b25..ca238ab680` (11 commits) that gave 47 conflicting files and
   silently duplicated upstream code in two more; with it there were none.
   Use `-s ours` only for a `BASE` that master already contains, never for
   `TARGET`, because it discards every change it is given. Merge the pull
   request with a merge commit, not a squash, so the ancestry is kept. Never
   reset.
2. Keep the fork's changes. A file that upstream did not change between `BASE`
   and `TARGET` must come out identical to fork master, so this must list only
   this inventory, renumbered migrations and deliberate adaptations that the
   pull request explains:

   ```sh
   comm -23 <(git diff --name-only origin/master HEAD | sort) \
            <(git diff --name-only $BASE $TARGET | sort)
   ```

   For every file that both sides changed since `BASE`, compare the result
   with a three-way merge (`git merge-file fork base upstream`). A file
   whose result equals one side exactly lost the other side's change. PR #24's
   first attempt lost upstream code in 9 files this way and lost the fork's
   chat-provenance rule in one file, which caused most of its CI failures.
   When upstream ships its own fix for something the fork already patched,
   keep the fork's version unless upstream's covers the same behavior and the
   fork's guarded test still passes; record the change here.
3. Never delete a test to make CI pass. When an upstream test reads a workflow
   that the fork retired, point it at `.github/retired-workflows/` instead.
   When upstream edits a retired workflow, git reports a modify/delete
   conflict. Resolve it by applying the edit to the copy in
   `.github/retired-workflows/` and keeping the file deleted from
   `.github/workflows/`. Never restore a retired workflow, and never add a
   macOS, Windows or arm64 job: production is linux/amd64.
   `.github/scripts/tests/soatrix-retired-workflows.test.mjs` fails the
   `ci / policy` job if either happens.
4. When an upstream test contradicts a deliberate fork behavior, change only
   the assertion that differs and mark it with a `Soatrix` comment.
5. Run `node --test .github/scripts/tests/soatrix-fork-inventory.test.mjs .github/scripts/tests/soatrix-retired-workflows.test.mjs`.

## Fork behaviors by area

### Native and ACPX runner recovery
- Missing active turns with unknown outcomes stay fenced for operator
  reconciliation instead of being replaced (`e3c53e073`, `8d3db8bd0`,
  `9543728a3`). Tests: `native-session-runtime.test.ts`,
  `codex-app-server-driver.recovery.test.ts`.
- Codex stop receipts are drained behind a durable stop fence so usage is not
  lost at a suspension boundary (`b481a26e8`, `1a74fc22b`). Since PR #24 the
  drain skips the interrupt terminal that the stop itself caused, so suspension
  stays transparent to upstream's restart continuation. Tests:
  `runner-core/tests/codex_provider.rs` (durable stop),
  `runnerd-restart-continuation.test.ts` (upstream).
- ACPX turn stall watchdog, bounded receipt drain and owned shutdown
  (`db3615eef`, `b34459c70`, `6253b9fdc`, `0864bcc4e`, `b82753113`). Tests:
  `turn-stall-watchdog.test.ts`, `acpx-sidecar-watchdog.test.ts`,
  `turn-cancellation.test.ts`, `acpx_provider_turns.rs`.
- Claude custom gateway retries are bounded and the cap survives launch
  sanitization (`636353726`, `78ef34d14`). Tests: `claude-gateway-retry.test.ts`.
- Provider failures report their closed classification (provider, phase,
  category, retryability) without private text (`326e461f1`). Tests:
  `runnerd-codex-transport.test.ts`, `provider-failure.test.ts`.
- Claude ACP rate-limit terminals keep their evidence; unobserved provider
  terminals are not continued automatically (`f9a2c9796`, `6b6e0ee29`,
  `125e22a16`). Tests: `acpx_event_projection.rs`, `native-provider-failure.test.ts`.
- A prior run's Codex skills snapshot is replaced on a fresh launch
  (`978bbe815`). Tests: `runnerd-codex-transport-skills-home.test.ts`.

### Task retry, disposition and recovery
- Automatic task Retry is refused after an unknown provider outcome or a
  recorded operator Stop, revalidated before wake admission, and fenced at the
  final provider handoff (`779c02dba`, `ae19ba171`, `eead59905`, `6ce74cab1`,
  `7d3a5d97b`). Tests: `task-retry.test.ts`, `execution-recovery-attempt.test.ts`,
  `github-retry-and-recovery.integration.test.ts`.
- Provider-limit retries bind to canonical runner receipts and keep their budget
  across restarts; refused-resume continuation budgets persist (`1145a7749`,
  `cf6b600f4`, `c130c7613`, `d9036f00e`). Tests:
  `native-provider-limit-cooldown.integration.test.ts`,
  `native-resume-refused-continuation.integration.test.ts`,
  `fresh-continuation-fallback.test.ts`.
- Disposition repairs reuse admission-rejected repairs, guide owners to update
  the task disposition, and duplicate bounded retries coalesce (`4c1b816a3`,
  `cb78262b6`, `13b0f0f89`). Tests: `disposition-repair-admission.test.ts`,
  `heartbeat-retry-scheduling.test.ts`.
- Stale stalled-dependency wakes are revalidated before dispatch; dependency
  wakes respect an active Board escalation (`f5cde06a7`, `b9750ca4d`). Tests:
  `heartbeat-stale-queue-invalidation.test.ts`,
  `heartbeat-issue-liveness-escalation.test.ts`.
- A hard crash or container replacement can leave a legacy run `running` with
  `process_detached` forever when its controller boot is gone and its child's
  process proof is unprovable due to a different container / PID namespace. The
  reaper now treats that child as gone and finishes the run as `process_lost`
  with `controllerReplaced`, so the restart lane requeues the task. A remote
  (sandbox) child stays `process_detached`, because a gone local controller does
  not prove the remote process stopped. Tests:
  `recovery-stale-issue-lock-sweep.test.ts`.
- A parked continuation summary must not cancel an executor continuation after
  the execution policy bounced the task back with `changes_requested`: the
  summary's wait-for-review advice was written when the earlier run ended in
  `in_review` and predates the bounce, so the queued
  `issue_continuation_needed` run is the executor's requested next move, not a
  stale poll. Without the escape the run is cancelled with
  `issue_continuation_waiting_on_review` and the signoff flow stalls
  (e2e regression: `signoff-policy.spec.ts` "changes requested: reviewer
  bounces back to executor"). Tests: `run-dispatch/domain/policy.test.ts`.
- A deploy-interrupted task that the automatic disposition settled into a
  no-replay record (`automaticRecovery.replay = blocked`) restarts
  automatically when nothing unsafe is outstanding. The settle blocks the task
  in the same transaction that resolves the hold and writes no block receipt
  for an interrupted legacy run, so the fresh-continuation fallback's
  person-owned gate mis-read the settle's own block as a person's decision
  (`blocked_by_another_decision`) and re-parked the task every hour; and the
  assigned-work sweep claimed the task and enqueued wakes the execution gate
  refused on every backoff. The fallback now recognizes the settle-recorded
  block in `holdOwnsBlockedStatus` (no status decision, block timestamp within
  a minute of the settle's own `recordedAt`), continues from saved work, and
  settles the hold so the gate stops refusing; the sweep's suspect list
  excludes tasks a resolved reconciliation hold still blocks (the same
  predicate the gate checks), so the claim-and-refusal churn is gone. A
  person's later block (a status decision, or a block that predates the
  settle's record) still parks the task for its owner, and the active-hold
  repair path is unchanged. Double-run protection is untouched: the fallback
  stays idempotent per source run, respects the successor, hourly and
  consecutive caps, and always starts a fresh run, never a replay. Tests:
  `assigned-work-invariant.test.ts`, `fresh-continuation-fallback.test.ts`.

### Agent-to-agent interrupts
- An agent can post a comment with `interrupt: true` to stop another agent's
  live run and continue it at once with that comment. Upstream allows only users
  to do this. The comment's wake is saved before the stop, runtimes that need a
  person to continue are refused, and agents can interrupt a task once every 10
  minutes. Tests: `agent-comment-interrupt-routes.test.ts`.

### Authorization and chat provenance
- A continued ancestor's message from another task withholds chat tools without
  failing the run's provenance (`738ede15c`; ported to upstream's SQL walk in
  PR #24). Tests: `run-origin-cross-task.test.ts`.
- Agent HTTP denials are correlated without private payloads (`1f962ca31`).
  Tests: `http-log-redaction.test.ts`, `issue-agent-mutation-ownership-routes.test.ts`.
- Personal MCP OAuth: explicit renewable consent and offline scope (`fe52a91e9`,
  `49859ee53`, `abadc90a6`). Tests: `public-mcp.test.ts`, `discovery.test.ts`.
- Chat-created task updates post one grouped server notice with the task link
  instead of starting a `chat_task_completed` working turn in the conversation.
  This covers every upstream outcome (`done`, `blocked`, `in_review`,
  `cancelled`, `stopped`, `still_running`, and replies to follow-ups), each with
  its own wording. `deliver` in `server/src/services/chat-completion-delivery.ts`
  never wakes the agent, the reason is not an independent conversation wake cause
  (`server/src/services/heartbeat/queue.ts`), and `isConversationExecutionWake`
  skips it so a replayed receipt cannot start a turn either
  (`server/src/lib/conversation-wake-policy.ts`). Notices are posted as soon
  as they are due: upstream's hold (`chatUpdateTiming`) saves agent turns, and a
  notice starts none, so `deliver` does not apply it. Keep notice-only when an upstream merge
  adds an outcome or a wake path: add its wording to `NOTICE_OUTCOMES`.
  `AGENT_CHAT_DIRECTIVE` and the Conversation tasks section of
  `skills/paperclip/SKILL.md` say the same. Tests:
  `server/src/__tests__/agent-conversation-delivery.test.ts`,
  `server/src/services/heartbeat/queue.test.ts`.


### Realtime / live events
- Live `activity.logged` events carry an optional org flow hint
  (`server/src/realtime/org-flow-hint.ts`): `{ orgFlow: { kind, fromAgentId,
  toAgentId } }`, or `{}` when there is no flow to report. A hint is emitted
  only when the event's actor is an agent (`payload.actorType === "agent"`):
  changes by people, routines or the system produce no hint. Recognised
  actions are `issue.created`, `issue.child_created`, `issue.updated`,
  `issue.comment_added` and the board (headless) names `board.task.assigned`,
  `board.task.created`, `board.task.completed`, `board.task.blocked`,
  `board.comment.posted`; the board details do not carry assignees, so every
  end reads the task row. Kind `out` when a task flows out of its creating — agent's context (creation flows from the requester — the creating agent, else
  the parent task's assignee — to the assignee; reassignment flows out from the
  agent who made the change to the new assignee), `back` when it flows back
  into it (the assignee is the creating agent on creation, or the assignee
  moves their own task to `in_review`, `done` or `blocked`), and `{}`
  when there is no flow to report (same agent at both ends, missing ids,
  unassigned task, agent chat). Computed only after task authorization, from
  the task row's assignee/creator/parent/conversationAgentId plus the event
  performer (actorId); the parent fallback fills only a missing requester,
  never a missing assignee; `_previous`/`changes` are read only as a change
  gate for `issue.updated`. Comments hint by commenter role: `out` from the
  requester to the assignee, `back` from the assignee to the requester, and
  nothing for a third-party commenter. Read at most two indexed lookups per
  delivery via sharedDeliveryRead; a failed lookup returns `{}` and never
  blocks or drops the event. Wired into both `activity.logged` branches of
  `server/src/realtime/live-events-ws.ts` (local_implicit and signed-in). No
  new event type, endpoint, migration or polling. Tests:
  `server/src/__tests__/org-flow-hint.test.ts`.

### Org chart flow lights (UI)
- The org chart draws the hint on its reporting lines
  (`ui/src/pages/org-chart/flow.ts`, `ui/src/pages/org-chart/FlowLayer.tsx`,
  mounted only inside the edges `<g>` of `ui/src/pages/OrgChart.tsx`, so the
  production chart is untouched): `out` is colour 1 as a solid dot, `back`
  colour 2 as a ring, travelling 1–2 s along the right-angle line (reversed
  when going up), climbing to the nearest common manager and back down for
  cross-team routes, and pulsing both cards' borders for agents in separate
  trees (no new line). A running agent tints its line up to its manager with a
  faint colour 2. Limits: at most 12 lights moving and 24 waiting (oldest
  dropped), same from/to/kind deduped within 2 s, no backlog replay, no
  animation loop while idle, everything cleared when the tab is hidden.
  Reduced motion flashes the route line colour then fades instead of
  travelling lights. Lights on filtered-out lines are dimmed; the drawing
  layer is aria-hidden and never intercepts clicks; an on-chart legend
  (`FlowLegend`) names both colours and the running tint as real text with
  the dot/ring shapes shown. Colours, sizes and durations come from the
  `--org-flow-*` motion tokens (`ui/src/motion-tokens.css`); no red error
  colour. Dev-only demo beside the `?orgTasks=demo` pattern: `?orgFlow=demo`
  scripts the sequence on the real chart and `?orgFlow=demo-reduced` forces
  the reduced-motion variant (`pickDemoHints` in flow.ts chooses the pairs
  from the live chart edges);
  `ui/storybook/stories/agents/flow-lights.stories.tsx` shows the same (both
  colours, cross-team route, separate trees, reduced motion). Tests:
  `ui/src/pages/org-chart/flow.test.ts`,
  `ui/src/pages/org-chart/FlowLayer.test.tsx`.
### Tool gateway
- Test-fixture MCP tools (`mcp-remote-fixture`, `mcp-stdio-fixture`) are hidden
  from agents unless explicitly enabled with `PAPERCLIP_ENABLE_TOOL_FIXTURES=true`
  (or `NODE_ENV=test`); production agents never see them, and a disabled fixture
  resolves like any other unknown tool (`e892a8a8f4`). Tests:
  `server/src/__tests__/tool-gateway.test.ts`.

### Claude adapter (claude_local)
- Output-idle watchdog: if the Claude CLI writes nothing to stdout/stderr for
  `outputIdleTimeoutSec` (default 900s; 0 disables) while no tool is running
  (`tool_progress` heartbeats count as output), the process is stopped with
  SIGTERM then SIGKILL after grace, and the attempt finishes as a transient,
  retryable provider stall (`claude_output_idle`, `transient_upstream`) so the
  existing transient retry lane resumes the session instead of holding the run
  slot until the wall-clock timeout. Tests:
  `packages/adapters/claude-local/src/server/execute.output-idle-watchdog.test.ts`.
- Gateway model prices: Claude Code reports a Claude list price for the
  gateway's `soatrix-*` aliases. `priceAnthropicReceipt` first calls
  `priceGatewayReceipt`, which replaces that figure with an estimate at the
  served model's market rate, in Australian dollars. Budget fields are labeled
  AUD for the same reason. When an alias moves to another model, or a rate or
  the exchange rate changes, update `gateway-pricing.ts` and LiteLLM's prices
  together. Tests:
  `server/src/services/gateway-pricing.test.ts`, and the gateway run in
  `server/src/services/run-cost-accounting.test.ts`.

### Import, export and skills
- Re-importing a company updates routines from the earlier import instead of
  duplicating them (`66eceff1e`). Tests: `company-import-routines-update.test.ts`.
- Import replaces saved managed agent instructions through the agent-file sync
  and resolves built-in skill stubs to the instance's own copy (`f31902898`).
  Tests: `company-import-replace-instructions.test.ts`, `company-portability.test.ts`.
- Stale Paperclip skill symlinks are repaired; foreign symlinks are preserved
  (`7268a39e9`, `ae3d9e5e9`, `bffeb1455`). Tests: `adapter-utils/src/server-utils.test.ts`.
- Managed AI connections keep upstream's user-only `--setting-sources` (project
  settings in the checkout must not override the managed credentials) and
  instead materialize the agent's enabled company skills into the managed
  `CLAUDE_CONFIG_DIR/skills` so they load at user scope; the prompt bundle's
  `--add-dir` alone cannot contribute skills there. Tests:
  `packages/adapters/claude-local/src/server/execute.managed-skills.test.ts`.
- The Nextcloud agent skill lives in `scripts/nextcloud/` and covers files,
  Office documents and Talk. It is a fork-only addition that no other code
  imports. Tests: `scripts/nextcloud/nextcloud.test.mjs`, run in the
  `ci / policy` job through `soatrix-nextcloud-skill.test.mjs`.

### Database
- Backups use `pg_dump` (client 18 from the PostgreSQL repository) instead of
  streaming rows through the server (`0494fb8a8`). Tests:
  `packages/db/src/backup-client-connection.test.ts`.
- Query text is written without repeated class checks (`8fd622e53`). Tests:
  `packages/db/src/fast-query-text.test.ts`.

### Workspaces and GitHub
- Managed checkouts pin the GitHub CLI default repository to `origin`
  (`remote.origin.gh-resolved=base`, as `gh repo set-default` does) and clear it
  on other remotes. Without it, `gh pr create` in a checkout with an `upstream`
  remote opened agent PRs against paperclipai/paperclip. Tests:
  `managed-repository-checkout.test.ts`.

### Images, CI and release
- Both Docker variants ship the audited `@sentry/node` optional peer; the SDK
  loads only with a backend DSN (`a81b30265`). Tests: `cloud-image-sentry.test.ts`,
  `docker-build-stamp.test.ts`, `docker-cache-export-policy.test.mjs`.
- ACPX providers stay admissible in the image (no `server/node_modules/.pnpm`)
  (`6bf52d973`). Tests: `cloud-image-sentry.test.ts`.
- Upstream-only, duplicate and paid workflows are retired to
  `.github/retired-workflows/` (`5d63fbdb3`); tests of those definitions read
  the snapshots. Matched server/runner images are qualified and published by
  `soatrix-paired-images.yml`, gated on exact-SHA qualification (`48aa7bec7`,
  `edc2993a0`, `556fc530c`). See `docs/soatrix-controlled-release.md`.
- Lockfile refresh PRs and the lockfile bot run only upstream; a fork's
  upstream merge may carry upstream's exact lockfile bytes (`41d0d770e`,
  `9da1be4b2`). Tests: `lockfile-trust.test.mjs`, `lockfile-refresh-merge.test.mjs`.
- The 125 nightly-only test suites (crash recovery, restarts, lease expiry,
  workspace recovery) run on every push to master via `soatrix-ci-cache.yml`,
  on a nightly schedule via `nightly.yml`, on every integration PR (from
  `upstream/sync-*` branches) via automatic `full-ci` labeling in
  `label-integration-prs.yml`, and before release via `release-verify.yml`
  (which already sets `PAPERCLIP_CI_FULL=1`). This ensures upstream merges
  and master pushes are validated against these suites. Tests: all suites in
  `scripts/ci/nightly-only-suites.json`.
- The `General tests` job in `.github/workflows/pr-trusted.yml` uses
  `timeout-minutes: 30`; upstream keeps 20. With 8 hosted server shards,
  shard 7/8 was cancelled at exactly 20:06 on a healthy PR run (Soatrix run
  51567865345, 2026-12-24) with no failing test while sibling shards took
  13.0-18.9 minutes, so a slow hosted runner could turn a green PR red. No
  test guards a workflow timeout value.
- `scripts/general-server-shard-durations.json` is re-measured from Soatrix
  PR runs with the upstream refresh-script methodology instead of inheriting
  upstream weights: upstream runners executed the general server lane
  roughly 1.6x faster than the fork's hosted runners, and 861 of 2486
  measured suites were missing from the inherited manifest, so the real
  partition carried 72.5 file-minutes on one shard against 45.6 on the
  lightest (measured from run 51567865345 attempt 1). An upstream merge
  regenerates this manifest from upstream runs and supersedes the fork
  refresh — on a merge conflict prefer the regenerated upstream file, then
  re-measure from a fork run per the manifest's `$comment` if the hosted
  shards skew again. Tests: `scripts/__tests__/run-vitest-stable-shard.test.mjs`
  (manifest coverage and partition invariants).

### Known divergences kept on purpose
- `headless-e2e-sdk-cli.test.ts`: the fork's split of the CLI scenario is kept;
  upstream made an equivalent split.
- `scripts/application-node-policy.mjs` omits the retired `docker.yml`,
  `docker-merge-group.yml` and `macos-runner-runtime.yml`.
- CI runs on Linux only: macOS, Windows and arm64 checks plus upstream-only
  merge-queue, benchmark, lockfile-bot and agent-image workflows are retired
  (see `.github/retired-workflows/README.md`). `runner-image.yml` builds only
  linux/amd64 on pull requests.

## Guarded test files

```text
.github/scripts/soatrix-vitest-qualification.test.mjs
.github/scripts/tests/ci-profile.test.mjs
.github/scripts/tests/ci-routing.test.mjs
.github/scripts/tests/cloud-readiness.test.mjs
.github/scripts/tests/docker-canary-promotion.test.mjs
.github/scripts/tests/docker-pid1-prewarm.test.mjs
.github/scripts/tests/lockfile-refresh-workflows.test.mjs
.github/scripts/tests/lockfile-trust.test.mjs
.github/scripts/tests/soatrix-retired-workflows.test.mjs
.github/scripts/tests/notify-pr-merge-review.test.mjs
.github/scripts/tests/post-merge-runner-routing.test.mjs
.github/scripts/tests/runner-loss-rerun.test.mjs
.github/scripts/tests/nightly-workflow.test.mjs
.github/scripts/tests/label-integration-prs.test.mjs
.github/scripts/tests/soatrix-ci-cache-full-test.test.mjs
packages/adapter-utils/src/server-utils.test.ts
packages/adapters/claude-local/src/server/execute.managed-skills.test.ts
packages/db/src/backup-client-connection.test.ts
packages/db/src/fast-query-text.test.ts
packages/paperclip-runner/runner/crates/runner-core/tests/acpx_event_projection.rs
packages/paperclip-runner/runner/crates/runner-core/tests/acpx_provider_turns.rs
packages/paperclip-runner/runner/crates/runner-core/tests/codex_provider.rs
packages/paperclip-runner/runner/crates/runner-core/tests/listener_accept.rs
packages/paperclip-runner/scripts/runner-protocol-eval-workflow-security.test.mjs
packages/paperclip-runner/src/catalog/semantic-action-catalog.test.ts
packages/paperclip-runner/src/cli/acpx-runtime-sidecar.provider-turn.test.ts
packages/paperclip-runner/src/cli/acpx-sidecar-watchdog.test.ts
packages/paperclip-runner/src/drivers/acpx/acpx-runtime-adapter.claude-provider-turn.test.ts
packages/paperclip-runner/src/drivers/acpx/claude-gateway-retry.test.ts
packages/paperclip-runner/src/drivers/acpx/claude-provider-turns.test.ts
packages/paperclip-runner/src/drivers/acpx/codex-acpx-driver.test.ts
packages/paperclip-runner/src/drivers/acpx/turn-cancellation.test.ts
packages/paperclip-runner/src/drivers/acpx/turn-stall-watchdog.test.ts
packages/paperclip-runner/src/drivers/codex/codex-app-server-driver.recovery.test.ts
packages/paperclip-runner/src/drivers/provider-failure.test.ts
packages/paperclip-runner/src/drivers/runtime-context-materializer.test.ts
packages/paperclip-runner/src/live/runnerd-codex-transport-skills-home.test.ts
packages/paperclip-runner/src/live/runnerd-codex-transport.test.ts
packages/paperclip-runner/src/native-session-runtime.test.ts
packages/paperclip-runner/src/tools/capability-semantic-tools.test.ts
scripts/__tests__/docker-cache-export-policy.test.mjs
scripts/__tests__/eval-schedule-monitor.test.mjs
scripts/__tests__/merge-queue-checks-workflow.test.mjs
scripts/__tests__/release-verify-workflow.test.mjs
scripts/__tests__/run-vitest-stable-shard.test.mjs
scripts/__tests__/storybook-deploy.test.mjs
scripts/ci/test-selection-pr-timings.test.mjs
scripts/ci/test-selection-timings.test.mjs
scripts/cloud-migrator-artifacts.test.mjs
scripts/cloud-readiness-runner-loss.test.mjs
scripts/docker-image-metadata.test.mjs
scripts/macos-runner-runtime-workflow.test.mjs
scripts/merge-group-image.test.mjs
scripts/preview-artifacts.test.mjs
scripts/release-lib.test.mjs
scripts/reuse-canary-image.test.mjs
scripts/service-onboard-smoke.test.mjs
server/src/__tests__/chat-channels/github-retry-and-recovery.integration.test.ts
server/src/__tests__/cloud-image-bundled-plugins.test.ts
server/src/__tests__/cloud-image-sentry.test.ts
server/src/__tests__/codex-local-execute.test.ts
server/src/__tests__/company-import-replace-instructions.test.ts
server/src/__tests__/company-import-routines-update.test.ts
server/src/__tests__/company-portability.test.ts
server/src/__tests__/container-init-reaping.test.ts
server/src/__tests__/disposition-repair-admission.test.ts
server/src/__tests__/docker-build-stamp.test.ts
server/src/__tests__/docker-runner-workflows.test.ts
server/src/__tests__/dot-runner.test.ts
server/src/__tests__/headless-e2e-sdk-cli.test.ts
server/src/__tests__/heartbeat-issue-liveness-escalation.test.ts
server/src/__tests__/heartbeat-retry-scheduling.test.ts
server/src/__tests__/heartbeat-stale-queue-invalidation.test.ts
server/src/__tests__/http-log-redaction.test.ts
server/src/__tests__/issue-agent-mutation-ownership-routes.test.ts
server/src/__tests__/legacy-continuation-authority.test.ts
server/src/__tests__/public-mcp.test.ts
server/src/__tests__/runner-image-workflow.test.ts
server/src/__tests__/runner-lockfile-guards.test.ts
server/src/modules/run-dispatch/adapters/postgres.test.ts
server/src/modules/run-dispatch/domain/policy.test.ts
server/src/services/chat-channels/run-origin-cross-task.test.ts
server/src/services/execution-recovery-attempt.test.ts
server/src/services/fresh-continuation-fallback.test.ts
server/src/services/native-runtime/native-provider-failure.test.ts
server/src/services/native-runtime/native-provider-limit-cooldown.integration.test.ts
server/src/services/native-runtime/native-resume-refused-continuation.integration.test.ts
server/src/services/native-runtime/native-session-executor.test.ts
server/src/services/native-runtime/paperclip-runner-tool-authority.test.ts
server/src/services/native-runtime/runner-bridge-tools.test.ts
server/src/services/native-runtime/status-arbiter.test.ts
server/src/services/public-mcp/discovery.test.ts
server/src/services/task-retry.test.ts
tests/e2e/chat-adapters-ui-providers.spec.ts
tests/runner-e2e/agent-filesystem-sandbox.test.ts
tests/runner-e2e/chat-catalog-testops-streaming.test.mjs
tests/runner-e2e/chat-completion-testops-contract.test.mjs
tests/runner-e2e/codex-ci-sandbox.test.ts
tests/runner-e2e/daytona-image.test.ts
tests/runner-e2e/legacy-claude-cli.test.ts
tests/runner-e2e/manual-private-workflow.test.ts
tests/runner-e2e/paid-runner-routing.test.mjs
tests/runner-e2e/private-trust-workflow-security.test.ts
tests/runner-e2e/product-regression-testops.test.mjs
tests/runner-e2e/reliability-testops.test.mjs
tests/runner-e2e/workflow-image-only.test.ts
tests/runner-e2e/workflow-security.test.ts
tests/runner-e2e/workflow-target.test.ts
server/src/services/gateway-pricing.test.ts
scripts/nextcloud/nextcloud.test.mjs
ui/src/pages/org-chart/FlowLayer.test.tsx
ui/src/pages/org-chart/flow.test.ts
```

## Guarded fork tests

Each line is `path :: test name` for a test that the fork added.

```text
server/src/services/run-cost-accounting.test.ts :: charges a gateway run at the served models' market rates instead of Claude Code's price
.github/scripts/tests/soatrix-retired-workflows.test.mjs :: no retired workflow is active again
.github/scripts/tests/soatrix-retired-workflows.test.mjs :: active workflows run only on Linux x64 in this fork
.github/scripts/soatrix-vitest-qualification.test.mjs :: requires each named suite, with passing tests
.github/scripts/soatrix-vitest-qualification.test.mjs :: checks filtered tests without treating intentional exclusions as failures
.github/scripts/tests/lockfile-trust.test.mjs :: pr command admits the exact lock content of a merged upstream commit
.github/scripts/tests/lockfile-trust.test.mjs :: pr command blocks ${name}
packages/adapter-utils/src/server-utils.test.ts :: creates a symlink when the target does not exist
packages/adapter-utils/src/server-utils.test.ts :: skips a symlink that already points to the current source
packages/adapter-utils/src/server-utils.test.ts :: repoints a stale symlink to the same skill in another existing Paperclip checkout
packages/adapter-utils/src/server-utils.test.ts :: preserves an existing custom skill even when its name and skills directory match
packages/adapter-utils/src/server-utils.test.ts :: preserves a live link to a different skill in a Paperclip checkout
packages/adapter-utils/src/server-utils.test.ts :: repairs a dangling symlink
packages/adapter-utils/src/server-utils.test.ts :: skips a non-symlink target without clobbering it
packages/adapters/claude-local/src/server/execute.managed-skills.test.ts :: materializes enabled company skills into the managed config dir for user-scope loading
packages/adapters/claude-local/src/server/execute.managed-skills.test.ts :: does not mount config-dir skills for non-managed runs
packages/db/src/backup-client-connection.test.ts :: moves the decoded password from the arguments to the environment
packages/db/src/backup-client-connection.test.ts :: leaves a connection without a password unchanged
packages/db/src/fast-query-text.test.ts :: writes ${name} exactly as Drizzle does
packages/db/src/fast-query-text.test.ts :: keeps parameter types
packages/paperclip-runner/runner/crates/runner-core/tests/acpx_event_projection.rs :: local_acpx_stream_failure_preserves_unknown_provider_terminal_provenance
packages/paperclip-runner/src/cli/acpx-runtime-sidecar.provider-turn.test.ts :: holds a silent provider-started Claude turn until the host retires
packages/paperclip-runner/src/cli/acpx-sidecar-watchdog.test.ts :: native sidecar retains unsettled turn until owned cleanup (%s)
packages/paperclip-runner/src/drivers/acpx/acpx-runtime-adapter.claude-provider-turn.test.ts :: isolates gateway faults from auxiliary Claude requests
packages/paperclip-runner/src/drivers/acpx/claude-gateway-retry.test.ts :: preserves the lower custom gateway retry ceiling %s
packages/paperclip-runner/src/drivers/acpx/claude-gateway-retry.test.ts :: does not inherit an ambient cap or leak the explicit cap to unrelated provider launches
packages/paperclip-runner/src/drivers/acpx/claude-provider-turns.test.ts :: keeps background state unknown after a failed foreground prompt with %i tracked live shells
packages/paperclip-runner/src/drivers/acpx/codex-acpx-driver.test.ts :: fails a stalled provider turn only after its cancellation settles
packages/paperclip-runner/src/drivers/acpx/codex-acpx-driver.test.ts :: keeps the checkpoint when a stalled provider's termination cannot be proven
packages/paperclip-runner/src/drivers/acpx/codex-acpx-driver.test.ts :: defers the stall watchdog while a runtime input is pending
packages/paperclip-runner/src/drivers/acpx/codex-acpx-driver.test.ts :: treats steady provider streaming as activity rather than a stall
packages/paperclip-runner/src/drivers/acpx/turn-cancellation.test.ts :: coalesces concurrent and repeated Stop requests into one owned cancellation and retirement
packages/paperclip-runner/src/drivers/acpx/turn-stall-watchdog.test.ts :: does not convert out-of-range configured timeouts to a 1 ms timer
packages/paperclip-runner/src/drivers/acpx/turn-stall-watchdog.test.ts :: defers the start and stream clocks while blocked and re-arms on activity
packages/paperclip-runner/src/drivers/acpx/turn-stall-watchdog.test.ts :: does not re-arm after disposal or a late prompt acknowledgement
packages/paperclip-runner/src/drivers/acpx/turn-stall-watchdog.test.ts :: preserves the start deadline and sticky failure after late activity
packages/paperclip-runner/src/drivers/acpx/turn-stall-watchdog.test.ts :: rejects all outstanding waits with one stream stall and observes late provider rejection
packages/paperclip-runner/src/drivers/acpx/turn-stall-watchdog.test.ts :: arms exactly one stream deadline for the first provider event
packages/paperclip-runner/src/drivers/acpx/turn-stall-watchdog.test.ts :: preserves a transport failure before the stall deadline without synthesizing a stall
packages/paperclip-runner/src/drivers/acpx/turn-stall-watchdog.test.ts :: preserves an outstanding provider receipt after watchdog disposal
packages/paperclip-runner/src/drivers/provider-failure.test.ts :: retains the pinned adapter's rate-limited recovery action even with opaque provider wording
packages/paperclip-runner/src/drivers/provider-failure.test.ts :: reads the HTTP status in a typed terminal title instead of losing it behind generic ACPX prose
packages/paperclip-runner/src/drivers/provider-failure.test.ts :: does not upgrade retry warnings or override explicit quota evidence
packages/paperclip-runner/src/live/runnerd-codex-transport-skills-home.test.ts :: replaces a prior run's skills snapshot when a fresh Codex launch reuses the session state directory
packages/paperclip-runner/src/live/runnerd-codex-transport.test.ts :: reports a provider failure's closed classification while keeping its explanation private
packages/paperclip-runner/src/tools/capability-semantic-tools.test.ts :: creates a document when the caller omits baseRevisionId instead of sending null
server/src/__tests__/cloud-image-sentry.test.ts :: installs the audited SDK in a shared stage before production
server/src/__tests__/cloud-image-sentry.test.ts :: keeps the isolated store out of server/node_modules/.pnpm so ACPX providers stay admissible
server/src/__tests__/cloud-image-sentry.test.ts :: copies the isolated SDK into production and its verify stage after the app files, and lets cloud inherit it
server/src/__tests__/cloud-image-sentry.test.ts :: checks installed version and both runtime resolution modes as an unprivileged user
server/src/__tests__/codex-local-execute.test.ts :: omits providerFailure retryAt when codex reports no reset so quota hold routes to billing review
server/src/__tests__/company-import-replace-instructions.test.ts :: replaces an existing agent's instruction files on a replace import
server/src/__tests__/company-import-replace-instructions.test.ts :: resolves exported built-in skill stubs to the instance's own copy
server/src/__tests__/company-import-routines-update.test.ts :: updates the routine an earlier import created instead of adding a duplicate
server/src/__tests__/company-import-routines-update.test.ts :: adopts a routine created by an import from before routines carried an origin
server/src/__tests__/company-import-routines-update.test.ts :: leaves the existing routine alone with the skip strategy
server/src/__tests__/company-import-routines-update.test.ts :: creates a new routine when the only match is archived
server/src/__tests__/disposition-repair-admission.test.ts :: reuses an unspent cancelled repair across rejected %s checks and later admission
server/src/__tests__/disposition-repair-admission.test.ts :: does not let a stale rejected check cancel a reopened repair that was admitted
server/src/__tests__/headless-e2e-sdk-cli.test.ts :: drives pc CLI identity, passive posts, channels, labels and schemas
server/src/__tests__/headless-e2e-sdk-cli.test.ts :: drives pc CLI task listing, approval and tasks run lease wrapper end-to-end
server/src/__tests__/headless-e2e-sdk-cli.test.ts :: drives pc CLI scheduling, live wait and registered agent identity
server/src/__tests__/heartbeat-retry-scheduling.test.ts :: coalesces a duplicate max-turn continuation scheduled after the first successor took the issue lock
server/src/__tests__/heartbeat-retry-scheduling.test.ts :: still rejects a max-turn continuation when the issue lock moved to an unrelated run
server/src/__tests__/heartbeat-retry-scheduling.test.ts :: rejects a duplicate max-turn continuation after the issue execution lock is force-released, leaving the live sibling untouched
server/src/__tests__/heartbeat-retry-scheduling.test.ts :: rejects a duplicate max-turn continuation when the lock moved to an unrelated run while the live sibling remains
server/src/__tests__/heartbeat-retry-scheduling.test.ts :: rejects a non-continuation retry whose lock moved to an unrelated run even when a stale sibling exists
server/src/__tests__/heartbeat-stale-queue-invalidation.test.ts :: preserves a still-current system notification
server/src/__tests__/heartbeat-stale-queue-invalidation.test.ts :: preserves an undelivered person's comment carried on a stale notification
server/src/__tests__/http-log-redaction.test.ts :: does not attribute an anonymous 403 to request-supplied agent identity
server/src/__tests__/issue-agent-mutation-ownership-routes.test.ts :: tells the owning agent to set the task state instead of resolving its own repair
server/src/__tests__/legacy-continuation-authority.test.ts :: reuses one rejected repair action for an unchanged fingerprint across sweeps
server/src/__tests__/public-mcp.test.ts :: does not grant ongoing personal access for scope %s
server/src/__tests__/public-mcp.test.ts :: allows explicit ongoing personal consent for a refresh-capable client that omitted offline_access
server/src/__tests__/public-mcp.test.ts :: rejects ongoing personal consent for a client without refresh support
server/src/__tests__/public-mcp.test.ts :: renews explicitly consented personal access after expiry without expanding authority
server/src/__tests__/public-mcp.test.ts :: rotates with reordered scope tokens while rejecting changes to the consented set
server/src/__tests__/runner-image-workflow.test.ts :: does not schedule or automatically publish Runner images on Soatrix master
server/src/services/chat-channels/run-origin-cross-task.test.ts :: withholds chat tools from a same-task continuation whose ancestor carries a comment of another task
server/src/services/chat-channels/run-origin-cross-task.test.ts :: withholds chat tools from a same-task continuation whose ancestor links to another task's chat
server/src/services/execution-recovery-attempt.test.ts :: recovers a spent allowance from the original retry row, even with an older ledger
server/src/services/execution-recovery-attempt.test.ts :: does not lower an already recorded count
server/src/services/fresh-continuation-fallback.test.ts :: bounds repeated uncertain provider continuations across runs (saved progress: %s)
server/src/services/native-runtime/native-provider-failure.test.ts :: does not infer an unobserved Codex capacity refusal from transport loss
server/src/services/native-runtime/native-provider-limit-cooldown.integration.test.ts :: keeps a settled gateway 429 recoverable when the reset offset is %s ms
server/src/services/native-runtime/native-provider-limit-cooldown.integration.test.ts :: keeps an elapsed quota reset out of automatic recovery, but retains a short startup 429
server/src/services/native-runtime/native-resume-refused-continuation.integration.test.ts :: does not reopen the spent fresh-session allowance after a workspace wait (%s)
server/src/services/native-runtime/native-session-executor.test.ts :: waits for an in-flight reassignment Stop to save its acknowledgement before judging the failed turn it caused
server/src/services/native-runtime/native-session-executor.test.ts :: ends a run at once when the provider installation fails admission, without same-run retries
server/src/services/native-runtime/runner-bridge-tools.test.ts :: lets write_task_document create a document when the caller omits baseRevisionId
server/src/services/native-runtime/status-arbiter.test.ts :: respects Stop, newer ownership and workspace failure over an uncertain provider terminal
server/src/services/native-runtime/status-arbiter.test.ts :: preserves the existing automatic retry when there is no Stop
server/src/services/native-runtime/status-arbiter.test.ts :: does not discard completed work or skip workspace repair when Stop was recorded
server/src/__tests__/tool-gateway.test.ts :: hides fixture tools from agents unless explicitly enabled
server/src/__tests__/managed-repository-checkout.test.ts :: pins the GitHub CLI default repository to origin so pull requests never target a fork's parent
server/src/__tests__/managed-repository-checkout.test.ts :: leaves the GitHub CLI default alone for a checkout that is not on GitHub
server/src/__tests__/recovery-stale-issue-lock-sweep.test.ts :: keeps a legacy run with a remote child process_detached when its controller is gone
server/src/modules/run-dispatch/domain/policy.test.ts :: does not cancel a parked continuation once the policy bounced the work back to the executor
server/src/__tests__/agent-comment-interrupt-routes.test.ts :: stops the run and continues with the comment (earlier queued messages=%s)
server/src/__tests__/agent-comment-interrupt-routes.test.ts :: refuses a second agent interrupt during the cooldown without posting, then allows it
ui/src/components/task-chat/TaskChatComposer.lazy.test.tsx :: keeps the focused textarea and its keystrokes until the mounted editor is ready
ui/src/pages/org-chart/flow.test.ts :: FlowManager route computation
ui/src/pages/org-chart/FlowLayer.test.tsx :: renders a ring for a back hint and pulses separate trees without a line
```

### Integration checks for PR 147

Keep the lazy editor handoff and composition guard alongside upstream paste-link handling. Run the LazyMarkdownEditor and InlineEditor suites. The git low-speed test follows the three retired workflow paths without enabling them. Run active-recovery-readiness-batch against indexed context and bound issue lookups.

### NVIDIA NIM configuration check

Before updating a LiteLLM model list and after rotating its shared credential,
run `node scripts/check-litellm-credentials.mjs 'Nvidia NIM API Key' < models.json`
in the protected configuration environment. Use the exact reusable credential
name and an authoritative JSON object with a model_list array. Scope that
inventory to deployments intended to use one shared NVIDIA credential.
Avoid masked API responses or exports that insert placeholder fields.
Never upload the input to CI or commit it.

Exit 1 identifies zero-based deployment indices. Verify the shared credential
in LiteLLM, set litellm_params.litellm_credential_name on each affected
deployment and remove its inline api_key field in the source of truth.
Repeat until exit 0. Exit 2 means the check could not run. Require success
before applying the change, then probe each affected alias separately.
This offline check cannot validate provider availability or edit database
deployments. Run `node --test scripts/check-litellm-credentials.test.mjs`
for regression coverage.

This merge integrates upstream through `db8064591` (175 commits from `3cc5d7214c7`, a real merge; branch `upstream/sync-20270101`). Upstream's `0605_bouncy_spiral` to `0608_fantastic_darkhawk` collide with fork numbers and are renumbered to fork `0609`-`0612` (`.sql` files, `meta/` snapshots patched with the fork's soft-delete columns, and `_journal.json` entries); `0612_fantastic_darkhawk.sql` (`CREATE INDEX CONCURRENTLY`) joins `MIGRATIONS_WITH_TOP_LEVEL_STATEMENTS`. `pnpm-lock.yaml`, `patches/` and `tests/runner-e2e/report-lock.json` are upstream's exact bytes. Fork behavior is kept where it diverges: chat task updates post notices and never start a turn (a completion turn that ends without a reply always falls back to a notice, also for upstream's non-retryable failure codes), `comment_on_task` keeps `interrupt`, and `write_task_document` keeps an optional `baseRevisionId`. The capability catalog, contracts and manifest are regenerated.

