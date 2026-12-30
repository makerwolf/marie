-- 0133 guards of receipts, closed further (review of 2026-12-30).
--
--   * receipt_child_guard (0113): the last link of a file is never deleted. Before, a link got a page range (or a file was split) and could then be deleted,
--     which left the stored original without a receipt.
--   * receipt_guard (0113): the entry of a tax booked before the payment must not be reversed already when it is attached, and it is released only while the
--     receipt has no booking of its payment.
--   * receipt_merged_guard (0107): a receipt is merged only into one that is neither merged nor rejected itself, so merges never form a circle.
--
-- The functions are written again in full.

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
    IF NEW.status <> 'inbox' OR NEW.journal_entry_id IS NOT NULL OR NEW.owed_tax_entry_id IS NOT NULL THEN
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
    IF OLD.status IN ('booked', 'imported', 'rejected', 'duplicate') OR OLD.journal_entry_id IS NOT NULL OR OLD.owed_tax_entry_id IS NOT NULL THEN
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
    IF NEW.origin <> 'import' OR OLD.status <> 'inbox' OR NEW.journal_entry_id IS NOT NULL OR NEW.owed_tax_entry_id IS NOT NULL THEN
      RAISE EXCEPTION 'marie:receipt_transition: only an imported receipt in the inbox of its import becomes imported'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.origin = 'import' AND OLD.status = 'inbox' AND NEW.status NOT IN ('imported', 'needs_review') THEN
    RAISE EXCEPTION 'marie:receipt_transition: a receipt of an import leaves the inbox as imported or as needs_review'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  frozen := OLD.status = 'booked' OR OLD.journal_entry_id IS NOT NULL OR OLD.owed_tax_entry_id IS NOT NULL;
  IF frozen THEN
    IF (NEW.kind, NEW.direction, NEW.stated_tax_base, NEW.supplier_name, NEW.supplier_vat_id, NEW.document_number, NEW.issue_date, NEW.service_date_from,
        NEW.service_date_to, NEW.due_date, NEW.currency, NEW.net_total, NEW.tax_total, NEW.gross_total, NEW.payment_hints,
        NEW.rejected_reason, NEW.reviewed_at, NEW.reviewed_by_actor_type, NEW.reviewed_by_actor_id)
       IS DISTINCT FROM
       (OLD.kind, OLD.direction, OLD.stated_tax_base, OLD.supplier_name, OLD.supplier_vat_id, OLD.document_number, OLD.issue_date, OLD.service_date_from,
        OLD.service_date_to, OLD.due_date, OLD.currency, OLD.net_total, OLD.tax_total, OLD.gross_total, OLD.payment_hints,
        OLD.rejected_reason, OLD.reviewed_at, OLD.reviewed_by_actor_type, OLD.reviewed_by_actor_id) THEN
      RAISE EXCEPTION 'marie:receipt_frozen: a booked receipt, one with a booking draft or one whose tax is booked cannot be changed'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;

  -- the entry of the tax the recipient owes, booked before the payment (0113)
  IF NEW.owed_tax_entry_id IS DISTINCT FROM OLD.owed_tax_entry_id THEN
    IF OLD.owed_tax_entry_id IS NULL THEN
      -- FOR UPDATE: a reversal that is being written holds a key lock on the entry it reverses, so the two take turns (0133)
      SELECT * INTO linked FROM journal_entry
        WHERE organization_id = NEW.organization_id AND id = NEW.owed_tax_entry_id
        FOR UPDATE;
      IF NOT FOUND OR OLD.status <> 'ready' OR NEW.status <> 'ready' OR OLD.journal_entry_id IS NOT NULL OR NEW.journal_entry_id IS NOT NULL
         OR linked.status <> 'posted' OR linked.reverses_entry_id IS NOT NULL OR linked.source_type <> 'receipt' OR linked.source_id IS DISTINCT FROM NEW.id THEN
        RAISE EXCEPTION 'marie:receipt_transition: the tax of a receipt is booked by a posted entry made from it, while it is ready and without a booking'
          USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      IF EXISTS (SELECT FROM journal_entry r WHERE r.organization_id = linked.organization_id AND r.reverses_entry_id = linked.id AND r.status = 'posted') THEN
        RAISE EXCEPTION 'marie:receipt_transition: the entry of the tax of a receipt was reversed already'
          USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    ELSIF OLD.journal_entry_id IS NOT NULL OR NEW.journal_entry_id IS NOT NULL THEN
      RAISE EXCEPTION 'marie:owed_tax_in_use: the receipt of this tax has a booking of its payment; reverse or discard that one first'
        USING ERRCODE = 'integrity_constraint_violation';
    ELSIF NEW.owed_tax_entry_id IS NOT NULL OR NOT EXISTS (
        SELECT FROM journal_entry r
        WHERE r.organization_id = OLD.organization_id AND r.reverses_entry_id = OLD.owed_tax_entry_id AND r.status = 'posted') THEN
      RAISE EXCEPTION 'marie:receipt_transition: the entry of the tax of a receipt is released only when it was reversed'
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

CREATE OR REPLACE FUNCTION receipt_child_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  parent receipt%ROWTYPE;
  new_parent receipt%ROWTYPE;
  max_position integer;
  parent_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.receipt_id ELSE NEW.receipt_id END;
  org_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.organization_id ELSE NEW.organization_id END;
