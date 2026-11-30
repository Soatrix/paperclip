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

## Remaining work

- #17516: examine stop receipt retention in Rust Codex provider, and analogous ACPX sidecar/runner path; need synthetic interrupted-turn test and reliable ownership/terminal receipts. The containment patch above is deliberately conservative.
- #18946: watchdog proposal can publish failed terminal before cancellation settles; evaluate queue-vs-stall evidence and prove bounded safe cleanup on the actual ACPX runtime. Do not assume this TS driver covers all native execution.
- Confirm real error propagation, saved-work recovery and exact-once semantics through server/runner integration.
- Verify retry limits and ownership under concurrent scheduler activity; verify remaining 403 responses from specific redacted endpoints.
- OAuth: metadata corrected, but client must request/consent to offline_access. Never silently grant it. Verify client behavior end-to-end.
- Test FCC/limiter interactions using mocks and validate PostgreSQL schema upgrades and restore.
- Build server and runner from the same source using Dockerfile targets `runner-artifacts` and `production`. Verify artifact identity; use immutable digests. Publishing and stable promotion must be gated on actual evidence. No production deployment.

A local isolated Rust regression on 1e10f1ff reproduced a false reconciliation blocker when the provider delivered its matching turn/started notification after the stop fence. The follow-up compares that notification with the durable stop target. The same test passed after the change (one executed, 132 filtered). ACPX warm attachment passed 7/7 on the parent. Qualification is pending.

Next action: inspect run 46410332814 (parent) and current HEAD CI. Run the complete Codex/ACPX regressions; verify server test counts and skips. Keep the existing stop fence for unknown, missing, or conflicting identities. Advance the remaining objectives above and verify disposable PostgreSQL restore and paired image digests before RC publication. No private operational information belongs in this public repo.
