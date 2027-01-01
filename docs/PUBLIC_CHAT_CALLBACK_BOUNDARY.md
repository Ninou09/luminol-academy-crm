# Public chat callback privacy and reliable intake

The public website chat is not an authenticated client identity. Entering a
phone number does not prove that the visitor owns an existing CRM contact.
A callback now creates a pending v2 website inquiry and one unlinked review
task, with reply-only consent and a canonical phone number. The existing
staff review workflow can explicitly confirm a candidate contact; new
contact marketing consent is not inferred. No chat transcript is stored or
forwarded as part of this callback, including when a legacy browser supplies
a transcript field. Existing historical records are not modified.

The callback requires a current server-issued chat session (one-hour validity
from creation) and explicit consent. One opaque session-derived external
reference and a canonical fingerprint make an identical retry return the
same internally verified intake/task receipt. The public response exposes only
the existing opaque session token, a reply and explicit `done: true, saved: true`;
internal intake/task identifiers remain available only to authorized staff.
Changed data, a legacy session that already attached
a contact, or a missing original task fail closed; no automatic second write.
The public chat browser retains an unconfirmed question or frozen callback
draft only in memory, does not report success until the exact response
contract is confirmed, and only sends name, phone, consent, language and
session token for the callback. No provider calls are introduced.

**Before release:** confirm the operational review workflow (callbacks now
appear in pending website inquiries, not automatically in a client's private
conversation), the reply-only consent text and actual data retention policy,
the one-hour session lifetime, and handling of existing previously recorded
chat transcripts. Do not copy real transcripts into testing or logs. No new
production migration, role grants, provider connection, pricing or messaging
is part of this source-only package.
