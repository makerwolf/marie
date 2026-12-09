-- 0072 a receipt has a direction (docs/adr/0045-income-receipts.md, slice 1).
--
-- `direction` is `expense` (a document about money paid out: every receipt until now) or `income` (a document of another party about money
-- received). It is set when the receipt is made and changes only while the receipt is not booked (the guard below freezes it with the other
-- header fields, as of a booked receipt or one with a booking draft). The kind `self_billing` is the credit note in place of an invoice
-- (section 4 of the ADR) and exists for the income direction only; an expense receipt keeps its four kinds, an income receipt takes
-- `self_billing` or `other`. Every receipt that exists is an expense.

ALTER TABLE receipt DROP CONSTRAINT receipt_kind_check;
ALTER TABLE receipt ADD CONSTRAINT receipt_kind_check CHECK (kind IN ('invoice', 'till_receipt', 'credit_note', 'other', 'self_billing'));

ALTER TABLE receipt ADD COLUMN direction text NOT NULL DEFAULT 'expense' CHECK (direction IN ('expense', 'income'));

ALTER TABLE receipt ADD CONSTRAINT receipt_kind_fits_direction CHECK (
  (direction = 'expense' AND kind <> 'self_billing') OR (direction = 'income' AND kind IN ('self_billing', 'other'))
);

-- A series makes expense receipts only (ADR-0045 section 5 of the slice; ADR-0043/0044).
ALTER TABLE receipt ADD CONSTRAINT receipt_series_is_expense CHECK (series_id IS NULL OR direction = 'expense');

-- The receipt guard of 0070 with one change: `direction` is part of what a booked receipt, or one with a booking draft, cannot change.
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

  -- The period and the template version are set at insert, or once together with the series on a receipt that has none of the three (0070).
  IF (NEW.series_period, NEW.series_version_id) IS DISTINCT FROM (OLD.series_period, OLD.series_version_id) THEN
    IF OLD.series_id IS NOT NULL OR OLD.series_period IS NOT NULL OR OLD.series_version_id IS NOT NULL
       OR NEW.series_id IS NULL OR NEW.series_period IS NULL OR NEW.series_version_id IS NULL THEN
      RAISE EXCEPTION 'marie:receipt_frozen: the period of a receipt of a series never changes'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF OLD.status IN ('booked', 'imported', 'rejected', 'duplicate') OR OLD.journal_entry_id IS NOT NULL THEN
      RAISE EXCEPTION 'marie:receipt_frozen: only a receipt that is not booked, rejected or imported takes a period of a series'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NOT EXISTS (SELECT FROM receipt_file rf WHERE rf.organization_id = NEW.organization_id AND rf.receipt_id = NEW.id) THEN
      RAISE EXCEPTION 'marie:receipt_frozen: only a receipt with a file takes a period of a series'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NOT EXISTS (SELECT FROM receipt_series_version v WHERE v.organization_id = NEW.organization_id AND v.id = NEW.series_version_id AND v.series_id = NEW.series_id) THEN
      RAISE EXCEPTION 'marie:receipt_frozen: the template version belongs to another series'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF (to_jsonb(NEW) - 'series_id' - 'series_period' - 'series_version_id') IS DISTINCT FROM (to_jsonb(OLD) - 'series_id' - 'series_period' - 'series_version_id') THEN
      RAISE EXCEPTION 'marie:receipt_frozen: taking a period of a series changes nothing else about the receipt'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;

  -- Joining a receipt series (0068; any receipt since 0069) is the one change a receipt takes after it exists, whatever its status: the series
  -- is set once and nothing else about the row changes with it.
  IF NEW.series_id IS DISTINCT FROM OLD.series_id THEN
    IF OLD.series_id IS NOT NULL THEN
      RAISE EXCEPTION 'marie:receipt_frozen: the series of a receipt never changes'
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
    IF (NEW.kind, NEW.direction, NEW.supplier_name, NEW.supplier_vat_id, NEW.document_number, NEW.issue_date, NEW.service_date_from,
        NEW.service_date_to, NEW.due_date, NEW.currency, NEW.net_total, NEW.tax_total, NEW.gross_total, NEW.payment_hints,
        NEW.rejected_reason, NEW.reviewed_at, NEW.reviewed_by_actor_type, NEW.reviewed_by_actor_id)
       IS DISTINCT FROM
       (OLD.kind, OLD.direction, OLD.supplier_name, OLD.supplier_vat_id, OLD.document_number, OLD.issue_date, OLD.service_date_from,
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
