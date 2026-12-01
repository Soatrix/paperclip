# Soatrix reliability checkpoint

Development integration is on `soatrix/develop`. Upstream base `bc98abda0c936a55c7cc6105f8262c160e9a376e`. Release qualification remains open.

| Reference | Integration | Scope |
|---|---|---|
| #22171 | b9750ca | Respect active Board escalation |
| #18900 | 4c1b816 | Reuse repair actions and fence stale cancellation |
| #19858 | 13b0f0f | Coalesce retry successors |
| #21742 | cb78262 | Correct disposition repair instructions |
| #21292 | 738ede1 | Withhold inherited cross-task chat authority |
| #18191 | 49859ee | Advertise offline access in discovery and challenge, subject to explicit scope and consent |
| #21382 | 6b7d43e | Preserve acknowledged human stop |
| #15889, original containment | e3c53e0, 8d3db8bd | Structured missing-turn classification. Hold ambiguous provider outcomes for reconciliation |
| #17516 adaptation and correction | b481a26e, 1a74fc22 | Retain Codex stop and accounting receipts behind a durable fence. Accept a delayed start only for the bound turn |
| Documents | 9179b57f | Explain null create precondition on revision conflicts |
| #18946 adaptation | db3615ee and subsequent sidecar changes | Distinct start/stream deadlines, cancellation settlement, queue and backpressure handling. Provider-started Claude cleanup fence and regression in 802d8ccc |
| CI | fbe1012c, 8935042d, 1edd5663 | Verify isolated Rust subprocess receipts, qualify PostgreSQL 18 restore, build paired linux/amd64 images with the same runner target and test authenticated boot and shutdown |

### Evidence

