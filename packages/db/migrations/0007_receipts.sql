-- 0007 receipts: stored files, incoming documents and their lines (DATA_MODEL 6, ADR-0010, ADR-0013).
--
-- Rules enforced here, not only in application code:
--   * a file row is written once: nothing changes except retain_until, and that only moves later;
--     files are never deleted (deleting after the retention period is a later, logged operation);
--   * a receipt starts in `inbox`; its status follows a fixed set of transitions;
--   * a receipt that is booked, or has a booking draft (journal_entry_id set), is frozen: its fields,
--     lines and files cannot change. Only its status and link move, and only along the entry:
--       posting the draft entry       -> receipt `booked`
--       discarding the draft entry    -> link cleared, receipt stays `ready`
--       posting a reversal of it      -> receipt `ready` again, link cleared
--     The triggers on journal_entry below do this inside the same transaction, so the receipt cannot
--     say `booked` while its entry is a draft, or `ready` while its entry is posted and not reversed;
--   * journal lines may point at receipts, but only at receipts of the same organization.
--
-- The bytes of a file are not in the database: storage_key names them in the file store (a content
-- address, `<2 hex>/<sha256>`; the store prefixes the organization). They are written before the
-- transaction commits; a rolled-back command can leave a blob that no row refers to.

CREATE TABLE file (
  id                    uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id       uuid        NOT NULL REFERENCES organization (id),
  sha256                char(64)    NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes            bigint      NOT NULL CHECK (size_bytes > 0),
  -- decided by looking at the content, never taken from the client
  mime_type             text        NOT NULL CHECK (mime_type ~ '^[a-z]+/[a-z0-9.+-]+$'),
  -- metadata for humans only; never a path
  original_name         text        NOT NULL CHECK (length(original_name) BETWEEN 1 AND 255),
  storage_key           text        NOT NULL,
  source                text        NOT NULL
                        CHECK (source IN ('upload', 'mail', 'camera', 'watched_folder', 'mcp', 'generated', 'import')),
  retain_until          date        NOT NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  -- no default value means "no actor", which fails closed: a file is always stored by someone
  created_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  created_by_actor_id   text        NOT NULL DEFAULT app_actor_id(),
  UNIQUE (organization_id, id),
  -- the hash is the duplicate key
  UNIQUE (organization_id, sha256),
  CONSTRAINT file_storage_key_is_content_address CHECK (storage_key = substr(sha256, 1, 2) || '/' || sha256)
);

CREATE TABLE receipt (
  id                    uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id       uuid        NOT NULL REFERENCES organization (id),
  status                text        NOT NULL DEFAULT 'inbox'
                        CHECK (status IN ('inbox', 'needs_review', 'ready', 'booked', 'duplicate', 'rejected')),
  kind                  text        NOT NULL DEFAULT 'invoice'
                        CHECK (kind IN ('invoice', 'till_receipt', 'credit_note', 'other')),
  -- free text until contacts exist
  supplier_name         text        CHECK (length(supplier_name) BETWEEN 1 AND 300),
  supplier_vat_id       text        CHECK (length(supplier_vat_id) BETWEEN 1 AND 50),
  document_number       text        CHECK (length(document_number) BETWEEN 1 AND 100),
  issue_date            date,
  service_date_from     date,
  service_date_to       date,
  due_date              date,
  currency              char(3)     CHECK (currency ~ '^[A-Z]{3}$'),
  net_total             bigint,
  tax_total             bigint,
  gross_total           bigint,
  payment_hints         jsonb       NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payment_hints) = 'object'),
  rejected_reason       text        CHECK (length(rejected_reason) BETWEEN 1 AND 500),
  reviewed_at           timestamptz,
  reviewed_by_actor_type text,
  reviewed_by_actor_id  text,
  -- the entry `receipt.book` made: a draft while the receipt is `ready`, posted when it is `booked`
  journal_entry_id      uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  created_by_actor_id   text        NOT NULL DEFAULT app_actor_id(),
  UNIQUE (organization_id, id),
  -- an entry belongs to at most one receipt
  UNIQUE (organization_id, journal_entry_id),
  FOREIGN KEY (organization_id, journal_entry_id) REFERENCES journal_entry (organization_id, id),
  CHECK (service_date_from IS NULL OR service_date_to IS NULL OR service_date_to >= service_date_from),
  CONSTRAINT receipt_status_fields CHECK (
    ((status = 'rejected') = (rejected_reason IS NOT NULL))
    AND ((status IN ('ready', 'booked')) = (reviewed_at IS NOT NULL AND reviewed_by_actor_type IS NOT NULL AND reviewed_by_actor_id IS NOT NULL))
    AND (status <> 'booked' OR journal_entry_id IS NOT NULL)
    AND (journal_entry_id IS NULL OR status IN ('ready', 'booked'))
  )
);
CREATE INDEX receipt_by_status ON receipt (organization_id, status, id);

