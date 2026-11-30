# Soatrix reliability integration checkpoint

Status: **development only; no validated release or deployment authorization**.

Upstream base: `bc98abda0c936a55c7cc6105f8262c160e9a376e`. Keep `master` upstream-aligned. All changes are on `soatrix/develop`.

## Integrated candidate changes

| Upstream reference | Commit | Scope |
|---|---|---|
| #22171 | b9750ca4da2c | Prevent dependency backstop wakes for active Board escalation; cover active, escalated, resolved and repeated sweeps. |
| #18900 | 4c1b816a3b4e | Reuse rejected repair action; fence stale cancellation; retain creation timestamp. |
| #19858 | 13b0f0f89620 | Coalesce equivalent retry successors. |
| #21742 | cb78262b6eea | Agent repair instruction; retain authorization. |
| #21292 | 738ede15cb65 | Withhold foreign inherited chat authority. |
| #18191 | 49859ee53f57 | Advertise offline_access in personal discovery and 401; explicit scope/consent unchanged. |
| #21382 | 6b7d43e8cd05 | Preserve acknowledged stop despite provider failure. |
| #15889 | e3c53e073308 | Original narrow containment: exact missing-active-turn refusal is held for effect reconciliation, not replayed or replaced. Not a complete automatic recovery fix. |

Each change retains upstream history; no migrations added. Test modifications are part of their respective commits. Upstream references denote sources of adapted patches, not proof that upstream has merged them.

## Validation

Fork-specific workflow runs targeted server tests with disposable PostgreSQL 18 plus native executor/runner tests. Initial run 46406426661 passed its server and cancellation steps and failed runner reconciliation. Later commits added structured missing-turn classification (8d3db8bd), compiled runner fixtures and corrected SHA formatting (76ff631d), adapted #17516 for local Codex shutdown (b481a26e), improved document conflict feedback (9179b57f), and required executed database suites (1e10f1ff). Do not use production credentials or provider inference. Do not publish a validated release or promote stable while P0 recovery remains unproven.

### Completed CI evidence and new watchdog candidate

