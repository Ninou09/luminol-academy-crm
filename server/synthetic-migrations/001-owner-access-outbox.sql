-- Dedicated synthetic fixture database only. Never scanned by server/db.mjs.
CREATE TABLE synthetic_owner_outbox_meta (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  scope TEXT NOT NULL CHECK(scope='SYNTHETIC_ONLY'),
  schema_version INTEGER NOT NULL CHECK(schema_version=1)
) STRICT;
INSERT INTO synthetic_owner_outbox_meta VALUES (1,'SYNTHETIC_ONLY',1);

CREATE TABLE synthetic_owner_access_audit (
  ordinal INTEGER PRIMARY KEY CHECK(ordinal>0),
  command_id TEXT NOT NULL UNIQUE REFERENCES synthetic_owner_access_outbox(command_id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
  owner_decision_ref TEXT NOT NULL UNIQUE,
  evidence_ref TEXT UNIQUE,
  learner_id TEXT NOT NULL,
  enrollment_ref TEXT NOT NULL,
  course_ref TEXT NOT NULL,
  cohort_ref TEXT NOT NULL,
  decision TEXT NOT NULL CHECK(decision IN ('GRANT_PAID','GRANT_FREE','GRANT_LEGACY','REVOKE')),
  version INTEGER NOT NULL CHECK(version BETWEEN 1 AND 9007199254740991),
  decided_at TEXT NOT NULL,
  audit_json TEXT NOT NULL CHECK(json_valid(audit_json)),
  audit_sha256 TEXT NOT NULL CHECK(length(audit_sha256)=64 AND audit_sha256 NOT GLOB '*[^0-9a-f]*'),
  UNIQUE(enrollment_ref,version),
  CHECK((decision='GRANT_PAID')=(evidence_ref IS NOT NULL)),
  CHECK(json_extract(audit_json,'$.scope') IS 'SYNTHETIC_ONLY'),
  CHECK(json_extract(audit_json,'$.provenance') IS 'synthetic'),
  CHECK(json_extract(audit_json,'$.command.contract_version') IS 1),
  CHECK(json_extract(audit_json,'$.command.scope') IS 'ACCOUNT_ADMINISTRATION_ONLY'),
  CHECK(json_extract(audit_json,'$.command.command_id') IS command_id),
  CHECK(json_extract(audit_json,'$.command.owner_decision_ref') IS owner_decision_ref),
  CHECK(json_extract(audit_json,'$.command.evidence_ref') IS evidence_ref),
  CHECK(json_extract(audit_json,'$.command.learner_id') IS learner_id),
  CHECK(json_extract(audit_json,'$.command.enrollment_ref') IS enrollment_ref),
  CHECK(json_extract(audit_json,'$.command.course_ref') IS course_ref),
  CHECK(json_extract(audit_json,'$.command.cohort_ref') IS cohort_ref),
  CHECK(json_extract(audit_json,'$.command.decision') IS decision),
  CHECK(json_extract(audit_json,'$.command.version') IS version),
  CHECK(json_extract(audit_json,'$.command.decided_at') IS decided_at)
) STRICT;

CREATE TABLE synthetic_owner_access_outbox (
  command_id TEXT PRIMARY KEY REFERENCES synthetic_owner_access_audit(command_id) ON DELETE RESTRICT,
  scope TEXT NOT NULL CHECK(scope='SYNTHETIC_ONLY'),
  payload_json TEXT NOT NULL CHECK(json_valid(payload_json)),
  payload_sha256 TEXT NOT NULL CHECK(length(payload_sha256)=64 AND payload_sha256 NOT GLOB '*[^0-9a-f]*'),
  receipt_id TEXT NOT NULL UNIQUE CHECK(receipt_id='synthetic:owner-access-outbox:' || substr(command_id,length('crm:access-decision:')+1)),
  enqueued_at TEXT NOT NULL,
  delivery_state TEXT NOT NULL CHECK(delivery_state='NOT_SENT'),
  CHECK(json_extract(payload_json,'$.command_id') IS command_id),
  CHECK(json_extract(payload_json,'$.contract_version') IS 1),
  CHECK(json_extract(payload_json,'$.scope') IS 'ACCOUNT_ADMINISTRATION_ONLY')
) STRICT;

CREATE TRIGGER synthetic_owner_access_audit_append BEFORE INSERT ON synthetic_owner_access_audit
WHEN NEW.ordinal <> COALESCE((SELECT MAX(ordinal)+1 FROM synthetic_owner_access_audit),1)
  OR NEW.version <> COALESCE((SELECT MAX(version)+1 FROM synthetic_owner_access_audit WHERE enrollment_ref=NEW.enrollment_ref),1)
  OR EXISTS (
    SELECT 1 FROM synthetic_owner_access_audit
    WHERE enrollment_ref=NEW.enrollment_ref AND (
      learner_id<>NEW.learner_id OR course_ref<>NEW.course_ref OR cohort_ref<>NEW.cohort_ref
      OR decision='REVOKE' OR decided_at>NEW.decided_at
    )
  )
BEGIN
  SELECT RAISE(ABORT,'Invalid synthetic owner decision stream');
END;

CREATE TRIGGER synthetic_owner_access_outbox_matches_audit BEFORE INSERT ON synthetic_owner_access_outbox
WHEN NOT EXISTS (
  SELECT 1 FROM synthetic_owner_access_audit
  WHERE command_id=NEW.command_id AND json_extract(audit_json,'$.command') IS NEW.payload_json
    AND decided_at<=NEW.enqueued_at
)
BEGIN
  SELECT RAISE(ABORT,'Synthetic outbox must match immutable decision');
END;

CREATE TRIGGER synthetic_owner_outbox_meta_no_update BEFORE UPDATE ON synthetic_owner_outbox_meta BEGIN
  SELECT RAISE(ABORT,'Immutable synthetic outbox metadata');
END;
CREATE TRIGGER synthetic_owner_outbox_meta_no_delete BEFORE DELETE ON synthetic_owner_outbox_meta BEGIN
  SELECT RAISE(ABORT,'Immutable synthetic outbox metadata');
END;
CREATE TRIGGER synthetic_owner_access_audit_no_update BEFORE UPDATE ON synthetic_owner_access_audit BEGIN
  SELECT RAISE(ABORT,'Immutable synthetic owner decision');
END;
CREATE TRIGGER synthetic_owner_access_audit_no_delete BEFORE DELETE ON synthetic_owner_access_audit BEGIN
  SELECT RAISE(ABORT,'Immutable synthetic owner decision');
END;
CREATE TRIGGER synthetic_owner_access_outbox_no_update BEFORE UPDATE ON synthetic_owner_access_outbox BEGIN
  SELECT RAISE(ABORT,'Immutable unsent synthetic outbox');
END;
CREATE TRIGGER synthetic_owner_access_outbox_no_delete BEFORE DELETE ON synthetic_owner_access_outbox BEGIN
  SELECT RAISE(ABORT,'Immutable unsent synthetic outbox');
END;
