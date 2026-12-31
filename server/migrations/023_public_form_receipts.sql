-- Opaque, short-lived submission replay protection. Foreign-key deletions leave
-- tombstones until expiry; never duplicate personal answers or raw request keys.
CREATE TABLE public_form_receipts (
  key_hash TEXT PRIMARY KEY NOT NULL CHECK(length(key_hash)=64),
  request_hash TEXT NOT NULL CHECK(length(request_hash)=64),
  receipt_hash TEXT NOT NULL CHECK(length(receipt_hash)=64),
  form_id INTEGER REFERENCES forms(id) ON DELETE SET NULL,
  contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
  opportunity_id INTEGER REFERENCES opportunities(id) ON DELETE SET NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX public_form_receipts_expiry ON public_form_receipts(expires_at);
