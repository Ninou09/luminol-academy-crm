-- Explicit, immutable account binding. Never designate the first admin by default.
CREATE TABLE portal_registry_owner (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE RESTRICT,
  bound_at TEXT NOT NULL
);
CREATE TRIGGER portal_registry_owner_no_update BEFORE UPDATE ON portal_registry_owner BEGIN
  SELECT RAISE(ABORT, 'The portal registry owner binding is immutable');
END;
CREATE TRIGGER portal_registry_owner_no_delete BEFORE DELETE ON portal_registry_owner BEGIN
  SELECT RAISE(ABORT, 'The portal registry owner binding is immutable');
END;
-- Only an opaque website learner ID and lifecycle timestamps. No contact link,
-- Clerk ID, name, email, phone, clinical data, grant, or payment status.
CREATE TABLE portal_student_registrations (
  learner_id TEXT PRIMARY KEY,
  registered_at TEXT,
  deleted_at TEXT,
  reviewed_at TEXT,
  reviewed_by INTEGER REFERENCES users(id) ON DELETE RESTRICT,
  CHECK(registered_at IS NOT NULL OR deleted_at IS NOT NULL),
  CHECK((reviewed_at IS NULL) = (reviewed_by IS NULL))
);
