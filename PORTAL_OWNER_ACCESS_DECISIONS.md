# Owner access decisions: synthetic v1 contract only

The existing registration registry and contact association represent identity
administration. Neither is permission to enroll, grant access, send a Zoom
link, or award Coins. Payment evidence is also separate from the owner's actual
decision. This phase adds no route, role, database migration, sender, live
financial attestation, Zoom link, or entitlement.

## Current authoritative boundary and missing dependencies

- `server/portal-registration-registry.mjs`: `isRegistryOwner` requires the
  active admin session to match both the explicit `CRM_OWNER_USER_ID` and the
  singleton immutable owner binding. A different admin, manager, secretary or
  instructor does not qualify. `020_portal_registration_registry.sql` records
  opaque registration lifecycle and owner review. A verified deletion is
  terminal; no automatic registration reassociation is allowed.
- `021_portal_contact_associations.sql` and the existing explicit selection/
  confirmation routes associate one reviewed opaque learner ID with one
  immutable CRM contact reference (`crm-contact-<32 lowercase hex>`). Contact
  deletion retires the reference; integer contact IDs, restored contacts,
  names, email, phone and merge candidates cannot stand in for that association.
  The association itself proves a review occurred, even after the registration
  deletion clears the current review timestamp.
- The CRM still lacks equivalent independently assigned immutable course,
  cohort, and enrollment references and an explicitly owner-confirmed mapping
  of all three to Portal IDs. Current numerical row IDs, programme labels,
  prices and enrollment statuses are not the proposed stable mapping.
- `PORTAL_PAID_ALLOCATION_EVIDENCE.md` records critical financial gaps.
  Accounting receipts, current aggregate paid/balance, historical import,
  synthetic full arithmetic and a checkout status are insufficient evidence.
  No current actual CRM payment is promoted to verified payment.

## Exact proposed wire fixture

The website's pure receiver and this pure constructor agree on strict v1:

| Field                                                      | Rule                                                                                                                         |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `contract_version`                                         | integer `1`                                                                                                                  |
| `command_id`                                               | `crm:access-decision:<lowercase UUID v4>`; generated once by the future durable decision workflow, unchanged for a retry     |
| `scope`                                                    | `ACCOUNT_ADMINISTRATION_ONLY`                                                                                                |
| `learner_id`, `enrollment_ref`, `course_ref`, `cohort_ref` | distinct opaque Portal CUIDs matching `c[a-z0-9]{24}`, exact approved mapping                                                |
| `decision`                                                 | `GRANT_PAID`, `GRANT_FREE`, `GRANT_LEGACY`, or `REVOKE`                                                                      |
| `version`                                                  | positive safe integer, sequence 1 then +1 for each immutable enrollment; fixed learner/course/cohort                         |
| `decided_at`                                               | canonical UTC ISO 8601 timestamp with milliseconds, e.g. `2026-12-27T14:00:00.000Z`; nondecreasing within the stream         |
| `owner_decision_ref`                                       | fresh opaque lowercase UUID v4 for the immutable audited owner decision; **not** a user/person identifier                    |
| `evidence_ref`                                             | fresh opaque lowercase UUID v4 for independently confirmed paid allocation; required only for `GRANT_PAID`, absent otherwise |

No additional fields are allowed. The payload excludes CRM contact/row IDs,
owner account ID, payment amounts, transaction details, email, name, clinical
data and Zoom information. `GRANT_FREE` and `GRANT_LEGACY` are distinct explicit
owner decisions, never paid/reward evidence. The proposal does not include
payment creation, Coins, or automatic enrollment.

## Pure model and audit behavior

`server/synthetic-owner-access-decision.mjs` exposes
`constructSyntheticOwnerAccessDecision` and a strict wire-fixture shape check.
The model is deliberately unimported by application runtime. All inputs are
synthetic fixtures:

- The simulated session also matches the configured and already-bound
  top-owner account and explicit `CONFIRM_EXACT_ACCESS_DECISION`. The current
  immutable association and separately owner-confirmed mapping must match the
  requested target in full. Actor/owner and confirmation timestamps remain
  local audit metadata. Prototype IDs for missing immutable CRM entities are
  `crm-course-<32 lowercase hex>`, `crm-cohort-<32 lowercase hex>` and
  `crm-enrollment-<32 lowercase hex>`; these are proposals, not existing rows.