Run [46411530966](https://github.com/Soatrix/paperclip/actions/runs/46411530966) succeeded on 1a74fc22: 687/687 server tests, 13 targeted cancellation tests (1,559 filtered), 384/384 TypeScript reconciliation tests, 131 Rust Codex tests passed (2 ignored), 7/7 ACPX warm attachment tests; Rust build and TypeScript typecheck passed. This evidence applies to that revision, not later commits.

Commit db3615eef947 adds a TypeScript ACPX stall watchdog with separate start/stream bounds and cancellation gating. It does not establish equivalent coverage in the Rust ACPX sidecar path. The follow-up CI change explicitly runs the four watchdog tests and fails if any named test does not execute successfully, adds cancellation and shutdown tests, and runs Rust ACPX provider-turn tests. Results are pending on the follow-up revision.

### Concurrent Stop regression candidate

Added a synthetic cancellation regression for concurrent, repeated and late Stop requests: one provider cancellation, one owned runtime retirement, first reason retained, and no terminal before cleanup settles. Execution is pending CI; this does not prove server/controller or restart-level exact-once behavior.

### Native sidecar stall candidate

Extracted the common inactivity clock, bounded timer values to Node's supported range, and removed the per-event accumulation of reactions on a never-settled watchdog promise. The native sidecar's controller-started turn pump now defers during pending inputs/tools, output backpressure and shutdown, requests managed cancellation on expiry, drains the original provider result after proven settlement, and retains the active binding if cleanup fails. Synthetic sidecar process tests cover proven and unproven cancellation; shared clock tests cover deferral and late acknowledgements. All new tests are pending CI. Provider-started Claude cycles, Rust controller start-request bounds, and full restart/receipt integration remain separate qualification work.

## Remaining work

- #17516: examine stop receipt retention in Rust Codex provider, and analogous ACPX sidecar/runner path; need synthetic interrupted-turn test and reliable ownership/terminal receipts. The containment patch above is deliberately conservative.
- #18946: review the integrated TS watchdog for cancellation/receipt and backpressure behavior. Validate the new controller-started sidecar watchdog, then address provider-started Claude cycles and Rust controller request/ownership bounds; the TS driver alone does not cover all native execution.
- Confirm real error propagation, saved-work recovery and exact-once semantics through server/runner integration.
- Verify retry limits and ownership under concurrent scheduler activity; verify remaining 403 responses from specific redacted endpoints.
- OAuth: metadata corrected, but client must request/consent to offline_access. Never silently grant it. Verify client behavior end-to-end.
- Test FCC/limiter interactions using mocks and validate PostgreSQL schema upgrades and restore.
- Build server and runner from the same source using Dockerfile targets `runner-artifacts` and `production`. Verify artifact identity; use immutable digests. Publishing and stable promotion must be gated on actual evidence. No production deployment.

A local isolated Rust regression on 1e10f1ff reproduced a false reconciliation blocker when the provider delivered its matching turn/started notification after the stop fence. The follow-up compares that notification with the durable stop target. The same test passed after the change (one executed, 132 filtered). ACPX warm attachment passed 7/7 on the parent. Qualification is pending.

Next action: review actual latest HEAD and CI for the added watchdog and ACPX turn suites. Verify the native sidecar watchdog candidate and implement coverage for provider-started cycles and Rust restart/receipt handling; verify test counts and skips. Keep the existing stop fence for unknown, missing, or conflicting identities. Advance the remaining objectives above and verify disposable PostgreSQL restore and paired image digests before RC publication. No private operational information belongs in this public repo.

Acceptance-bound watchdog regression: checks the wider start deadline and sticky failure after late activity. Pending CI validation.

Stream-stall fan-out regression: concurrent waits must receive the same failure; late provider rejection must not replace it. Synthetic test pending CI. Next: native provider-started cycle and restart receipt coverage.

Native sidecar ownership regression: a mismatched controller cancellation during stalled cleanup must be denied without releasing the active-turn fence or emitting a terminal. Covers settled and unproven cleanup modes; pending CI. Next: provider-started cycles and restart receipts.

CI evidence guard: require all four ACPX cancellation/sidecar/watchdog suites to execute at least one test with no incomplete assertions; record per-suite counts in the job summary. Pending CI validation. Next: inspect completed counts and continue native restart/receipt work.

Native terminal regression: after proven stalled-turn cancellation emits its terminal, a late duplicate Stop must be rejected and must not emit a second terminal. Pending CI; next verify native restart/receipt persistence.

ACPX watchdog: first stream event now transitions directly to the stream deadline without allocating and immediately clearing a redundant timer. Focused fake-timer regression added; pending CI. Next: native restart/receipt persistence and completed CI evidence.

Transport classification regression: a provider disconnect before the stream deadline must retain its original error rather than become a stall; disposal must remove the timer. Pending CI. Next: native restart/receipt persistence and completed CI evidence.

Receipt regression: disposing the inactivity watchdog must not discard an already outstanding provider terminal/usage result. Synthetic unit coverage pending CI; native restart/persistence remains unqualified.

Native Rust CI evidence: run Codex provider, ACPX warm attachment, and provider-turn integration suites individually; require nonzero passing counts and zero failed, ignored, measured, or filtered tests, recording exact counts. Pending CI. Next: inspect completed evidence and address native restart/receipt gaps.

P0 native Rust regression: after interrupted-turn restart, a stale Stop for the predecessor must not affect the successor PID or active identity; the successor must remain independently interruptible and produce its own terminal. Pending CI (Cargo unavailable locally). Next: validate counts and restart receipt persistence.

P0 test repair: consume and verify the successor's queued synthetic activity before asserting its interruption terminal; otherwise the regression mistakes item.delta for the terminal. Pending Cargo/CI validation. Next: native restart receipt persistence and completed CI counts.

P0 native Rust terminal boundary: reject duplicate successor Stop after its terminal without changing process identity or restoring active-turn ownership. Pending Cargo/CI validation. Next: durable restart receipt persistence and completed suite counts.

P0 native Rust overlap regression: an active restarted successor rejects a third turn without changing PID or ownership, and remains independently interruptible. Pending Cargo/CI validation. Next: durable restart receipt persistence and completed branch CI evidence.

P0 native restart regression: verify predecessor terminal identity and cleared ownership before successor restart. Pending CI; next durable restart receipts.

CI run 46517564338 at 9590b388 executed 687 server tests, 384 runner reconciliation tests and 24 ACPX tests without skips in those suites. The selected cancellation and watchdog checks passed 13 and 4 respectively. Codex passed 131 in its parent and both named isolated helpers in subprocesses. A summary parser rejected the three legitimate receipts before the ACPX Rust suites could run. The CI repair verifies the final parent receipt, both exact child passes and their successful summaries, and rejects every other skip. Next: verify all three Rust suites in the first completed run containing this repair, then address remaining native restart/receipt and paired build qualification.
