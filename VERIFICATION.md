# Verification — CRM preview

Checked on 29 December 2026. All current results below refer to the exact isolated candidate, not an installed production version.

| Evidence | Exact revision / result |
| --- | --- |
| CRM paired code baseline | [2dae9488483aa0f956d04af801484a02eb287186](https://github.com/Ninou09/luminol-academy-crm/commit/2dae9488483aa0f956d04af801484a02eb287186) |
| CRM paired code CI | [52381900854](https://github.com/Ninou09/luminol-academy-crm/actions/runs/52381900854), completed success; install, TypeScript/Vite build, isolated tests, dependency audit |
| Latest CRM screenshot candidate | [7f4a9bc9ea008b3748e6d5a16bd4a6dedffb5c18](https://github.com/Ninou09/luminol-academy-crm/commit/7f4a9bc9ea008b3748e6d5a16bd4a6dedffb5c18), [CI 52395726914](https://github.com/Ninou09/luminol-academy-crm/actions/runs/52395726914) passed 164 tests and both browser captures; 0 vulnerabilities reported |
| Portal preview | [a7f6470dacd431a886f32d10e2e73e54871823b5](https://github.com/Ninou09/luminol-academy/commit/a7f6470dacd431a886f32d10e2e73e54871823b5) |
| Portal paired CI | [52390009643](https://github.com/Ninou09/luminol-academy/actions/runs/52390009643), completed success; cross-repository job fetched the pinned CRM code baseline `2dae9488483aa0f956d04af801484a02eb287186` and passed 1/1 required paired synthetic test; authenticated preview smoke skipped |

The CRM suite includes two appointment/contact trash restoration regressions preserving record associations. It also exercises CRM workflows, server authorization, synthetic registry and Portal integration boundaries. A dependency audit is not an independent security assessment, and an isolated test is not a real provider or user session.

## Reproduce locally

Node.js 24+, clean checkout of the exact tested source and isolated synthetic database:

```sh
npm ci
npm run build
npm test
npm audit
```

Never use a production database or actual provider credentials to reproduce fixture tests. No current live account, charge, real settlement, access grant, Zoom participant link, reward, email or WhatsApp delivery is verified by these checks.

## Historical and screenshot evidence

The original 15 October 2026 report described an older Windows demo (23 tests), desktop and Arabic mobile browser checks, and hosted administrator persistence and n8n intake using fictional records. Those facts are historical; later staff roles and integration work superseded parts of that report. Existing `preview-desktop.png` and `preview-arabic-mobile.png` are historical images, not newly captured December screenshots. The new dashboard captures are in [README](README.md#preview-images), from the exact screenshot candidate above, 32 reserved-domain synthetic contacts, English 1425 × 990 and Arabic RTL 375 × 812. The portal integration test does not use a live user. The fixture never inherited provider credentials.

## Open verification gates

- Actual deployed SHA and current hosted configuration/real account behavior.
- Owner-approved production identity binding, staff permissions and exact mapping.
- Actual independent settlement and provider communications, including live access, Zoom and rewards if later approved.
- A repeatable backup/restore drill, retention and recovery plan; record-trash tests alone do not prove these.
- Independent production security/accessibility review and realistic load tests.

See [deployment checklist](DEPLOYMENT.md) for owner release gates. No merge or deployment follows automatically from this report.