- [Run 46411530966](https://github.com/Soatrix/paperclip/actions/runs/46411530966) on 1a74fc22 passed 687 server, 13 selected cancellation, 384 reconciliation, 131 parent Rust Codex and 7 ACPX warm attachment tests.
- [Run 46517564338](https://github.com/Soatrix/paperclip/actions/runs/46517564338) on 9590b388 passed 687/687 server, 384/384 runner reconciliation, 24/24 ACPX, 13 selected cancellation and 4 selected watchdog tests. The filters excluded 1,559 and 119 respectively. Codex ran 131 parent tests and both named isolated helpers. The old summary parser rejected the three receipts before running the remaining ACPX suites. fbe1012c checks the nested executions explicitly.
- [PostgreSQL 18 qualification](https://github.com/Soatrix/paperclip/actions/runs/46520256540) on 8935042d passed 12/12 tests across two suites using PostgreSQL 18.7 clients and disposable source/restore databases. The GitHub comparison from the deployed code at 429a004d through 8935042d showed zero migration changes.
- [Paired image build](https://github.com/Soatrix/paperclip/actions/runs/46520561427) exercises both Docker targets on 1edd5663. That rehearsal predates the provider-started cleanup fence. Check actual results before using it as evidence.

- [Run 46521211922](https://github.com/Soatrix/paperclip/actions/runs/46521211922) on daf08142 passed all qualification steps: 687 server, 13 selected cancellation (1,559 excluded), 384 reconciliation, 4 selected watchdog (119 excluded), 39 ACPX cancellation/sidecar, 131 parent Rust Codex plus both separately executed subprocess helpers, 7 ACPX warm attachment, and 31 ACPX Rust tests.
- [Paired image run 46520561427](https://github.com/Soatrix/paperclip/actions/runs/46520561427) failed the existing runner identity guard: the checkout digest (98088d4f…) differed from the Docker context digest (ef01acae…). The workflow now exports the canonical identity from the Dockerfile's runner-artifacts-identity target before baking the paired images. The guard remains enforced; image and smoke qualification are still pending.

- Personal MCP HTTP renewal regression: added coverage of omitted and explicit read-only scopes, consent metadata, no durable refresh token without offline access, expired access-token 401, replica renewal, wrong-client and scope-escalation rejection, same-grant/company authority, and revocation. Existing discovery and refresh replay behavior unchanged. [Run 46526436769](https://github.com/Soatrix/paperclip/actions/runs/46526436769) on 91a4cb0a passed all 86 public MCP tests and 690 server tests, plus 13 selected cancellation, 384 reconciliation, 4 selected watchdog, 39 ACPX, 131 Rust Codex parent and two isolated helpers, 7 ACPX warm and 31 ACPX Rust tests. [Backup run 46526436498](https://github.com/Soatrix/paperclip/actions/runs/46526436498) passed all 12. Real ChatGPT renewal still needs controlled live validation.

- [Paired image run 46525889678](https://github.com/Soatrix/paperclip/actions/runs/46525889678) passed on 5865687b, including identity guard, matching provider pack, authenticated PostgreSQL 18 startup and graceful shutdown. The qualification workflow now gates on successful exact-SHA integration and backup push runs and publishes only the smoke-tested local pair under unique commit-specific RC tags with a registry-verified digest receipt. It is restricted to the explicit image-qualification branch; no stable promotion. Publication itself remains unverified.

- Extended the mandatory release regression with managed warm checkpoint ownership (including coordinator detachment and renewal loss), real database document revision and cross-company authorization, deliverable integrity, provider retry metadata, local mocked Claude background turns, durable dispatch journaling and real runnerd restart while waiting. Every newly required file must execute with zero skipped tests on Linux. This is added qualification coverage, not a new runtime fix; results pending.

- Added a second real ACPX Claude loopback provider scenario returning HTTP 429 with `Retry-After` before the initial stream, then accepting the retry. It requires exactly two initial attempts, a successful background cycle, terminal usage, and exactly-once tool admission. This uses no FCC/NIM credentials and awaits CI; sustained throttling and mid-stream disconnects are not yet qualified by this test.

- Fixed an operator-Stop/failed-provider-terminal race: native arbitration preserves task status and releases only the source checkout instead of scheduling recovery or creating a provider blocker; finalization rechecks the stop marker under the run row lock before materializing the decision and the capacity retry lane independently refuses stopped sources. Added focused arbitration regressions for generic, capacity, exhausted, review and model rejection paths and made the arbiter/provider failure suites mandatory. CI pending; no physical ownership fence is relaxed.

- Upstream merge PR #1 at d4c54785 integrated 28 commits through fb663253, retaining Soatrix history. No migration files changed. Upstream adds a single fresh-session continuation after explicitly refused resume (account binding mismatch or unavailable saved session). Fixed its retry-budget reset across intervening workspace/connection waits, runner updates, restarts and ordinary failures by persisting the independent counter in the existing server-owned retry ledger. No schema changes. Added seven focused accounting cases and two database-backed refusal cases, and required both suites in CI. Exact merged and follow-up revision qualification remains pending.

- Fixed stale provider-limit attribution in the live native executor: removed the sticky run-wide flag and use the same latest committed, run/session/runner-bound lifecycle receipt as restart recovery. A historical 429 followed by a new turn or unrelated failure can no longer mask the real interruption; event replay conflict retains precedence. Added seven database-backed lifecycle regressions (including genuine later limit and invalid receipt digest checks) to mandatory qualification. No new migration or live provider call. Exact-SHA CI still pending; actual sustained FCC throttling and stream-disconnect qualification remain open.

- Contained ACPX sidecar stream/result rejection: revoke pending callback admission, require owned host retirement before clearing the turn, retain the turn and initiate shutdown on unproven cleanup. Local failure explicitly carries unknown provider terminal provenance through Rust projection; Rust suppresses goal probing and warm reuse on that outcome, and server refuses provider-specific recovery authority for unobserved terminals. Added real-sidecar delayed retirement test, Rust projection regression and four server classification cases; require projection suite in CI. This is containment, not proof that arbitrary external operations can be replayed safely. Actual FCC interrupted-stream and sustained-throttling qualification still pending.


- Reconciled `fix/soatrix-refresh-scope-order`: retained the OAuth same-consented-scope-set refresh correction and regression (including malformed scope separators), plus the isolated EasyPanel/Swarm restore and rollback runbook. Kept the newer paired-image workflow intact: Docker-context identity, exact successful job/step checks, unique tags and registry digest receipt. Keep `soatrix/image-qualification` as the explicit publication trigger until replaced by an equally strict validated path. Exact integration SHA regression and live ChatGPT renewal remain pending.


- Hardened qualification evidence: the primary server suite gate previously accepted any returned suite list, including omitted files; cancellation and reconciliation relied on aggregate exit status. Require every named suite exactly once, all unfiltered assertions passed, and at least the 13 previously verified Stop cases matched and passed with only explicit filter exclusions. Added standalone report-validator tests. This is a release-evidence fix, not a runtime behavior change; full exact-SHA CI remains pending.


- Fixed elapsed gateway 429 reset handling: a provider Retry-After deadline that passes before durable settlement previously discarded the task recovery plan. Both task recovery and agent cooldown now use the same 60-second backoff for already-elapsed rate-limit advice; future advice and the existing unknown-reset default remain unchanged. Quota/billing rules, proven-terminal requirement, existing automatic retry cap and normal Retry admission remain intact. Six standalone deadline cases passed; four added PostgreSQL regression cases (including unknown terminal and startup boundaries) await exact-SHA CI. Sustained real ACP Claude throttling and mid-stream disconnect qualification remain open.


- Extended the mandatory real Claude ACP loopback suite to four gateway scenarios: normal, one transient 429, sustained 429 (including non-stream fallback), and a truncated SSE response after one completed local MCP tool. New cases require bounded request counts, no false completion, typed rate-limit classification for sustained throttling, exactly one admitted tool before stream loss, and rejection of a late replay. Failure simulations use disposable loopback HTTP only. These are qualification regressions; the real pinned Claude harness has not yet executed them in CI, so neither scenario is claimed fixed or qualified. The existing server retry cap and uncertain-terminal ownership fences remain unchanged.


- CI execution restored through the GitHub contents commit at ae7f3ed2. Exact checkout identity and report-validator steps passed in run 46556770362; both reliability and backup workflows were still in progress when this stage began. Added authenticated-agent HTTP 403 correlation to the HTTP completion logger: server response origin, company/agent/run identity from the authenticated actor, static route template (or sensitive route family), and closed denial codes/reasons where available. Direct responses receive correlation without guessing a reason; arbitrary prose, request payload and user-supplied identity are excluded from the new diagnostic. Four focused HTTP logging cases are mandatory in the server suite. No authorization rule changed. Historical Supervisor denial route/body still unavailable; this is diagnostic preparation, not a claim to have repaired that historical failure. Exact candidate CI remains required.

### Next execution

1. Read the latest branch HEAD, new commits and completed job logs. Check the new provider-started Claude tests cover delayed close, silence, retained ownership and terminal ordering. Verify all three Rust suites and actual executed counts.
2. After closing critical evidence gaps and verifying exact-SHA integration and backup runs, fast-forward `soatrix/image-qualification` to the selected integration SHA without force. Inspect the paired build, smoke and GHCR publication receipts. Do not treat one partially published image as a release pair.
3. Close remaining evidence gaps for durable ACPX restart receipts, cross-controller ownership and retry budgets, FCC mock throttling/disconnects and task deliverables. Diagnose historical 403s only with scoped evidence. Confirm explicit OAuth refresh against a synthetic client. Real ChatGPT renewal and deployment-specific connectivity need controlled live verification.
4. Verify deployment and rollback against fresh restorable database and volume backups. Publish a matched, digest-pinned GHCR release candidate only after critical tests and smoke checks pass on its exact SHA. Keep stable promotion and production changes subject to separate authorization.

Use disposable fixtures, no live provider calls, and public-safe diagnostics only.
