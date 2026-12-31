# Deployment and operational release gates

## Status (29 December 2026)

The source repository is currently public. This does not change application authentication or storage access. `main` was observed at `d38d6342065583952f876e0f1f40c9488adb8fc9`; the tested candidate is **preview-portal-crm-integration** at `7f4a9bc9ea008b3748e6d5a16bd4a6dedffb5c18`. Automatic Vercel Git deployment is deliberately disabled in `vercel.json`. Do not merge, deploy, change access settings or connect live credentials on the strength of CI alone.

The existing [hosted CRM](https://luminol-academy-crm.vercel.app/) was verified in October 2026 for administrator sign-in, synthetic inquiry persistence and duplicate-safe n8n intake. This historical evidence does not establish the running deployment SHA or current integration status. The December candidate was tested in CI, not verified in production.

## Design

The frontend is built with Vite. Express serves the API in Node.js 24. Local installations use SQLite; the designed hosted adapter uses a private Vercel Blob snapshot, short-lived OIDC authentication, conditional writes and separate production/preview snapshots. Conflicting writes or storage failures must surface as errors. Temporary runtime files are not durable backups. The small-workspace snapshot design is not an enterprise scaling claim.

Use [.env.example](.env.example) to discover supported configuration. Bootstrap a new administrator with a unique strong password, kept in the environment's secret manager; do not print or commit values. A configured bootstrap variable does not change an existing account's password. Use independent provider credentials and an isolated synthetic preview configuration; do not copy production data or keys into preview. Provider configuration, real account security and permissions must be independently verified by the owner.

## Before the owner approves any live change

1. Confirm the exact approved CRM and Portal revisions and both green CI runs. No pending candidates are represented as deployed.
2. Confirm production environment, running deployment revision, and approved rollback target. Record the deployment identifier privately.
3. Identify the actual active director and separately verify the immutable registry owner account binding. Provision named individual staff accounts with least privilege; verify Secretary and Teacher / Specialist record scope. Do not infer identity or authorization from an email match.
4. Confirm the approved course/cohort/enrollment/learner mapping, tuition rules and actual allocation, settlement/refund evidence and decision/revocation responsibilities. An inquiry or registration alone does not establish entitlement.
5. Individually review n8n, mail, payment, WhatsApp, Zoom and other provider configuration as applicable. Keep synthetic rehearsals separate from actual accounts, provider calls, outbound messages, checkouts, rewards and access grants.
6. Establish protected backup storage, retention, recovery contacts, rollback steps and a repeatable restore drill. Validate with synthetic data first; obtain separate authorization before touching production data.
7. Perform approved acceptance checks for role scope, login/session behavior, Arabic RTL/mobile, replay and error handling, backup/restore, and the paired integration. Review privacy, security, accessibility and provider limits where needed before real records are processed.
8. Obtain explicit owner release approval, then use an approved deployment procedure. Independently validate the running revision after deployment and stop if any check fails. Do not re-enable automatic deployment as a side effect.

## Operational status and diagnosis

The administrator-only `/api/system/status` snapshot is a configuration inventory and local database observation, not a live check of email, WhatsApp, payments, AI, push, cron or cloud backup delivery. Configured credentials do not confirm a working integration. Check the last confirmed backup separately from storage configuration, and verify provider delivery in the approved environment. A failed, malformed or timed-out status request means the snapshot is unavailable; retry the read, not any unrelated operation.

For an internal API failure, use the generated request reference (`X-Request-ID`) and time to correlate the sanitized server log. The dashboard intentionally omits request URLs, tokens and raw exception text, including historical rows. Existing stored historical errors and their retention are not migrated or deleted by this release. Do not copy raw records or private logs into support tickets.

## Backup and recovery

Authorized Director backup download creates a consistent SQLite copy without active authentication sessions; registry owner controls apply where relevant. The export does not sign out anyone in the source system. Restrict access to backups: they still contain confidential records and password hashes. For a raw offline copy or older backup, revoke all restored sessions before serving any traffic, as part of the isolated restore runbook. Store backups in restricted encrypted storage outside the checkout. For local backup by copying database files, stop the server first and preserve the data directory as a set. Verify backup age, retention and restore procedure against the approved operating environment rather than treating a current cloud snapshot as a backup policy.

Run the restore drill into a disposable isolated workspace with no production credentials: retain the original backup, validate database integrity, apply the expected migrations, confirm representative synthetic relationships and authorization, and verify that no provider or live communication actions run. Record the revision, backup checksum, drill date, recovery outcome and follow-up privately. Do not overwrite any live database as a test.

The December CI includes isolated record-trash recovery regression coverage. It is not proof of an actual production backup or full restore rehearsal. The owner must approve and verify the operational backup/drill before deployment or real-data changes.
