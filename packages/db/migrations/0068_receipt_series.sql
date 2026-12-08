-- 0068 receipt series: the recurring receipts of another system (docs/spikes/0017-import-sevdesk-notes.md, "Recurring vouchers").
--
-- The old system keeps a TEMPLATE for a bill that comes again (an interval, a start, an end, the supplier, the contract as a file) and makes an
-- ordinary voucher from it each time. MARIE keeps the template as a receipt series and the vouchers as receipts that name it. What this adds:
--
--   * `receipt_series`: the template. Written once (no update, no delete), with the document of the template (a contract) as an optional
--     file of its own; a file belongs to one receipt OR one series;
--   * `receipt.series_id`: the series a receipt belongs to. It is set once and never changes; it is the one thing an imported receipt takes
--     after it exists, also a frozen (`imported`) or booked one (the guard below; everything else about the row must stay as it is);
--   * the file access log names a series as the owner of a file that was read (a fourth owner next to receipt, document and bank statement);
--   * an external reference can point at a series (source kind `receipt_series`).

CREATE TABLE receipt_series (
  id              uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid        NOT NULL REFERENCES organization (id),
  name            text        NOT NULL CHECK (length(name) BETWEEN 1 AND 300),
  supplier_name   text        CHECK (length(supplier_name) BETWEEN 1 AND 300),
  description     text        CHECK (length(description) BETWEEN 1 AND 2000),
  -- the interval in whole months (a year is 12)
  interval_months integer     NOT NULL CHECK (interval_months > 0),
  start_date      date        NOT NULL,
  end_date        date,
  origin          text        NOT NULL CHECK (origin IN ('import')),
  -- the document of the template (a contract); a file belongs to one receipt or to one series
  file_id         uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by_actor_type text  NOT NULL DEFAULT app_actor_type(),
  created_by_actor_id   text  NOT NULL DEFAULT app_actor_id(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, file_id),
  FOREIGN KEY (organization_id, file_id) REFERENCES file (organization_id, id),
  CHECK (end_date IS NULL OR end_date >= start_date)
);

ALTER TABLE receipt_series ENABLE ROW LEVEL SECURITY;
ALTER TABLE receipt_series FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON receipt_series USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());

CREATE FUNCTION receipt_series_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.file_id IS NOT NULL AND EXISTS (SELECT FROM receipt_file rf WHERE rf.organization_id = NEW.organization_id AND rf.file_id = NEW.file_id) THEN
      RAISE EXCEPTION 'marie:receipt_kept: this file belongs to a receipt already' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'marie:receipt_kept: a receipt series is never changed or deleted' USING ERRCODE = 'integrity_constraint_violation';
END
$$;
CREATE TRIGGER receipt_series_guard BEFORE INSERT OR UPDATE OR DELETE ON receipt_series
  FOR EACH ROW EXECUTE FUNCTION receipt_series_guard();
CREATE TRIGGER receipt_series_truncate BEFORE TRUNCATE ON receipt_series FOR EACH STATEMENT EXECUTE FUNCTION receipt_reject_truncate();

-- A file of a series is not also a file of a receipt.
CREATE FUNCTION receipt_file_not_series_file() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF EXISTS (SELECT FROM receipt_series s WHERE s.organization_id = NEW.organization_id AND s.file_id = NEW.file_id) THEN
    RAISE EXCEPTION 'marie:receipt_kept: this file belongs to a receipt series already' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER receipt_file_not_series_file BEFORE INSERT ON receipt_file
  FOR EACH ROW EXECUTE FUNCTION receipt_file_not_series_file();

GRANT SELECT, INSERT ON receipt_series TO marie_app;

ALTER TABLE receipt ADD COLUMN series_id uuid;
ALTER TABLE receipt ADD CONSTRAINT receipt_series_fk FOREIGN KEY (organization_id, series_id) REFERENCES receipt_series (organization_id, id);
CREATE INDEX receipt_by_series ON receipt (organization_id, series_id, id) WHERE series_id IS NOT NULL;

-- The file access log: a series owns its file too (exactly one owner of the four, except for the kind import_context).
ALTER TABLE file_access_log ADD COLUMN receipt_series_id uuid;
ALTER TABLE file_access_log
  ADD CONSTRAINT file_access_log_receipt_series_fk FOREIGN KEY (organization_id, receipt_series_id) REFERENCES receipt_series (organization_id, id);
