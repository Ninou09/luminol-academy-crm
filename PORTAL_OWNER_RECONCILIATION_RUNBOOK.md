# Owner operator reconciliation and acceptance runbook

Baseline: CRM preview branch `preview-portal-crm-integration`, commit
`ebeefa2400d337e85579249003294f761edb010d`. This is an operator procedure
and synthetic acceptance checklist, **not an activation instruction**.
Automatic Vercel Git deployments are disabled. Keep them disabled; do not merge,
deploy, connect production credentials, change real roles, register real
students, create checkouts, send links, issue refunds, or award Coins while
rehearsing. Obtain the owner's explicit release decision and required approvals
for any subsequent live action. Existing independently operated CRM functions
are not declared live, off, or replaced by this runbook.

## 1. What is available, and what remains a release gate

| Capability                    | Current preview code                                                                                                                                           | What is still required                                                                                                                                                                    |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Verified learner registration | Owner-bound, scoped receiver and owner-only registry/review/immutable contact association. Website's registration projection is a separately gated foundation. | Approved enabled transport, exact verified learner-reference corroboration, real owner account/least-privilege review, end-to-end isolated verification.                                  |
| Billing                       | Existing CRM enrollment, charges, discounts, installments, office receipts, refunds, and Chargily checkout/webhook functionality.                              | Independent actual settlement, immutable approved tuition terms and exact course/cohort/enrollment allocation, fresh authoritative refund/dispute state.                                  |
| Owner access decision         | Strict synthetic paid/free/legacy/revoke v1 constructor and isolated synthetic SQLite decision/outbox rehearsal.                                               | Real owner approval transaction and immutable CRM↔Portal enrollment mapping, authenticated scoped delivery, verified remote receipt, runtime entitlement checks.                          |
| Cohort Zoom link              | Existing CRM group/session room field and consultation video link; ordinary attendance recording.                                                              | Owner-only participant-link publication with verified mapped membership and appropriate access; private host credential separation.                                                       |
| Attendance and Top Coins      | Existing CRM staff attendance marks; Portal work on synthetic access/eligibility and verified attendance policy.                                               | Actual Zoom attendance evidence, exact learner/meeting occurrence mapping, independently verified paid eligibility, owner-approved reward policy and append-only idempotent award ledger. |

References: [payment evidence gaps](PORTAL_PAID_ALLOCATION_EVIDENCE.md),
[owner access v1](PORTAL_OWNER_ACCESS_DECISIONS.md), and
[synthetic outbox](PORTAL_SYNTHETIC_OWNER_OUTBOX.md). Expected route and model
behavior below comes from the preview source and fixtures, not a production
configuration or real-person audit.

## 2. Start a case: owner and privacy boundary

1. Open an **isolated synthetic** CRM workspace with fictional accounts/data.
   Verify the distinct workspace owner (active admin) is explicitly configured
   and matches the immutable singleton owner binding. In
   `server/db.mjs`, `CRM_OWNER_USER_ID` binds only an existing active admin;
   `server/portal-registration-registry.mjs` requires both configured and
   bound IDs to equal the authenticated owner. An ordinary admin, director-like
   UI, manager, secretary/admissions, academic, finance or instructor is not
   the owner by default. Never guess the owner ID, select the first admin,
   grant extra rights or change a binding to remedy a denial.
2. Keep registration transport disabled until approved. The CRM receiver
   requires the separate `PORTAL_REGISTRATION_TOKEN` and active bound owner;
   configuration names are not credentials. The credential must not be shared
   with n8n, enquiry-status or cron handlers. Future access/Zoom transport also
   needs its own approved scoped authentication. Do not copy tokens or secrets
   to this runbook, issues, screenshots, n8n, browser requests or test fixtures.
3. Assign the case an opaque local reconciliation reference. Record only the
   case status, necessary approved opaque learner/contact/mapping/proof
   references, reviewer, timestamp, decision version and reason code in an
   access-controlled operational system. Do not export the registry or
   underlying contact card, clinical/consultation notes, identity documents,
   payment instrument details, raw participant lists, meeting host links or
   credentials. Never write actual learner data into Git or a shared report.
   Treat even opaque learner IDs as pseudonymous personal information.
