-- Short-lived, opaque replay protection. Never store raw request keys, body,
-- or a response snapshot with personal data. Deletion leaves a tombstone until expiry.
CREATE TABLE public_booking_receipts (
  key_hash TEXT PRIMARY KEY NOT NULL CHECK(length(key_hash)=64),
  request_hash TEXT NOT NULL CHECK(length(request_hash)=64),
  receipt_hash TEXT NOT NULL CHECK(length(receipt_hash)=64),
  appointment_id INTEGER REFERENCES appointments(id) ON DELETE SET NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX public_booking_receipts_expiry ON public_booking_receipts(expires_at);
