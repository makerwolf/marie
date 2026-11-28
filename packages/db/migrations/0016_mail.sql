-- 0016 mail: sending issued documents by e-mail.
--
--   * mail_settings: the outgoing mail server of an organization, one current row (changed in place). The password is stored
--     sealed by the application (AES-256-GCM, see the secret box of the server); the database only checks that what is
--     stored has the layout of a sealed value, so a plain password cannot be written by mistake. Encryption without
--     verification is only allowed for a mail server on this machine;
--   * document_delivery: one row for every e-mail sent with an issued document (to, cc, subject, text, the attached file,
--     the Message-ID, who and when). Append-only: never changed or deleted. It names a revision that exists and the PDF of
--     exactly that revision, and a document that is not a draft or a reopened invoice.
--     The matching file access log entry (kind `send`) is written by the application in the same transaction: a sent
--     file counts as having left MARIE (document_file_left, 0013).

CREATE TABLE mail_settings (
  organization_id uuid        PRIMARY KEY REFERENCES organization (id),
  host            text        NOT NULL CHECK (length(btrim(host)) > 0),
  port            integer     NOT NULL CHECK (port BETWEEN 1 AND 65535),
  security        text        NOT NULL CHECK (security IN ('tls', 'starttls', 'none')),
  username        text,
  -- 0x01 | key id (4) | nonce (12) | ciphertext | tag (16): the layout of a sealed value
  password_sealed bytea       CHECK (password_sealed IS NULL OR (length(password_sealed) >= 34 AND get_byte(password_sealed, 0) = 1)),
  from_name       text        NOT NULL CHECK (length(btrim(from_name)) > 0),
  from_address    text        NOT NULL CHECK (from_address LIKE '%_@_%'),
  reply_to        text,
  bcc_self        boolean     NOT NULL DEFAULT false,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by_actor_type text  NOT NULL DEFAULT app_actor_type(),
  updated_by_actor_id   text  NOT NULL DEFAULT app_actor_id(),
  CONSTRAINT mail_settings_no_plain_text CHECK (security <> 'none' OR host IN ('localhost', '127.0.0.1'))
);

CREATE TABLE document_delivery (
  id                 uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id    uuid        NOT NULL REFERENCES organization (id),
  document_id        uuid        NOT NULL,
  revision           integer     NOT NULL,
  to_addresses       jsonb       NOT NULL CHECK (jsonb_typeof(to_addresses) = 'array' AND jsonb_array_length(to_addresses) BETWEEN 1 AND 10),
  cc_addresses       jsonb       NOT NULL CHECK (jsonb_typeof(cc_addresses) = 'array' AND jsonb_array_length(cc_addresses) <= 10),
  subject            text        NOT NULL,
  body               text        NOT NULL,
  attachment_file_id uuid        NOT NULL,
  message_id         text        NOT NULL,
  sent_at            timestamptz NOT NULL DEFAULT now(),
  sent_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  sent_by_actor_id   text        NOT NULL DEFAULT app_actor_id(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, document_id) REFERENCES document (organization_id, id),
  FOREIGN KEY (organization_id, document_id, revision) REFERENCES document_revision (organization_id, document_id, revision),
  FOREIGN KEY (organization_id, attachment_file_id) REFERENCES file (organization_id, id)
);
CREATE INDEX document_delivery_by_document ON document_delivery (organization_id, document_id, id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['mail_settings', 'document_delivery'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- guards
-- ---------------------------------------------------------------------------------------------------------------

CREATE TRIGGER mail_settings_truncate BEFORE TRUNCATE ON mail_settings FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();
CREATE TRIGGER document_delivery_truncate BEFORE TRUNCATE ON document_delivery FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();

-- The mail settings are changed in place but never deleted; the row stamps who changed it last.
CREATE FUNCTION mail_settings_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'marie:settings_kept: the mail settings are never deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.organization_id <> OLD.organization_id THEN
    RAISE EXCEPTION 'marie:settings_kept: the organization of the mail settings cannot change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  NEW.updated_at := now();
  NEW.updated_by_actor_type := app_actor_type();
  NEW.updated_by_actor_id := app_actor_id();
  IF NEW.updated_by_actor_type IS NULL OR NEW.updated_by_actor_id IS NULL THEN
    RAISE EXCEPTION 'marie:actor_missing: changing the mail settings needs app.actor_type and app.actor_id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER mail_settings_guard BEFORE INSERT OR UPDATE OR DELETE ON mail_settings
  FOR EACH ROW EXECUTE FUNCTION mail_settings_guard();

-- A delivery is written once and kept. It belongs to a sent document: not a draft, not a reopened invoice, and the file is
-- the PDF of the revision it names. The time and the actor are the database's.
CREATE FUNCTION document_delivery_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  doc document%ROWTYPE;
  rev document_revision%ROWTYPE;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'marie:document_kept: a delivery record is never changed or deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT * INTO doc FROM document WHERE organization_id = NEW.organization_id AND id = NEW.document_id;
  IF NOT FOUND OR doc.status IN ('draft', 'reopened') THEN
    RAISE EXCEPTION 'marie:document_transition: only an issued document can be sent (a draft and a reopened invoice cannot)' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT * INTO rev FROM document_revision r WHERE r.organization_id = NEW.organization_id AND r.document_id = NEW.document_id AND r.revision = NEW.revision;
  IF NOT FOUND OR rev.rendered_pdf_file_id <> NEW.attachment_file_id THEN
    RAISE EXCEPTION 'marie:document_transition: a delivery names a revision of the document and the PDF of that revision' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  NEW.sent_at := now();
  NEW.sent_by_actor_type := app_actor_type();
  NEW.sent_by_actor_id := app_actor_id();
  IF NEW.sent_by_actor_type IS NULL OR NEW.sent_by_actor_id IS NULL THEN
    RAISE EXCEPTION 'marie:actor_missing: sending needs app.actor_type and app.actor_id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER document_delivery_guard BEFORE INSERT OR UPDATE OR DELETE ON document_delivery
  FOR EACH ROW EXECUTE FUNCTION document_delivery_guard();

GRANT SELECT, INSERT, UPDATE ON mail_settings TO marie_app;
GRANT SELECT, INSERT ON document_delivery TO marie_app;
