# Website intake v2 compatibility

Proposed receiver implementation against standalone CRM main
`b681da30ca3c8875e35f8c654ec9fc94f1c19130`.
The corresponding Academy producer is
`packages/database/src/crm-intake-outbox.ts` at
`b37661b090c5a4b36705075e3183a3cdd6e1ed6e`.

## Contract and staff review

- Existing `POST /api/integrations/n8n/inquiries` and bearer authentication
  remain unchanged. V1 payloads retain the old fingerprint and receipt shape.
  Explicit v2-only fields cannot be silently processed as v1.
- V2 requires the version, exact reply-only consent scope, preferred contact,
  supported language and source, selected contact channel, bounded programme
  fields and a valid UTC timestamp. Waitlists also require their role, format,
  programme and phone. Unknown fields are rejected, including free text,
  marketing data, medical details and arbitrary metadata.
- Each source ID creates one incoming inquiry and one assigned task
  transactionally. A replay returns the same IDs and v2 receipt version; a
  conflicting payload, version, or missing original task is a 409.
- A v2 inquiry remains individually reviewable. The inbox displays its
  language, preferred reply channel, programme and applicable waitlist metadata.
  Bulk import and automatic workbook phone reconciliation do not accept v2.
  One existing matching contact requires a deliberate staff selection; ambiguous
  matches remain blocked until resolved. No contact is linked by sign-up or
  solely by phone or email matching.
- New contacts created from v2 have no general marketing permission. Existing
  contact details and general marketing consent are unchanged. The original
  reply-only authorization lives on the incoming inquiry and the follow-up task
  identifies the enquiry and requested channel. The patch sends no replies.
  Existing general-consent WhatsApp/marketing guards are not relaxed; a scoped
  enquiry-reply action would need a separate approved implementation.

## Local verification

From the full CRM checkout, run `node --test tests/n8n-v2-contract.test.mjs`.
The tests use Node's native SQLite in memory and invoke actual route handlers
without any HTTP listener or real client records. They exercise v1
compatibility, v2 persistence/replay/conflict, strict validation, language and
contact preference, staff review, no marketing opt-in, bulk/workbook exclusion,
and migration compatibility. Run the existing full CRM tests and production
build once the locked application dependencies are available.

## Release gate (not performed by this patch)

1. Verify the intended CRM deployment, authorized repository access, database
   backup/restore and a staging workspace isolated from real client data.
2. Apply migration 019 in staging, review configured automation/webhooks and
   ensure no outbound communication is triggered during synthetic testing.
3. Exercise the real HTTPS endpoint using synthetic EN/FR/AR enquiries,
   repeat/changed payloads, network interruption, and the staff review workflow.
   Verify one inbox entry and one review task with a positive v2 receipt.
4. Verify the old n8n path continues without duplicate routing and resolve
   competing senders before enabling the Academy capture/delivery flags.
5. Apply the migration and activate verified worker/capture only after explicit
   operational approval; preserve existing production records. Do not treat
   local test results as live hosting, credentials, migration or worker proof.

Clerk identity linking, portal read projections, Zoom, payments, feedback and
durable CRM-to-portal synchronization are separate tasks. This change does
not add those integrations or change any production settings.

## Student portal request status (read only)

The optional status endpoint is separate from the intake endpoint. It requires
a distinct server-only PORTAL_ENQUIRY_STATUS_TOKEN, not the existing intake
credential. It accepts a portal v2 external ID and the exact durable intake
receipt ID; a matching legacy or nonconsented row is never eligible. Returns
only the matching identifiers and NEW, IN_REVIEW or CLOSED. The endpoint does
not modify CRM records or grant student access. No key is created by this change.

Run `node --test tests/portal-enquiry-status.test.mjs` to verify the isolated
SQLite route handler. Enable and verify the actual service only after the
separate portal and CRM preview environments are confirmed.

The isolated HTTP boundary test (`node --test tests/portal-http-boundary.test.mjs` after `npm run build`) starts the actual CRM Express server on an ephemeral loopback port with an in-memory SQLite workspace and generated test-only credentials. It verifies separate service credentials, replay/conflict, actual HTTP no-store status, staff session authorization, cross-origin rejection and logout. It never uses hosted data or provider keys.