4. The owner performs registration association, access decision, gated link
   publication and reward-policy approval. Existing staff may perform only
   their normal specifically authorized CRM responsibilities: finance staff
   reconcile accounting records, admissions records consented contacts, academic
   staff schedule, and the assigned instructor records class attendance.
   Do not assign new persistent access or roles as part of this rehearsal.

## 3. Verified registration and explicit contact association

**Current owner UI:** left navigation → **Student registrations** → **Refresh**
(`src/App.tsx`, `src/student-registrations.tsx`). Its server access is
`GET /api/owner/student-registrations`. It returns opaque learner reference,
registered/reviewed timestamps and an existing association, not the student's
email, name, or phone. The current view is pending-first, newest-first inside
each status, capped at 100; the pending count includes all nondeleted pending
registrations. Use the **Exact learner reference** search (then **Clear** to
return to the default list) to find a known reference beyond the first 100.
The optional guarded `learner_id` query accepts only one complete 25-character
CUID; deleted/unknown references return no records. The owner-only
`intake_configured` status describes the receiver's current local
configuration gate, never successful delivery or connectivity. If the
receiver is unavailable, an empty registry does not establish that no
learners registered. Preserve already received records and hold
reconciliation; never activate credentials or change permissions merely
to clear this diagnostic.

1. In fixture acceptance, simulate one valid registration through the isolated
   `POST /api/integrations/portal/registrations` test boundary. Contract v1
   allows only the exact opaque CUID, stable deterministic event ID, event
   type, canonical verified timestamp and account-administration scope
   (`SYNTHETIC` means the fixture, not an extra wire field). A repeated exact
   event returns an idempotent receipt; changed time for the same event
   conflicts. For acceptance, the six exact fields are `contract_version: 1`,
   `external_id`, `learner_id`, `event`, `verified_at` and
   `scope: ACCOUNT_ADMINISTRATION_ONLY`. Registration uses
   `VERIFIED_STUDENT_REGISTERED` with `website:registration:<learner_id>`;
   deletion uses `VERIFIED_STUDENT_DELETED` with
   `website:registration-deleted:<learner_id>`. The timestamp is canonical UTC
   with milliseconds. Deleted/terminal registrations must not show in the
   owner's active list. Never manually insert a real registration or replay a live
   event to exercise the receiver.
2. Review the reference. **Mark reviewed** invokes the guarded
   `/api/owner/student-registrations/:learnerId/review`. It triages the
   registration, does not verify its CRM identity or grant access.
