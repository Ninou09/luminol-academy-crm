# Public pre-consultation questionnaires

The link is a private bearer credential, not an account login. Create a fresh
link only for the earliest upcoming pending/scheduled Consultation or Psychology
consultation with an active assigned staff member. It is bound to the exact
appointment, contact, and staff member at issuance. It expires at the appointment
start or seven days after creation, whichever is first. Cancellation,
reassignment, staff deactivation or contact merge permanently invalidates it;
deleting the appointment leaves the link invalid. No fallback to an unrelated
administrator. A contact deletion removes its bearer links rather than keeping
them in recoverable trash.

The current workspace authorization still allows the assigned specialist and
authorized administrators to read the questionnaire. The wording on public and
staff pages reflects that existing rule; this change does not approve any legal
basis, operational access policy, or retention period for sensitive answers.

The public endpoints are no-store, check the exact assignment before revealing
identity/questions or saving, and reject a second submission atomically. An
already-recorded response carries no name or questionnaire. A browser receiving
an unconfirmed save clears private input and asks the client to contact the
academy instead of retrying automatically. Private answers are never written to
browser storage by this page.

## Deployment and rollback gate (not executed)

Migration 024 adds nullable references and invalidation triggers. It does not
backfill old links; every old unbound link now needs a fresh invitation. Before
publishing, obtain owner sign-off on the disruption, seven-day credential
lifetime, specialist/admin access and legal retention policy. Verify backup and
restore using synthetic records, communicate the new-link requirement and test
the exact assembled release in a seeded non-production environment. Do not
restore an old application version that bypasses these checks while old bearer
links still exist; rehearse a safe rollback that preserves the boundary. Do not
send real questionnaires during testing.