BEGIN
  IF TG_TABLE_NAME = 'receipt_line' THEN
    SELECT * INTO parent FROM receipt WHERE organization_id = org_id AND id = parent_id FOR SHARE;
    -- The booking of the payment notes the rate on each line; with the tax booked before (0113) that is the one change a line takes.
    IF TG_OP = 'UPDATE' AND parent.owed_tax_entry_id IS NOT NULL AND parent.status = 'ready' AND parent.journal_entry_id IS NULL
       AND (to_jsonb(NEW) - 'rate_bp_snapshot') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'rate_bp_snapshot') THEN
      RETURN NEW;
    END IF;
    IF FOUND AND (parent.status IN ('booked', 'imported') OR parent.journal_entry_id IS NOT NULL OR parent.owed_tax_entry_id IS NOT NULL) THEN
      RAISE EXCEPTION 'marie:receipt_frozen: the lines and files of a booked or imported receipt, or one with a booking draft, cannot be changed'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  -- receipt_file
  IF TG_OP = 'DELETE' THEN
    IF OLD.page_from IS NULL THEN
      RAISE EXCEPTION 'marie:receipt_kept: the files of a receipt cannot be removed or replaced'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    SELECT * INTO parent FROM receipt WHERE organization_id = OLD.organization_id AND id = OLD.receipt_id FOR SHARE;
    IF FOUND AND (parent.status IN ('booked', 'imported') OR parent.journal_entry_id IS NOT NULL OR parent.owed_tax_entry_id IS NOT NULL) THEN
      RAISE EXCEPTION 'marie:receipt_frozen: the files of a booked or imported receipt, or one with a booking draft, cannot be moved, reordered or changed'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    -- The file itself stays with a receipt: its last link is never deleted (0133). The lock is that of receipt_file_range_guard.
    PERFORM pg_advisory_xact_lock(hashtextextended(OLD.organization_id::text || ':' || OLD.file_id::text, 0));
    IF NOT EXISTS (SELECT 1 FROM receipt_file o WHERE o.organization_id = OLD.organization_id AND o.file_id = OLD.file_id AND o.id <> OLD.id) THEN
      RAISE EXCEPTION 'marie:receipt_kept: the last link of a file to a receipt cannot be removed'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF (NEW.id, NEW.organization_id, NEW.file_id) IS DISTINCT FROM (OLD.id, OLD.organization_id, OLD.file_id) THEN
      RAISE EXCEPTION 'marie:receipt_kept: the files of a receipt cannot be removed or replaced'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    SELECT * INTO parent FROM receipt WHERE organization_id = OLD.organization_id AND id = OLD.receipt_id FOR SHARE;
    IF FOUND AND (parent.status IN ('booked', 'imported') OR parent.journal_entry_id IS NOT NULL OR parent.owed_tax_entry_id IS NOT NULL) THEN
      RAISE EXCEPTION 'marie:receipt_frozen: the files of a booked or imported receipt, or one with a booking draft, cannot be moved, reordered or changed'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.receipt_id = OLD.receipt_id THEN
      -- arranging inside an open receipt: when and why a file came stays
      NEW.added_late := OLD.added_late;
      NEW.added_at := OLD.added_at;
      RETURN NEW;
    END IF;
    -- moving to another receipt: the rules of an insert there
  END IF;

  SELECT * INTO new_parent FROM receipt WHERE organization_id = NEW.organization_id AND id = NEW.receipt_id FOR SHARE;
  IF FOUND AND (new_parent.status IN ('booked', 'imported') OR new_parent.journal_entry_id IS NOT NULL OR new_parent.owed_tax_entry_id IS NOT NULL) THEN
    SELECT COALESCE(max(position), 0) INTO max_position FROM receipt_file
      WHERE organization_id = NEW.organization_id AND receipt_id = NEW.receipt_id AND id IS DISTINCT FROM NEW.id;
    IF NEW.position <= max_position THEN
      RAISE EXCEPTION 'marie:receipt_frozen: a file is added to a booked or imported receipt, or one with a booking draft, only at the end'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    NEW.added_late := true;
    NEW.added_at := now();
  ELSE
    NEW.added_late := false;
    IF TG_OP = 'INSERT' THEN
      NEW.added_at := now();
    ELSE
      NEW.added_at := OLD.added_at;
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION receipt_merged_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  target receipt%ROWTYPE;
BEGIN
  IF OLD.merged_into_id IS NOT NULL AND NEW.merged_into_id IS DISTINCT FROM OLD.merged_into_id THEN
    RAISE EXCEPTION 'marie:receipt_merged: a merged receipt stays merged; split a file off the receipt that took them instead'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.merged_into_id IS NOT NULL AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'marie:receipt_merged: a merged receipt cannot be reopened'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.merged_into_id IS NULL AND NEW.merged_into_id IS NOT NULL THEN
    SELECT * INTO target FROM receipt WHERE organization_id = NEW.organization_id AND id = NEW.merged_into_id FOR SHARE;
    -- A target that does not exist is refused by the foreign key.
    IF FOUND AND (target.merged_into_id IS NOT NULL OR target.status = 'rejected') THEN
      RAISE EXCEPTION 'marie:receipt_merged: a receipt cannot be merged into one that is merged or rejected itself'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