-- The files of a receipt, the original first (position 1). A file belongs to one receipt.
CREATE TABLE receipt_file (
  id              uuid    PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid    NOT NULL REFERENCES organization (id),
  receipt_id      uuid    NOT NULL,
  file_id         uuid    NOT NULL,
  position        integer NOT NULL CHECK (position >= 1),
  UNIQUE (organization_id, receipt_id, position),
  UNIQUE (organization_id, file_id),
  FOREIGN KEY (organization_id, receipt_id) REFERENCES receipt (organization_id, id),
  FOREIGN KEY (organization_id, file_id) REFERENCES file (organization_id, id)
);

-- The booking-relevant split of a receipt. rate_bp_snapshot is filled when the receipt is booked.
CREATE TABLE receipt_line (
  id               uuid    PRIMARY KEY DEFAULT uuidv7(),
  organization_id  uuid    NOT NULL REFERENCES organization (id),
  receipt_id       uuid    NOT NULL,
  position         integer NOT NULL CHECK (position >= 1),
  description      text    NOT NULL CHECK (length(description) BETWEEN 1 AND 300),
  account_id       uuid,
  tax_code         text    CHECK (length(tax_code) BETWEEN 1 AND 100),
  net              bigint  NOT NULL,
  tax              bigint  NOT NULL DEFAULT 0,
  rate_bp_snapshot integer CHECK (rate_bp_snapshot BETWEEN 0 AND 100000),
  UNIQUE (organization_id, receipt_id, position),
  FOREIGN KEY (organization_id, receipt_id) REFERENCES receipt (organization_id, id),
  FOREIGN KEY (organization_id, account_id) REFERENCES account (organization_id, id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['file', 'receipt', 'receipt_file', 'receipt_line'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
  END LOOP;
END
$$;

-- journal_line.receipt_id has been a plain column since 0003. NOT VALID: rows that exist now are not
-- checked (no command ever wrote a receipt id before this migration), every new or changed row is.
ALTER TABLE journal_line
  ADD CONSTRAINT journal_line_receipt_fk FOREIGN KEY (organization_id, receipt_id) REFERENCES receipt (organization_id, id) NOT VALID;
CREATE INDEX journal_line_by_receipt ON journal_line (organization_id, receipt_id) WHERE receipt_id IS NOT NULL;

-- Files: write-once. Only the end of the retention period may change, and only to a later date.
CREATE FUNCTION file_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'marie:file_kept: stored files are never deleted here'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.id, NEW.organization_id, NEW.sha256, NEW.size_bytes, NEW.mime_type, NEW.original_name, NEW.storage_key, NEW.source,
      NEW.created_at, NEW.created_by_actor_type, NEW.created_by_actor_id)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.sha256, OLD.size_bytes, OLD.mime_type, OLD.original_name, OLD.storage_key, OLD.source,
      OLD.created_at, OLD.created_by_actor_type, OLD.created_by_actor_id) THEN
    RAISE EXCEPTION 'marie:file_immutable: a stored file cannot be changed'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.retain_until < OLD.retain_until THEN
    RAISE EXCEPTION 'marie:file_immutable: the retention period of a file can only be extended'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER file_guard BEFORE UPDATE OR DELETE ON file
  FOR EACH ROW EXECUTE FUNCTION file_guard();

CREATE FUNCTION receipt_reject_truncate() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  RAISE EXCEPTION 'marie:receipt_kept: % cannot be truncated', TG_TABLE_NAME
    USING ERRCODE = 'integrity_constraint_violation';
END
$$;
CREATE TRIGGER file_truncate BEFORE TRUNCATE ON file FOR EACH STATEMENT EXECUTE FUNCTION receipt_reject_truncate();
CREATE TRIGGER receipt_truncate BEFORE TRUNCATE ON receipt FOR EACH STATEMENT EXECUTE FUNCTION receipt_reject_truncate();
CREATE TRIGGER receipt_file_truncate BEFORE TRUNCATE ON receipt_file FOR EACH STATEMENT EXECUTE FUNCTION receipt_reject_truncate();
CREATE TRIGGER receipt_line_truncate BEFORE TRUNCATE ON receipt_line FOR EACH STATEMENT EXECUTE FUNCTION receipt_reject_truncate();

-- Receipts: the status machine and the freeze.
--   inbox        -> needs_review | rejected
--   needs_review -> needs_review | ready | rejected
--   ready        -> needs_review | rejected | booked (entry posted)
--   booked       -> ready (the entry was reversed)
--   rejected     -> inbox | needs_review
-- With a booking draft (journal_entry_id set, status ready) or when booked, only the status and the link may
-- change, and only as the entry moves (see the triggers on journal_entry).
CREATE FUNCTION receipt_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  frozen boolean;
  linked journal_entry%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'marie:receipt_kept: receipts are never deleted'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'inbox' OR NEW.journal_entry_id IS NOT NULL THEN
      RAISE EXCEPTION 'marie:receipt_transition: a receipt starts in the inbox, without an entry'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE
  IF (NEW.id, NEW.organization_id, NEW.created_at, NEW.created_by_actor_type, NEW.created_by_actor_id)
     IS DISTINCT FROM (OLD.id, OLD.organization_id, OLD.created_at, OLD.created_by_actor_type, OLD.created_by_actor_id) THEN
    RAISE EXCEPTION 'marie:receipt_frozen: id, organization and origin of a receipt cannot change'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  frozen := OLD.status = 'booked' OR OLD.journal_entry_id IS NOT NULL;
  IF frozen THEN
    IF (NEW.kind, NEW.supplier_name, NEW.supplier_vat_id, NEW.document_number, NEW.issue_date, NEW.service_date_from,
        NEW.service_date_to, NEW.due_date, NEW.currency, NEW.net_total, NEW.tax_total, NEW.gross_total, NEW.payment_hints,
        NEW.rejected_reason, NEW.reviewed_at, NEW.reviewed_by_actor_type, NEW.reviewed_by_actor_id)
       IS DISTINCT FROM
       (OLD.kind, OLD.supplier_name, OLD.supplier_vat_id, OLD.document_number, OLD.issue_date, OLD.service_date_from,
        OLD.service_date_to, OLD.due_date, OLD.currency, OLD.net_total, OLD.tax_total, OLD.gross_total, OLD.payment_hints,
        OLD.rejected_reason, OLD.reviewed_at, OLD.reviewed_by_actor_type, OLD.reviewed_by_actor_id) THEN
      RAISE EXCEPTION 'marie:receipt_frozen: a booked receipt, or one with a booking draft, cannot be changed'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;

  -- the link to the entry
  IF NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id THEN
    IF OLD.journal_entry_id IS NULL THEN
      -- linking: a ready receipt, a draft entry that was made from this very receipt
      SELECT * INTO linked FROM journal_entry
        WHERE organization_id = NEW.organization_id AND id = NEW.journal_entry_id;
      IF OLD.status <> 'ready' OR NEW.status <> 'ready' OR NOT FOUND OR linked.status <> 'draft'
         OR linked.source_type <> 'receipt' OR linked.source_id IS DISTINCT FROM NEW.id THEN
        RAISE EXCEPTION 'marie:receipt_transition: a receipt links to a draft entry that was made from it, and only when ready'
          USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    ELSIF NEW.journal_entry_id IS NOT NULL THEN
      RAISE EXCEPTION 'marie:receipt_transition: the entry of a receipt cannot be replaced'
        USING ERRCODE = 'integrity_constraint_violation';
    ELSIF NOT ((OLD.status = 'ready' AND NEW.status = 'ready') OR (OLD.status = 'booked' AND NEW.status = 'ready')) THEN
      RAISE EXCEPTION 'marie:receipt_transition: the link to the entry is released only along with the entry'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    IF NOT (
      (OLD.status = 'inbox'        AND NEW.status IN ('needs_review', 'rejected'))
      OR (OLD.status = 'needs_review' AND NEW.status IN ('ready', 'rejected'))
      OR (OLD.status = 'ready'        AND NEW.status IN ('needs_review', 'rejected', 'booked'))
      OR (OLD.status = 'booked'       AND NEW.status = 'ready')
      OR (OLD.status = 'rejected'     AND NEW.status IN ('inbox', 'needs_review'))
    ) THEN
      RAISE EXCEPTION 'marie:receipt_transition: a % receipt cannot become %', OLD.status, NEW.status
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF frozen AND NOT ((OLD.status = 'ready' AND NEW.status = 'booked') OR (OLD.status = 'booked' AND NEW.status = 'ready')) THEN
      RAISE EXCEPTION 'marie:receipt_frozen: a receipt with a booking draft cannot change status except by posting its entry'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.status = 'booked' THEN
      -- the entry must really be posted
      IF NOT EXISTS (SELECT FROM journal_entry e
                     WHERE e.organization_id = NEW.organization_id AND e.id = NEW.journal_entry_id AND e.status = 'posted') THEN
        RAISE EXCEPTION 'marie:receipt_transition: a receipt is booked only when its entry is posted'
          USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    ELSIF OLD.status = 'booked' THEN
      -- back to ready only because a posted entry reverses the one that booked it
      IF NEW.journal_entry_id IS NOT NULL OR NOT EXISTS (
           SELECT FROM journal_entry r
           WHERE r.organization_id = OLD.organization_id AND r.reverses_entry_id = OLD.journal_entry_id AND r.status = 'posted') THEN
        RAISE EXCEPTION 'marie:receipt_transition: a booked receipt is released only when its entry was reversed'
          USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    END IF;
  ELSIF OLD.status = 'booked' THEN
    RAISE EXCEPTION 'marie:receipt_frozen: a booked receipt cannot be changed'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER receipt_guard BEFORE INSERT OR UPDATE OR DELETE ON receipt
  FOR EACH ROW EXECUTE FUNCTION receipt_guard();

-- Lines and files of a receipt: only while the receipt is not frozen. The receipt row is locked FOR SHARE, so a
-- line cannot slip in while the receipt is being linked to its entry in another transaction (linking takes
-- the row lock first; the line write then sees the link and fails).
-- Rates are snapshotted into the lines before the link is made, in the same transaction.
CREATE FUNCTION receipt_child_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  parent receipt%ROWTYPE;
  parent_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.receipt_id ELSE NEW.receipt_id END;
  org_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.organization_id ELSE NEW.organization_id END;
BEGIN
  SELECT * INTO parent FROM receipt WHERE organization_id = org_id AND id = parent_id FOR SHARE;
  IF FOUND AND (parent.status = 'booked' OR parent.journal_entry_id IS NOT NULL) THEN
    RAISE EXCEPTION 'marie:receipt_frozen: the lines and files of a booked receipt, or one with a booking draft, cannot be changed'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_TABLE_NAME = 'receipt_file' AND TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'marie:receipt_kept: the files of a receipt cannot be removed or replaced'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
CREATE TRIGGER receipt_line_guard BEFORE INSERT OR UPDATE OR DELETE ON receipt_line
  FOR EACH ROW EXECUTE FUNCTION receipt_child_guard();
CREATE TRIGGER receipt_file_guard BEFORE INSERT OR UPDATE OR DELETE ON receipt_file
  FOR EACH ROW EXECUTE FUNCTION receipt_child_guard();

-- The receipt follows its entry.
-- Posting a draft entry books the receipt that is linked to it; posting a reversal releases the receipt the
-- reversed entry had booked. AFTER, so the posted row is what the receipt guard sees. Sequence_no, period lock and
-- filing lock are checked by the BEFORE triggers of 0003 and 0006 first: if posting fails, nothing here runs.
CREATE FUNCTION journal_entry_receipt_posted() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF NEW.reverses_entry_id IS NOT NULL THEN
    UPDATE receipt SET status = 'ready', journal_entry_id = NULL
      WHERE organization_id = NEW.organization_id AND journal_entry_id = NEW.reverses_entry_id AND status = 'booked';
  ELSE
    UPDATE receipt SET status = 'booked'
      WHERE organization_id = NEW.organization_id AND journal_entry_id = NEW.id AND status = 'ready';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER journal_entry_receipt_posted AFTER UPDATE ON journal_entry
  FOR EACH ROW WHEN (OLD.status = 'draft' AND NEW.status = 'posted')
  EXECUTE FUNCTION journal_entry_receipt_posted();

-- Discarding a draft releases the receipt (it stays ready). Posted entries cannot be deleted (0003).
CREATE FUNCTION journal_entry_receipt_discarded() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  UPDATE receipt SET journal_entry_id = NULL
    WHERE organization_id = OLD.organization_id AND journal_entry_id = OLD.id AND status = 'ready';
  RETURN OLD;
END
$$;
CREATE TRIGGER journal_entry_receipt_discarded BEFORE DELETE ON journal_entry
  FOR EACH ROW WHEN (OLD.status = 'draft')
  EXECUTE FUNCTION journal_entry_receipt_discarded();

GRANT SELECT, INSERT, UPDATE ON receipt, file TO marie_app;
GRANT SELECT, INSERT ON receipt_file TO marie_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON receipt_line TO marie_app;
