-- Preserve the legacy intake contract/fingerprint while storing the website v2
-- fields on the inquiry, never as contact-level marketing consent.
ALTER TABLE incoming_inquiries ADD COLUMN contract_version INTEGER NOT NULL DEFAULT 1
  CHECK(contract_version IN (1, 2));
ALTER TABLE incoming_inquiries ADD COLUMN consent_scope TEXT NOT NULL DEFAULT ''
  CHECK(consent_scope IN ('', 'ENQUIRY_REPLY_ONLY'));
ALTER TABLE incoming_inquiries ADD COLUMN preferred_contact TEXT NOT NULL DEFAULT ''
  CHECK(preferred_contact IN ('', 'EMAIL', 'PHONE', 'WHATSAPP'));
ALTER TABLE incoming_inquiries ADD COLUMN programme_slug TEXT NOT NULL DEFAULT '';
ALTER TABLE incoming_inquiries ADD COLUMN waitlist_role TEXT NOT NULL DEFAULT ''
  CHECK(waitlist_role IN ('', 'PSYCHOLOGIST', 'PRACTITIONER'));
ALTER TABLE incoming_inquiries ADD COLUMN delivery_preference TEXT NOT NULL DEFAULT ''
  CHECK(delivery_preference IN ('', 'IN_PERSON', 'ONLINE', 'FLEXIBLE', 'NOT_SURE'));
