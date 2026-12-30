# Luminol Academy CRM

Staff workspace for psychology, languages and training. It supports English, French and Arabic (including RTL), configurable academy settings, and DZD accounting by default. The CRM is the staff-side system; the separately maintained [Academy Portal](https://github.com/Ninou09/luminol-academy) is the learner-facing system.

## Release status

**29 December 2026 — tested preview, not a production release.**

- The [CRM source repository](https://github.com/Ninou09/luminol-academy-crm) is currently public. Repository visibility does not grant application or student-data access; never commit records, databases, backup files or secrets.
- Tested CRM branch: `preview-portal-crm-integration`, [7f4a9bc](https://github.com/Ninou09/luminol-academy-crm/commit/7f4a9bc9ea008b3748e6d5a16bd4a6dedffb5c18). [CI 52395726914](https://github.com/Ninou09/luminol-academy-crm/actions/runs/52395726914) passed all 164 tests, build/type checks and dependency audit.
- Tested Portal counterpart: `preview-student-portal-v2`, [a7f6470](https://github.com/Ninou09/luminol-academy/commit/a7f6470dacd431a886f32d10e2e73e54871823b5), [CI 52390009643](https://github.com/Ninou09/luminol-academy/actions/runs/52390009643). The paired integration check used isolated test data and pinned CRM code baseline `2dae9488483aa0f956d04af801484a02eb287186`. The later CRM commit changes only the screenshot fixture and workflow.
- Automatic Git deployments are disabled. The [existing hosted CRM](https://luminol-academy-crm.vercel.app/) is a separate deployment; its running version, provider configuration and real account behavior were not verified in this release.

See [verification](VERIFICATION.md) for what was actually tested and [deployment](DEPLOYMENT.md) for operational release gates.

## What staff can do

- Review inquiries, avoid duplicate contacts, assign staff, manage follow-ups and admissions.
- Maintain people, consultations, programs, groups, enrollment, scheduling, attendance, files and certificates.
- Record charges, discounts, installments, office payments and refunds. Store amounts in integer minor units with separate currencies.
- Manage tasks, drafts, reports and audit records. Review actions appropriate to a role; provider-dependent actions need independently verified setup.
- Work in a trilingual responsive workspace, with instructor scope and configurable staff permissions.
- Recover eligible deleted records through the director's trash controls; download a consistent SQLite backup through the authorized backup workflow.

Current sign-ins are Director, Administrator, Secretary and Teacher / Specialist. The application enforces role and record scope on the server. An ordinary Director account is not automatically the explicitly bound owner of the learner registration registry. See [architecture](ARCHITECTURE.md).

## Run locally

Requires Node.js 24+ and npm. Set `ADMIN_EMAIL` and a unique strong `ADMIN_PASSWORD` in your private local environment before first start; use an isolated database for experiments. Refer to [.env.example](.env.example) for supported environment variable names and comments. Never paste passwords or production provider keys into a public issue or example.

```sh
npm ci
npm run build
npm start
```

Open http://127.0.0.1:4173 on the same computer. On Windows, `Start-Luminol.cmd` is an alternative launcher. Use `npm run dev` for development and `npm test` for isolated tests. Dependencies are not shipped with the source checkout. The default local database is `data/luminol.sqlite`; protect it like any other student-data store.

A freshly initialized database normally starts without fictional learner records. For an isolated demo or test only, opt into `SEED_SAMPLE_DATA=1`; never enable this for live data. Initialization variables only bootstrap a new account and are not a password-reset mechanism for an existing database. Sign in with an individually provisioned account; no shared demo credentials should be used for operational work.

## Integration boundary

CRM and Portal separate account administration from tuition settlement and actual access. Preview tests cover the scoped registry, enquiry status, explicit owner review and synthetic payment/access evidence exchanges. These fixtures do not authorize actual learners, live payment or refund actions, Zoom links, rewards, or external messages. n8n intake and other provider adapters are present; historical hosted intake evidence is separate from the current preview tests. Verify each approved adapter, provider environment and corresponding service account before operation.

Do not enable a live integration merely because the preview suite is green. The owner must confirm identity and role binding, immutable mapped learner/course/cohort/enrollment references, actual tuition/settlement evidence, decision authority, communication policies and provider configuration. See the [owner reconciliation runbook](PORTAL_OWNER_RECONCILIATION_RUNBOOK.md) for preview rehearsal; its original baseline is historical.

## Preview images

Actual isolated CRM browser captures from [CI 52395726914](https://github.com/Ninou09/luminol-academy-crm/actions/runs/52395726914) at `7f4a9bc9ea008b3748e6d5a16bd4a6dedffb5c18`. English desktop (1425 × 990) and Arabic mobile (375 × 812) show the same fresh, synthetic database, with the first-run tour dismissed normally. All names, amounts, contacts and counts are fictional fixtures; these are not screenshots of a hosted account. The WebP documentation copies preserve the original capture size. [Original PNG artifact](https://github.com/Ninou09/luminol-academy-crm/actions/runs/52395726914/artifacts/18091288024).

| Desktop · English | Mobile · Arabic RTL |
| --- | --- |
| [![Desktop CRM dashboard](docs/screenshots/december-29/preview-desktop.webp)](docs/screenshots/december-29/preview-desktop.webp) | [![Arabic mobile CRM dashboard](docs/screenshots/december-29/preview-arabic-mobile.webp)](docs/screenshots/december-29/preview-arabic-mobile.webp) |

Earlier root `preview-desktop.png` and `preview-arabic-mobile.png` remain historical October references.

## Further reading

- [Architecture and access model](ARCHITECTURE.md)
- [Deployment and owner release checklist](DEPLOYMENT.md)
- [Verification and evidence](VERIFICATION.md)
- [Synthetic access-decision boundary](PORTAL_OWNER_ACCESS_DECISIONS.md)
- [Payment evidence requirements](PORTAL_PAID_ALLOCATION_EVIDENCE.md)
