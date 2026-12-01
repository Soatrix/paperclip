# Retired upstream GitHub Actions definitions

Soatrix publishes its matched, qualified server and runner images through `.github/workflows/soatrix-paired-images.yml` on master. These original upstream definitions are kept for historical contract tests and future upstream reconciliation, not for execution. GitHub Actions only discovers workflow definitions in `.github/workflows/`.

Retired: duplicate Docker/npm release publishing, hosted cloud deployment and migrator artifacts, upstream merge queues, external PR review and CI telemetry integrations, scheduled live-provider evaluations, external TestOps campaigns/registration, and hosted Storybook preview/visual campaigns. This fork uses no paid evaluation services. Do not reactivate these workflows without reviewing their dependencies, credentials, cost and publication behavior.

Retain useful on-demand and pull-request checks, including the read-only multi-architecture Runner image check. Tests of archived upstream definitions intentionally read the archived snapshots; production qualification remains in the active Soatrix workflows.