- A grant needs current active associated contact, undeleted registration and
  current mapped enrollment. Revocation may use the last independently
  confirmed historical association/mapping even if its contact, learner or
  enrollment is now deleted or unavailable; a version-1 revocation cancels the
  proposed admission before its first grant. A revoke is terminal for that
  enrollment. A new approved admission requires a new enrollment identity.
- Paid approval needs a separately supplied **hypothetical** independent payment
  authority attestation whose exact binding, immutable obligation reference,
  approved terms version, fully reconciled status, confirmed no refund/dispute
  and time match the decision. It must be fresh within five minutes at decision
  and assessment times. `SYNTHETIC_INDEPENDENT_ATTESTATION` is an explicit
  fixture marker; it can never substitute for a live adapter or the actual
  independently proven full amount. A free/legacy/revoke record cannot carry
  paid evidence.
- A complete ordered synthetic audit history is required; any duplicate durable
  command/decision/evidence ID within its reference type, inconsistent audit record, gap,
  timestamp regression, changed association identity/time, CRM/Portal
  identity remapping, cohort/course conflict, or attempted post-revocation
  command fails closed. Success appends a copy to the supplied history (no
  mutation); explicit change from paid/free/legacy to another grant basis
  needs a new revision and independent proof where applicable.
- Exact replay of the immutable audit record returns the original audit receipt
  with unchanged history **and no candidate command**, even if evidence is
  expired, the target was deleted or the enrollment later revoked. A conflicting
  same-ID replay is rejected. Replaying a historical receipt does not reapply
  a grant or reopen a tombstone.

A `fixture-accepted` result is a hypothetical audit+wire example. Every result,
including acceptance and replay, has `liveDispatchEligible: false` and
`liveAccessGranted: false`. Nothing persists or sends. The shape check is not a
credential check and cannot be used to approve or execute a command.

## Future activation gates (not implemented)

1. Persist versioned immutable mappings and require actual
   `isRegistryOwner(req.user)` and explicit current selection confirmation
   inside a server-side transaction. Read trusted registration/contact/mapping
   rows, never accept client claims about role, current status or payment proof.
   Retire or tombstone deleted/moved identities; never infer or reuse them.
2. Persist an append-only, globally indexed decision ledger and outbox. Generate
   command ID and owner decision reference once for each explicit action; bind
   exact immutable identity, version, basis and payment evidence (if paid).
   Atomically enforce uniqueness, one contiguous version stream per enrollment,
   monotonic timestamps, terminal revoke, and immutable request/receipt bytes.
   Use DB transactions/constraints for concurrency; pure history flags are
   fixture assertions, never proof of durable completeness.
3. Independently validate finance evidence through a trusted live settlement/
   reconciliation adapter for the exact approved enrollment and tuition terms.
   Never transform the synthetic marker into verified-live evidence. On
   deletion, refund or dispute, retire eligibility and explicitly audit
   compensating revocation; no historical proof is rewritten.
4. Only after owner approves exact data handling, credentials and settings,
   implement a narrowly scoped authenticated sender/receiver (future Portal
   proposal `/api/integrations/owner/access-decisions`). Do not reuse registry,
   n8n, Zoom, enquiry or cron credentials. Revalidate exact binding, sequencing,
   revocation and independent eligibility at receipt and before any sensitive
   material; delayed/duplicate/stale commands must not restore access. Test
   isolated end-to-end before any production activation. No deployment here.
5. Keep Zoom participant-only publication and actual verified attendance /
   reward policy separate. Neither an approval nor a Zoom link alone grants
   Coins, and nonpaid access is never promoted into paid access by attendance.

Run `node --test tests/synthetic-owner-access-decision.test.mjs tests/synthetic-paid-allocation.test.mjs`
for pure regression coverage: owner-only guard, immutable identity and mapping,
separate decisions/evidence, exact contract projection, replay, reference/
version conflicts, deletion and terminal revoke, incomplete history and no
live effects.
