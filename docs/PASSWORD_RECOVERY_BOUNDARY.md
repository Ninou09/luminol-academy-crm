# Password recovery delivery and acknowledgment

Credential-bearing links use an explicitly configured canonical HTTPS
`PUBLIC_URL` origin, without path, credentials, query, or fragment. Incoming
request authority headers are not used to construct reset links. Existing local
Host rejection remains unchanged. If mail delivery is not configured, dry run is
set outside isolated tests, or the origin is invalid, the public request
returns the same neutral response without creating a live recovery token.

The explicit non-hosted `NODE_ENV=test`, `MAIL_DRY_RUN=1` test fixture may
capture synthetic messages for regression testing. Do not enable this mode
with real user records. A provider refusal revokes the attempted token while
retaining its existing rate-limit record; the response remains generic.

The reset page requires an explicit positive receipt, guards synchronous
duplicate submits, clears passwords after a terminal result, and offers a
sign-in path if the result cannot be confirmed. It never writes passwords to
browser storage. Existing server-side token expiry, single use, password
hashing, and session revocation remain unchanged.

## Before deployment (not executed)

Verify the actual canonical CRM HTTPS origin and configured authorized mail
provider from private environment configuration; do not infer them from
request headers or publish provider keys. Confirm mail delivery using a seeded
non-production test account only. Review whether any old `last_mail` database
entry contains sensitive recovery text and how to securely remove it and
invalidate stale tokens under the approved retention/operations policy. No
production credential read, recovery request, external provider call or
configuration change is part of this package.
