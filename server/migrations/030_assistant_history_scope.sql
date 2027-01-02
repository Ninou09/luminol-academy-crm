-- Bind ordinary assistant transcripts to a staff authorization generation.
-- Keep unclassified legacy messages in the existing retention lifecycle, but
-- never assume they were written under today's rights.
ALTER TABLE users ADD COLUMN assistant_scope_epoch INTEGER NOT NULL DEFAULT 0;
ALTER TABLE assistant_messages ADD COLUMN scope_key TEXT NOT NULL DEFAULT '';
CREATE INDEX assistant_messages_scope ON assistant_messages(user_id,scope_key,id);

CREATE TRIGGER assistant_staff_scope_changed
AFTER UPDATE OF role,rights,active,email ON users
WHEN OLD.role IS NOT NEW.role OR OLD.rights IS NOT NEW.rights
  OR OLD.active IS NOT NEW.active OR OLD.email IS NOT NEW.email
BEGIN
  UPDATE users SET assistant_scope_epoch=assistant_scope_epoch+1 WHERE id=NEW.id;
END;

-- Instructors lose access when an assigned consultation/group/student is
-- moved away or deleted. New assignments alone do not erase useful history.
CREATE TRIGGER assistant_appointment_scope_changed
AFTER UPDATE OF staff_id,contact_id ON appointments
WHEN OLD.staff_id IS NOT NEW.staff_id OR OLD.contact_id IS NOT NEW.contact_id
BEGIN
  UPDATE users SET assistant_scope_epoch=assistant_scope_epoch+1
  WHERE id=OLD.staff_id AND role='instructor';
END;
CREATE TRIGGER assistant_appointment_scope_deleted
AFTER DELETE ON appointments
BEGIN
  UPDATE users SET assistant_scope_epoch=assistant_scope_epoch+1
  WHERE id=OLD.staff_id AND role='instructor';
END;
CREATE TRIGGER assistant_cohort_scope_changed
AFTER UPDATE OF instructor_id ON cohorts
WHEN OLD.instructor_id IS NOT NEW.instructor_id
BEGIN
  UPDATE users SET assistant_scope_epoch=assistant_scope_epoch+1
  WHERE id=OLD.instructor_id AND role='instructor';
END;
CREATE TRIGGER assistant_cohort_scope_deleted
AFTER DELETE ON cohorts
BEGIN
  UPDATE users SET assistant_scope_epoch=assistant_scope_epoch+1
  WHERE id=OLD.instructor_id AND role='instructor';
END;
CREATE TRIGGER assistant_enrollment_scope_changed
AFTER UPDATE OF contact_id,cohort_id,status ON enrollments
WHEN OLD.contact_id IS NOT NEW.contact_id OR OLD.cohort_id IS NOT NEW.cohort_id
  OR (OLD.status IS NOT NEW.status AND NEW.status='Transferred')
BEGIN
  UPDATE users SET assistant_scope_epoch=assistant_scope_epoch+1
  WHERE id=(SELECT instructor_id FROM cohorts WHERE id=OLD.cohort_id)
    AND role='instructor';
END;
CREATE TRIGGER assistant_enrollment_scope_deleted
AFTER DELETE ON enrollments
BEGIN
  UPDATE users SET assistant_scope_epoch=assistant_scope_epoch+1
  WHERE id=(SELECT instructor_id FROM cohorts WHERE id=OLD.cohort_id)
    AND role='instructor';
END;