ALTER TABLE file_access_log DROP CONSTRAINT file_access_log_one_owner;
ALTER TABLE file_access_log
  ADD CONSTRAINT file_access_log_one_owner CHECK (
    CASE WHEN kind = 'import_context'
      THEN file_id IS NULL AND num_nonnulls(receipt_id, document_id, bank_statement_id, receipt_series_id) = 0
      ELSE file_id IS NOT NULL AND num_nonnulls(receipt_id, document_id, bank_statement_id, receipt_series_id) = 1
    END
  );

ALTER TABLE external_reference DROP CONSTRAINT external_reference_target_type_check;
ALTER TABLE external_reference ADD CONSTRAINT external_reference_target_type_check
  CHECK (target_type IN ('account', 'receipt', 'journal_entry', 'bank_account', 'contact', 'document', 'item', 'receipt_series'));

-- The receipt guard of 0044 with one addition: a receipt joins a series (above all other rules, see the comment there).
CREATE OR REPLACE FUNCTION receipt_guard() RETURNS trigger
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
  IF (NEW.id, NEW.organization_id, NEW.created_at, NEW.created_by_actor_type, NEW.created_by_actor_id, NEW.origin)
     IS DISTINCT FROM (OLD.id, OLD.organization_id, OLD.created_at, OLD.created_by_actor_type, OLD.created_by_actor_id, OLD.origin) THEN
    RAISE EXCEPTION 'marie:receipt_frozen: id, organization and origin of a receipt cannot change'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  -- Joining a receipt series (0068) is the one change an imported receipt takes after it exists, whatever its status: the series is set
  -- once and nothing else about the row changes with it.
  IF NEW.series_id IS DISTINCT FROM OLD.series_id THEN
    IF OLD.series_id IS NOT NULL THEN
      RAISE EXCEPTION 'marie:receipt_frozen: the series of a receipt never changes'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF OLD.origin <> 'import' THEN
      RAISE EXCEPTION 'marie:receipt_frozen: only a receipt of an import joins a receipt series'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF (to_jsonb(NEW) - 'series_id') IS DISTINCT FROM (to_jsonb(OLD) - 'series_id') THEN
      RAISE EXCEPTION 'marie:receipt_frozen: joining a receipt series changes nothing else about the receipt'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.status = 'imported' THEN
    RAISE EXCEPTION 'marie:receipt_frozen: an imported receipt cannot be changed'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status = 'imported' THEN
    IF NEW.origin <> 'import' OR OLD.status <> 'inbox' OR NEW.journal_entry_id IS NOT NULL THEN
      RAISE EXCEPTION 'marie:receipt_transition: only an imported receipt in the inbox of its import becomes imported'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.origin = 'import' AND OLD.status = 'inbox' AND NEW.status NOT IN ('imported', 'needs_review') THEN
    RAISE EXCEPTION 'marie:receipt_transition: a receipt of an import leaves the inbox as imported or as needs_review'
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
      -- linking: a ready receipt, a draft entry that was made from this very receipt (locked FOR SHARE against concurrent post)
      SELECT * INTO linked FROM journal_entry
        WHERE organization_id = NEW.organization_id AND id = NEW.journal_entry_id
        FOR SHARE;
      IF OLD.status <> 'ready' OR NEW.status <> 'ready' OR NOT FOUND OR linked.status <> 'draft'
         OR NOT (
           (linked.source_type = 'receipt' AND linked.source_id IS NOT DISTINCT FROM NEW.id)
           OR (linked.source_type = 'manual' AND EXISTS (SELECT FROM journal_line l WHERE l.organization_id = linked.organization_id AND l.entry_id = linked.id AND l.receipt_id = NEW.id))) THEN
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
      IF NOT EXISTS (SELECT FROM journal_entry e
                     WHERE e.organization_id = NEW.organization_id AND e.id = NEW.journal_entry_id AND e.status = 'posted') THEN
        RAISE EXCEPTION 'marie:receipt_transition: a receipt is booked only when its entry is posted'
          USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    ELSIF OLD.status = 'booked' THEN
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
