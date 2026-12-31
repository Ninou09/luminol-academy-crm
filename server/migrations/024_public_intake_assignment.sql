-- Existing unbound links are deliberately invalid: issue a new link for an
-- explicitly assigned future consultation; no backfill may infer a recipient.
ALTER TABLE intake_links ADD COLUMN appointment_id INTEGER REFERENCES appointments(id) ON DELETE SET NULL;
ALTER TABLE intake_links ADD COLUMN staff_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE intake_links ADD COLUMN original_contact_id INTEGER;
CREATE INDEX intake_links_appointment ON intake_links(appointment_id);
CREATE INDEX intake_links_staff ON intake_links(staff_id);

-- A changed recipient or canceled consultation permanently invalidates the
-- old bearer link, even if the appointment is subsequently restored.
CREATE TRIGGER intake_link_appointment_changed
AFTER UPDATE ON appointments
WHEN NEW.contact_id IS NOT OLD.contact_id OR NEW.staff_id IS NOT OLD.staff_id
  OR NEW.kind IS NOT OLD.kind OR NEW.status NOT IN ('Pending','Scheduled')
BEGIN
  UPDATE intake_links SET appointment_id=NULL WHERE appointment_id=OLD.id;
END;

CREATE TRIGGER intake_link_staff_deactivated
AFTER UPDATE OF active ON users
WHEN NEW.active <> 1
BEGIN
  UPDATE intake_links SET staff_id=NULL WHERE staff_id=OLD.id;
END;

-- The existing contact merge machinery updates foreign keys. Never let it
-- retarget a previously-issued private questionnaire to a different person.
CREATE TRIGGER intake_link_contact_changed
AFTER UPDATE OF contact_id ON intake_links
WHEN NEW.contact_id IS NOT OLD.contact_id
BEGIN
  UPDATE intake_links SET appointment_id=NULL WHERE id=NEW.id;
END;
