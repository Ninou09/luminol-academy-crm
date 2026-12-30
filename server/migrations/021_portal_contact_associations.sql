-- Contacts use reusable integer IDs. Give a selected record an independent,
-- opaque identity that cannot be moved to another contact or resurrected.
CREATE TABLE crm_portal_contact_references (
  contact_reference TEXT PRIMARY KEY NOT NULL CHECK(length(contact_reference)=44 AND substr(contact_reference,1,12)='crm-contact-' AND substr(contact_reference,13) NOT GLOB '*[^0-9a-f]*'),
  contact_id INTEGER UNIQUE REFERENCES contacts(id) ON DELETE SET NULL,
  original_contact_id INTEGER NOT NULL,
  contact_created_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  CHECK(contact_id IS NULL OR contact_id=original_contact_id)
);
CREATE TRIGGER crm_portal_contact_reference_immutable BEFORE UPDATE ON crm_portal_contact_references
WHEN NEW.contact_reference IS NOT OLD.contact_reference OR NEW.original_contact_id IS NOT OLD.original_contact_id OR NEW.contact_created_at IS NOT OLD.contact_created_at OR NEW.created_at IS NOT OLD.created_at OR NEW.created_by IS NOT OLD.created_by OR NOT (OLD.contact_id IS NOT NULL AND NEW.contact_id IS NULL)
BEGIN
  SELECT RAISE(ABORT, 'The contact reference cannot be changed or reassigned');
END;
CREATE TRIGGER crm_portal_contact_reference_no_delete BEFORE DELETE ON crm_portal_contact_references BEGIN
  SELECT RAISE(ABORT, 'The contact reference is immutable');
END;
-- The association itself is the append-only audit. It is not access permission,
-- enrollment, a payment record, or an instruction to another system.
CREATE TABLE portal_student_contact_associations (
  learner_id TEXT PRIMARY KEY NOT NULL REFERENCES portal_student_registrations(learner_id) ON DELETE RESTRICT,
  contact_reference TEXT NOT NULL UNIQUE REFERENCES crm_portal_contact_references(contact_reference) ON DELETE RESTRICT,
  associated_at TEXT NOT NULL,
  associated_by INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT
);
CREATE TRIGGER portal_student_contact_association_no_update BEFORE UPDATE ON portal_student_contact_associations BEGIN
  SELECT RAISE(ABORT, 'The student association is immutable');
END;
CREATE TRIGGER portal_student_contact_association_no_delete BEFORE DELETE ON portal_student_contact_associations BEGIN
  SELECT RAISE(ABORT, 'The student association is immutable');
END;