## Owner-only verified registration registry (local foundation)

The preview includes a distinct registration receiver, disabled until an explicitly
verified immutable active CRM Director ID is configured as `CRM_OWNER_USER_ID` and
an independent server-only `PORTAL_REGISTRATION_TOKEN` is configured. The first
valid explicit binding is persisted and cannot be changed through the CRM. Removing
or changing configuration fails closed; owner transfer/recovery is a separate
approved operation. No automatic first-admin designation, contact association,
learner role elevation, enrollment or external communications occur.

`POST /api/integrations/portal/registrations` accepts exactly six fields:
`contract_version: 1`, `external_id: "website:registration:<learner_id>"`,
`learner_id` (opaque website Prisma CUID), `event: "VERIFIED_STUDENT_REGISTERED"`,
`verified_at` (canonical UTC ISO timestamp), and `scope: "ACCOUNT_ADMINISTRATION_ONLY"`.
For deletion use `event: "VERIFIED_STUDENT_DELETED"` and
`external_id: "website:registration-deleted:<learner_id>"`. Duplicate identical
operations return the same learner record with its current lifecycle state; changed timestamps conflict.
Deletion is terminal, even when delivered before registration. No names, emails,
phone numbers, Clerk IDs, clinical information or other fields are accepted.
The authenticated owner-only list and review endpoints are
`GET /api/owner/student-registrations` and
`POST /api/owner/student-registrations/:learnerId/review` (empty JSON object).
The owner list includes the Boolean `intake_configured`, computed from the
same current active-owner and distinct credential configuration gate as
registration intake. This is only local receiver configuration readiness;
it does not prove that the Portal sender is enabled, connected, or has
delivered data. No credential value or detailed configuration failure is
returned. The review endpoint marks review, not access. Ordinary Directors, Administrators,
secretaries and instructors cannot enumerate or review the registry. Workspace
backup/reset and owner-account mutations are protected once bound.

Synthetic local tests only. Do not configure production credentials or enable a
sender until the account-data boundary, owner identity, isolated preview database,
backup/restore and end-to-end authorization are expressly verified and approved.
Actual access assignment, safe participant-only Zoom links and reward rules
(verified paid enrollment plus verified attended Zoom session) need separate
portal-side controls and evidence. No purchases, coins, links or actual learner
access are granted by this receiver.

### Explicit owner association (CRM-local only)

CRM `contacts.id` is a reusable integer, not a durable external identity. The
additive migration 021 creates an opaque `crm-contact-<32 lowercase hexadecimal
characters>` identity only when the verified owner prepares a selection. The
identity is permanently anchored to the selected live CRM record, with its
original numeric ID and creation instant; it cannot be reassigned. There is no
email/name lookup or automatic association, no separate student enrollment,
and no personal data transfer to the portal.

1. Review the active verified registration using the existing owner-only action.
2. Select the existing contact in the CRM owner interface. `POST
/api/owner/student-registrations/:learnerId/prepare-association` accepts exactly
   `{contact_id, contact_created_at}` and returns only the opaque learner/contact
   references, current numeric contact ID and creation instant. An unreviewed,
   removed, changed or previously associated record cannot be prepared.
3. Visually confirm the selected registration and contact. `POST
/api/owner/student-registrations/:learnerId/associate` accepts exactly
   `{contact_id, contact_reference, confirm: true}`. The owner action writes an
   append-only association audit with actor and time. The same confirmation is
   idempotent; another association to either identity is rejected.

No ordinary Director/Administrator/secretary/instructor, service credential or
public route can read or mutate associations. A linked contact cannot be merged;
only the verified owner may delete it. Deletion detaches its immutable contact
reference without changing or removing the audit. Restoring a previously linked
contact does not reactivate it or enable linking to another learner. A prepared
but unassociated merge invalidates both prior references. Portal deletion remains
terminal and removes the operational association from the active registry, not
the audit. Association is not a permission grant, paid enrollment, or Zoom/reward
authorization. There is no cross-system sender in this change. A deliberate future
owner reconciliation/recovery flow, retention policy and separately approved
portal integration are required before actual deployment/real identity use.
