# Product and architecture

The CRM is the staff-side workspace for admissions, contacts, courses, groups, calendar, attendance, consultations and accounting. The Portal is a separate learner-facing application. Each system has its own identity and data model; exchanging a scoped reference or receipt does not collapse the two systems into one authority.

## Components

| Layer | Responsibility |
| --- | --- |
| React / TypeScript | Navigation, forms, dialogs, tables, trilingual controls and mobile layouts |
| Vite | Development middleware and production UI build |
| Express / Node.js 24 | Session-based access, validation, transactional API, exports and downloads |
| SQLite and migrations | Relational records, session/audit history, task and operational state |
| Vercel adapter | Private durable snapshot storage for a small workspace, conditional write protection |
| Provider and Portal adapters | Separately gated integration boundaries; not proof of actual provider availability |

`src/App.tsx` controls the session and shared shell; operational pages, forms and contact profiles live under `src/`. `server/index.mjs` defines API behavior and role checks; `server/db.mjs` provides database helpers and migrations. Dedicated Portal modules implement scoped account administration and synthetic contract checks. The browser does not act as the authoritative CRM store.

## Core relationships

```mermaid
erDiagram
  contacts ||--o{ opportunities : expresses_interest
  programs ||--o{ opportunities : offered
  programs ||--o{ cohorts : groups
  users ||--o{ cohorts : instructs
  contacts ||--o{ enrollments : joins
  cohorts ||--o{ enrollments : contains
  cohorts ||--o{ sessions : schedules
  contacts ||--o{ attendance : attends
  sessions ||--o{ attendance : records
  contacts ||--o{ charges : owes
  charges ||--o{ payments : receives
  payments ||--o{ refunds : reverses
  contacts ||--o{ tasks : follows_up
  contacts ||--o{ documents : stores
```

Financial amounts use integer minor units with currency separation. An office accounting record and actual independent provider settlement evidence are different facts. Enrollment, tuition and reward-related decisions must respect validated registration, exact allocations and the owner-confirmed immutable correspondence between systems.

## Staff and owner access

The four current sign-in roles and underlying role codes are:

| Role label | Code | Operational responsibility |
| --- | --- | --- |
| Director | `admin` | Broad administration, financial management, staff and role controls, settings, data exports and recovery as permitted by owner-specific guards |
| Administrator | `manager` | Operational admissions, academic and accounting activities within delegated rights; limited staff management; director-level settings and protected actions remain restricted |
| Secretary | `admissions` | Admissions and assigned operational tasks; financial amounts and balances are hidden |
| Teacher / Specialist | `instructor` | Assigned cohorts, eligible attendance and scoped learner/contact work |

Legacy `finance` and `academic` role codes remain recognized internally; they are not additional newly assignable sign-in roles. Capabilities are enforced per record and action by the server, including configurable staff rights. UI labels alone are not permissions.

The registration registry has a distinct owner authority. Its owner is an explicitly verified active Director account bound to the immutable owner identity. Another Director, Administrator, Secretary or Teacher / Specialist is not entitled to act as registry owner by title alone. Account administration, review and contact association do not grant any financial or learner entitlement. Role changes and recovery actions must uphold those ownership restrictions.

## Integration and operations

- Portal registration review and reviewed contact association use scoped immutable references; current fixture evidence does not establish a real identity or a mapping of actual courses, cohorts and enrollments.
- Existing accounting, consultation, calendar and recording features do not independently establish external settlement, Zoom attendance or reward eligibility.
- Synthetic access decision, outbox, receipt and paired tests demonstrate contract behavior only. Production authority, mapping, provider evidence and individually approved activation remain release gates.
- Provider adapters and internal rules are different from live configuration. Verify actual delivery, retry handling, privacy and approval before any activation.
- SQLite transactions and constraints protect relational integrity; role and scope enforcement are server-side. The hosted snapshot adapter targets a small academy, with concurrent-update conflict detection and isolated previews. Managed relational storage may be appropriate as volume and concurrent usage increase.
- Review [DEPLOYMENT.md](DEPLOYMENT.md) for backups and recovery, operating limits, and owner release gates. [VERIFICATION.md](VERIFICATION.md) records current exact-source tests; historical October results are not confirmation of current production behavior.

The preview does not represent a production security, load or compliance certification.
