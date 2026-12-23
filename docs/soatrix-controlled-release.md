# Controlled release test on EasyPanel and Docker Swarm

Use a dedicated test project and an isolated network. Supply the immutable server and runner references, common source SHA, architecture and CI receipts from the qualified release handover. A branch name or a green build alone is insufficient. This runbook assumes linux/amd64; verify the Swarm nodes executing the test have that architecture.

## Prepare and prove recovery

1. Record the existing service specification, current server digest and runner distribution digest, volume destinations, external database settings, launcher mount and command, secrets references, placement and update policy. Keep these private. Record the migration journal and the running server's build revision. Check free disk for a restored database, volume and both images.
2. Before consequential changes, arrange a quiescent backup window with the operator. Obtain a fresh PostgreSQL 18 custom-format dump with matching PostgreSQL clients, the necessary role/ownership information and a consistent snapshot of the application volume. Preserve the launcher and encryption keys through existing secure backup procedures. A database dump alone does not preserve filesystem artifacts or encrypted credentials.
3. Restore into an independently named empty PostgreSQL 18 database and a fresh sibling volume. Use `pg_restore --exit-on-error` and verify object ownership, migration journal, row counts and sample document revisions. Verify filesystem artifact hashes and decryption using isolated test credentials. Keep the original backups untouched and record the restore time.
4. Use a sanitized clone for rehearsal. Block outbound access to production gateways, webhooks, remote runners and mail before starting it. Supply a mock provider and disposable identities. A restored task queue can otherwise wake real agents. Verify budgets, timers and connector destinations in the clone.

## Rehearse the deployment

1. In an isolated EasyPanel Swarm project, clone the service settings with distinct service, database, volume and ingress names. Set the server image to the qualified digest, preserve the launcher's read-only mount and command, and mount the restored volume at `/paperclip`. Set the external database URL to the restored test database. Keep production DNS, tunnel routes and credentials out of this project.
2. The `runner-artifacts` image is a filesystem distribution. The production server embeds its provider pack during the build. Verify the recorded runner digest and pack identity against the release handover before updating any separately managed runner installation. Do not start the artifact image as a standalone Swarm service.
3. Set the clone to one replica and a stop-first update while exercising restart and execution ownership. Read Swarm progress with `docker service ps --no-trunc "$TEST_SERVICE"`. Check the service image with `docker service inspect --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}' "$TEST_SERVICE"`. Limit logs to a private diagnostic location.
4. Confirm authenticated `/api/health`, expected build and migration journal. Use a synthetic business agent and a separate synthetic supervisor to verify normal execution, authorized history, denial outside ownership, revision-aware document creation/update and deliverable completion. Introduce a provider delay, 429 with Retry-After, partial stream, cancellation and controller/runner restart. Verify ownership, usage and terminal receipts, one successor at most, and no duplicated tool or document effects. For an unknown provider outcome require a single actionable reconciliation blocker. Verify saved work and graceful shutdown before considering wider testing.
5. Record the two digests, source SHA, test data boundaries, counts, errors and timings. Keep live OAuth renewal and provider-specific behavior explicitly unverified until separately observed with the real clients. Any production rollout needs separate Founder authorization.

## Roll back

Stop test ingress and new wakes. Preserve failure evidence and allow known live work to settle. Select the previous immutable image references and restore the previous launcher, mounts and environment in the EasyPanel service definition. Review the rollback specification before applying it; a Swarm service rollback only restores its retained service specification. It cannot restore database contents or volume data. If schema, stored data, or on-disk formats changed incompatibly, switch to the proven matching database and volume restore together. Account for writes after the backup and obtain approval before any destructive replacement. Verify authenticated health, migration journal, receipts and outstanding work before reopening ingress.

## How a qualified release reaches production

The `deploy` job promotes the qualified pair, then follows the repository variable `SOATRIX_DEPLOY_MODE`:

- `webhook`, or unset: the job calls the EasyPanel deploy webhook.
- `pull`: the job stops after promotion. Production runs outside EasyPanel and its host watches `ghcr.io/soatrix/paperclip:qualified` itself.

Set `pull` before production leaves EasyPanel. Otherwise a release can start the old EasyPanel copy, and two copies would run the same agents. In both modes, a release is live only when `/api/health` reports its commit.
