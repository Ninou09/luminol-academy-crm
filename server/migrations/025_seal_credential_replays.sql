-- Keep the idempotency key and fingerprint, so an old retry cannot mint a
-- second credential. Remove only recognized credential-bearing response bodies.
-- Historical backups and underlying durable credential stores require their
-- own recovery/rotation review; this is not a wholesale data deletion.
PRAGMA secure_delete=ON;
UPDATE idempotency
SET response='{"credentialAlreadyIssued":true}'
WHERE CASE WHEN json_valid(response) THEN (
  json_type(response,'$.token')='text'
  OR json_type(response,'$.secret')='text'
  OR (json_type(response,'$.uri')='text' AND substr(json_extract(response,'$.uri'),1,10)='otpauth://')
  OR (json_type(response,'$.key')='text' AND substr(json_extract(response,'$.key'),1,4)='lum_')
  OR (json_type(response,'$.path')='text' AND substr(json_extract(response,'$.path'),1,21)='/api/public/calendar/')
) ELSE 0 END;