3. **Prove the two records describe the same person before choosing a contact.**
   The registration event proves a verified Portal account reference, not
   its relationship to any existing CRM contact. The Portal preview now has a
   gated private profile card showing an authenticated eligible student's own
   verified opaque account reference; see [private learner account reference](https://github.com/Ninou09/luminol-academy/blob/d0509864bcd424928fb89842e14a674d37d27e5d/docs/learner-account-reference.md).
   This is disabled until the localized notice and handling workflow, the
   existing registration gates and the verified active local account conditions
   are satisfied. It supplies a lookup reference only; possession or disclosure
   does not establish identity, authorization or a match with a CRM contact.
   Do not send the reference to unapproved recipients or add work to ordinary
   signup. For a real case, hold for an independently verified, owner-approved
   minimal identity-corroboration process. Never infer identity from similar names,
   email strings, payment sender names, screenshots alone, an unverified
   message, same cohort, or numerical CRM row ID. Do not solicit extra
   sensitive documents to make this work. Use fictional pre-agreed exact
   mappings only in rehearsal.
4. If a valid existing CRM contact does not exist, the owner's normal approved
   admissions/contact workflow is separate. With appropriate consent and
   authorized data handling, create or resolve the contact there; this
   registry does not create contacts or auto-link enquiries. During acceptance
   use a fictional contact.
5. On a reviewed registration select **Associate existing contact**. Choose
   the exact previously corroborated CRM contact (name and row ID are UI
   conveniences only). **Verify selected contact** sends its selected row ID
   and creation timestamp to the guarded prepare-association route. Inspect
   the returned immutable `crm-contact-...` reference and exact selected
   learner/contact. If they differ, cancel; if the selection is stale, refresh
   and reverify from the trusted source.
6. Only the owner checks the explicit independent-corroboration statement
   for the exact prepared learner reference and selected contact before
   pressing **Confirm permanent association**. The checkbox clears on a
   changed/reprepared selection or failed confirmation. It is an owner
   attestation, not automatic identity proof or a new server authority;
   if corroboration is unavailable, cancel. The association route enforces one-to-one immutable identity
   and explicit confirmation. Check the registry shows **Associated** with the
   expected opaque contact reference. A same exact saved association is
   idempotent. Associated contacts cannot be silently merged, reassigned or
   resurrected under reused IDs. A deleted contact can show **Associated
   contact removed**; retire it, never choose a substitute.

**Stop:** no trusted exact learner reference, contact mismatch, duplicate or
ambiguous identity, stale selection, retired/restored record, deleted learner,
permission denial, or missing owner binding. Leave the case for owner review.
After an accidental permanent association, freeze that case and seek a reviewed
correction process; do not delete, merge, edit SQL, reassign or restore a backup
to work around immutability.

## 4. Map the exact program, cohort and enrollment

1. Use the existing **Programs & Cohorts** page and student profile enrollment
   workflow to compare the correct programme, cohort, schedule, active/waitlist
   status, capacity and tuition terms. This is CRM administration, not the
   new Portal entitlement. `/api/enroll` can create an active enrollment before
   payment; promotions and transfers have different charge history. Keep
   prior records and check the precise enrollment at issue.
2. Keep stable CRM contact association, immutable CRM course/cohort/enrollment
   identity and the Portal learner/course/cohort/enrollment identity together.
   Numeric CRM programme/cohort/enrollment row IDs or titles cannot be exported
   as permanent keys or proof. The actual immutable CRM course, cohort and
   enrollment references and owner-confirmed bilateral mapping do not yet exist
   in production-capable code; no real mapping/access decision may rely on the
   synthetic model.
3. For fixture acceptance use the explicitly agreed fictional binding, owner
   confirmation and stable identifiers. Transfer, canceled cohort, deleted
   contact, changed learner or historic/reused numeric row identity must fail
   closed; a new enrollment/admission needs its own approved mapping.

## 5. Reconcile payment, independently of access

Use existing CRM **Payments** or a contact profile's payment records for
authorized accounting review. These records are not a completed Portal paid
eligibility ledger.

1. Check exact selected enrollment → charge/tuition obligation → individual
   installment(s) → each specific payment record. Compare authoritative
   approved gross tuition, discount/waiver reason and version, net required
   minor-unit amount, currency, due schedule and exact allocation. Never infer
   tuition from a current programme price; don't mix consultations, products,
   different classes, different currencies, duplicate receipts or refunded
   funds. Split installments remain one approved tuition obligation with
   independent charge and settlement references.
2. Independently reconcile each genuine provider/bank/cash settlement using
   an owner-approved authoritative source and access; no provider sign-in,
   credential retrieval or financial action in this rehearsal. Verify exact
   transaction/event/receipt reference, actual settled gross amount and
   currency, settlement time/account and verified live mode (not a test),
   reconciliation to the same immutable enrollment/obligation, and current
   confirmed refund/chargeback/dispute state. Document only the minimum
   approved proof reference/reviewer/status. Proposed payment-evidence decision
   freshness is at most five minutes for current financial status; refresh
   every relevant allocation before any future paid entitlement/Coins decision.
3. Existing manual `/api/payments` records have method/reference text and can
   create a non-enrollment charge by matching a payer name. Workbook-import
   `paid_owner_verified`, receipts, gift cards, aggregate paid/balance,
   discounts, and Active status are not independent settlement proof.
   A manual refund entry is accounting history, not authoritative provider
   dispute/refund state. Partial, disputed, over-allocated, refunded,
   missing, conflicting, stale, ambiguous historical or unverified records
   remain payment-review cases.
4. Existing Chargily **Online payment link** creates an actual checkout if
   configured. Do not click **Create** or issue a checkout, submit money,
   resend a payment link, simulate a real webhook or issue a refund as a test.
   `server/integrations.mjs` verifies the webhook signature, but records the
   requested rounded amount in checkout, caps the webhook payment to the
   remaining charge balance, and lacks retained independent original actual
   settlement/currency/provenance/event and current refund/dispute proof.
   Compare authentic provider evidence separately in any later authorized
   operation. A `checkout.paid` event or a zero balance is insufficient.
5. Record an explicit review outcome: **proof incomplete / partial / disputed /
   independently verified candidate**. Even the latter requires the approved
   future immutable payment-evidence adapter and actual owner decision. No
   present CRM record or synthetic `FULL_ARITHMETIC_ONLY` result is a
   verified-live paid grant or Top Coins proof.

## 6. Owner decision and local receipt rehearsal

Make the access decision separately from the account review, association,
enrollment and accounting records. Future paid approval needs independent
full payment evidence; free and legacy have explicit distinct owner decisions
and are not paid reward evidence.

1. The owner reviews the exact binding and chooses precisely one
   `GRANT_PAID`, `GRANT_FREE`, `GRANT_LEGACY`, or `REVOKE` with reason
   recorded in approved local audit. The synthetic v1 model uses an opaque
   durable command UUID, separate owner-decision UUID, exact binding,
   canonical decision time, consecutive integer revision for the immutable
   enrollment, and paid-only independent evidence UUID.
2. In tests only, use `constructSyntheticOwnerAccessDecision` and the
   dedicated `createSyntheticOwnerAccessOutbox(db, { enableSyntheticFixtures:
true })` repository. The additive SQLite migration is outside the runtime
   migration scanner; the repo refuses non-dedicated databases. Never enable it
   against a production/staff database or adapt fixture flags into real
   authority. No owner decision UI or live sender/receiver is connected.
3. Expected local result is one append-only audit/outbox pair and a durable
   local receipt containing command ID, hashes, enqueue time and
   `NOT_SENT`. Exact replay returns the same receipt without another command.
   Changed command/decision/evidence ID or version, conflicting binding,
   version gap, stale payment evidence, or command after terminal revoke fails.
   Version-one revoke may cancel an admission before first grant; later
   approval requires a different new admission/enrollment identity.
4. A local `fixture-enqueued`/`fixture-replayed` receipt is synthetic,
   `liveDispatchEligible: false`, `liveAccessGranted: false`. There is no
   delivery/acknowledgment proof to the real Portal. Do not mark the case
   "access granted" or "delivered." Future authenticated transport, exact
   remote acknowledgment and runtime revalidation must be approved and
   independently acceptance-tested.

## 7. Cohort Zoom links: avoid the legacy bearer-link bypass

**Important existing behavior:** the separate CRM **Client space** link
(`src/growth.tsx`, `GET /api/portal/:token` in
`server/integrations.mjs`) is an existing no-password bearer-link flow.
It exposes active enrollment cohort rooms/materials, scheduled session room
strings, appointment meeting URLs and other allowed client information to a
holder of that link. It does not enforce the new verified student Portal
identity, top-owner access decision or independently proven paid eligibility.
Active CRM enrollment can exist without payment. Generic CRM group/session
**Room or meeting link / Room** fields are therefore not the new secure
owner-only participant-link publication surface.

- Do not paste a restricted paid/cohort Zoom link into generic room,
  consultation link, cohort materials, shared notes, public pages, existing
  Client space, or an automation message. Do not distribute existing
  bearer links as substitutes for authenticated Portal membership.
- Future approved publication must distinguish participant join link from
  host/start/management URL, moderator credentials or passcodes. Keep host
  access private. The owner checks exact course/cohort/session occurrence,
  official Zoom participant join destination, scheduled date/time/timezone
  (academy setting, normally Africa/Algiers), active approved learner
  membership/access, current appropriate eligibility, and meeting security
  policy before activating a scoped participant-only link with expiry/revoke.
  Do not assume a reusable meeting link or a learner-click equals attendance.
- If a link is exposed, stop further publication, escalate to the owner/
  authorized Zoom host, assess the audience and revoke/replace the affected
  participant access/meeting link in the approved workflow. The existing
  Client space dialog has **Stop the link** for an authorized specific legacy
  case; do not revoke all legacy access, rotate credentials or disrupt a live
  meeting merely to test. No Zoom creation or live link sharing here.

## 8. Actual attendance and Top Coins

Existing CRM **Attendance** and session detail allow scoped staff to mark
`Present`, `Absent`, `Late`, `Excused` after a scheduled session starts.
`/api/attendance` checks active cohort membership and writes a manual
attendance mark, not a Zoom participant identity, join/leave interval or
provider attendance proof. Do not promote those marks to reward proof.

1. After an authorized actual Zoom session, obtain the approved official
   participant attendance evidence for that exact meeting occurrence through
   the host/authorized report source. Verify immutable occurrence ID, expected
   cohort/session date and time, stable verified participant identity tied to
   the exact current learner/enrollment, join/leave intervals and report
   provenance. Do not infer identity from a display name, registration, link
   or forwarded screenshot; a click or meeting invite alone is not attendance.
   Avoid exporting recordings, complete participant lists or unneeded emails.
2. Reconcile repeated joins and overlapping intervals once, bound duration to
   the exact eligible occurrence, reject contradictory/ambiguous time,
   participant or session mapping. Hold incomplete evidence. No synthetic
   attendance claim or manual Present/Late mark substitutes for provider proof.
3. Before any future award the owner approves versioned Coins policy: eligible
   paid attendance only, exact attendance criterion, reward amount/unit,
   caps, time basis, duplicate handling, refund/dispute/attendance-correction
   response, and authorized ledger procedure. Do not invent thresholds or rates.
   Recheck independently verified current paid allocation, exact approved active
   mapped enrollment/access, actual verified attendance, and current policy;
   free/legacy/revoked/unknown/partial/refunded/disputed cannot qualify as paid.
4. Once a separately reviewed runtime award mechanism exists, enforce one award
   per exact eligible learner/session occurrence under the approved policy with
   stable idempotency key and append-only audit. Retries or policy changes
   must not double-award the same attendance; approved corrections/reversals
   must be new auditable entries rather than edits/deletions. No actual Top
   Coins award, adjustment or policy activation is included in this preview
   rehearsal.

## 9. Handling exception and rollback safely

| Symptom                                                                             | Action / acceptance outcome                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Registry absent, 403, or receiver 503                                               | Verify correct test/approved workspace and owner, immutable binding, distinct configured credential availability. Stop; do not broaden roles, guess ID or use ordinary admin token.                                                                                                                                                                                                |
| Receiver invalid credential 401 / invalid input 400 / conflicting event 409         | Reject, capture minimal status and opaque case ID, reconcile source receipt before an exact approved retry. Never log credential or PII, fabricate missing event, or change event ID to force duplicate.                                                                                                                                                                           |
| Registration deleted before/after delivery, delayed registration replay             | Terminal record not resurrected; hidden from active registry. Hold identity/access actions, preserve audit/tombstone; future compensating revoke follows approved workflow.                                                                                                                                                                                                        |
| Contact absent, duplicate, same-name or restored, or immutable association conflict | Hold case for corroboration/review; no automated match, conflicting reassign, merge or deletion to fix it.                                                                                                                                                                                                                                                                         |
| Wrong enrollment/terms/currency, partial/duplicate/refund/dispute/stale settlement  | Payment review only. Preserve original evidence; no paid grant or Coins, no unauthorized charge/refund.                                                                                                                                                                                                                                                                            |
| Synthetic outbox failure before commit                                              | Atomic rollback, no audit/outbox receipt. Retry same exact fixture command after verifying state.                                                                                                                                                                                                                                                                                  |
| Synthetic outbox commit succeeded, response lost                                    | Query exact local receipt or retry same immutable decision; one pair, `NOT_SENT`. No resend or mark-delivered.                                                                                                                                                                                                                                                                     |
| Revoke, deletion, old replay or out-of-order access command                         | Stop grant; terminal revision/tombstone and fixed binding remain. Restore/reopen prohibited; new admission requires new approved mapping/decision.                                                                                                                                                                                                                                 |
| Zoom participant link exposure or unverified attendance                             | Freeze publication/reward, notify authorized owner/host through approved process, verify scope and approved remediation. Do not transmit host link or raw attendance list.                                                                                                                                                                                                         |
| Backup/restore or rollout regression                                                | Stop changed workflow and keep deployments disabled. Preserve minimal audit, exact commit and verified backup metadata. Rehearse restore in isolated copy; reconcile newer terminal deletion/revocation, registrations, payment/decision/receipt and reward ledger before any separately approved production recovery. Never rollback live data or restore a stale backup blindly. |

A synthetic rehearsal has nothing to roll back in production. For later
activation, stage a reviewed rollout, documented narrow kill switch, owner
sign-off, isolated verified backup/restore and scoped audit/retention plan.
Disable sender/reward publication first if evidence or mapping goes stale;
keep the accounting/legacy flows unchanged unless explicitly approved for a
separate migration. Preserve immutability and investigate; do not manually
rewrite the database to make acceptance green.

## 10. Acceptance before asking for release

Before enabling the private Portal account-reference card, use two fictional
students A and B in an approved isolated authenticated test environment. With
all approved notice/registration conditions satisfied, A sees only A's reference
and B only B's. Check that unauthenticated, mixed-role, deleted or unverified
accounts, a missing/invalid projection and disabled notice cannot disclose a
reference. Verify that owner lookup does not by itself establish the contact
association; the explicit independent corroboration remains mandatory. Record
results separately from branch CI and synthetic cross-repository receipts; these
authenticated acceptance checks are not yet claimed as passed.

In a fresh isolated workspace with no real CRM DB, provider/Zoom/n8n credentials
or production URLs, install pinned dependencies and build only when needed
for the HTTP fixture suites. Run these synthetic checks (Node 24):

```sh
node --test tests/portal-registration-lookup.test.mjs tests/synthetic-paid-allocation.test.mjs tests/synthetic-owner-access-decision.test.mjs tests/synthetic-owner-access-outbox.test.mjs
# For isolated registration/owner HTTP fixtures, build first:
npm run build
node --test tests/portal-registration-registry.test.mjs
```

Record the exact commit/test run and actual results. The full CRM CI workflow
also runs build, isolated application tests and the configured severity
dependency audit. Passing synthetic/local/CI checks does not prove a live
financial, Zoom, Portal or reward integration.

| Gate                            | Expected fixture acceptance                                                                                                                                                                                     |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner permissions and transport | Unset/mismatched owner fails closed; ordinary admin, manager, secretary, instructor denied; exact synthetic registration/review/duplicate/time conflict/deletion behavior.                                      |
| Identity                        | Exact owner-selected existing contact association; stale selection, restored/reused/deleted/merged/duplicate contact rejected; no automatic role/access association.                                            |
| Finance                         | Exact settlement/approved terms/currency/binding and installment arithmetic; partial, double-proof, historical, refund/dispute and stale fixtures denied; all outputs marked not live.                          |
| Decision and persistence        | Explicit distinct paid/free/legacy/revoke; one consecutive stream, fixed binding, unique refs, concurrent retry exactly one record, rollback before commit, same unsent receipt after restart, terminal revoke. |
| Future end-to-end transport     | **Not passed:** approved real identity channel/mapping and provider evidence, scoped authenticated test transport, exact remote acknowledgement and production runtime separation not complete.                 |
| Future Zoom and Coins           | **Not passed:** owner-only gated participant link, verified actual occurrence/participant proof, paid eligibility, owner-approved policy and idempotent award/reversal ledger not complete.                     |

Use an owner case sheet with only appropriate approved opaque references,
reviewer/timestamp, source/evidence references, current accounting and access
decision statuses, command version/local receipt, meeting occurrence and
attendance verdict, reward verdict, outstanding action/exception code and
acceptance sign-off. Keep these records private; use fictional placeholders
in screenshots and public reports. No case is "live ready" on a synthetically
accepted local receipt.

## 11. Owner lookup and remaining UI safety proposal

**Highest immediate safety fix:** add a localized inline hint to the existing
cohort and session room inputs in `src/forms.tsx` (group create/edit and
session create/edit, including recurring sessions), and clarify the existing
Client space description in `src/growth.tsx`. Example text:
"The legacy Client space can expose these room links to its holders. Do not
enter restricted cohort Zoom links or host links here." Add French and Arabic
translations to `src/french.ts` and `src/i18n.ts`, preserving existing room
field values, appointment/legacy behavior, permissions and API contracts. This
is a warning only, not a security control or activation. Test English/French/
Arabic, RTL, keyboard access, mobile and old room-value submission. It reduces
the concrete risk of accidentally publishing a restricted link through the
currently available legacy client-space route without changing real data.

**Owner reconciliation lookup (implemented in this preview patch):** the
existing owner registry still has its default pending-first bounded list, but
supports an exact `learner_id` lookup through the same owner-guarded/no-store
read endpoint. A compact localized search and clear control on the current
list finds known opaque references beyond the first 100. There is no name/email
search, new data, new role, public endpoint or identity disclosure. An unknown
or deleted reference returns an empty list; malformed, extra or repeated
parameters fail. Pending count remains global. This improves finding a
known opaque reference; the production identity-corroboration process is
still a separate missing gate.
