-- 0107 several files of a receipt (docs/adr/0065-several-files-of-a-receipt.md).
--
-- `receipt_file.role`: `page` (a part of the document, read together) or `attachment` (kept, never read).
-- `added_at` / `added_late`: set by the trigger when a file is added to a receipt that is booked, imported or has a booking draft (`added_late`);
--   callers cannot choose them. Existing rows: `added_at` null (not known), `added_late` false.
-- The position stays unique per receipt but is checked at the end of the transaction, so files can swap places.
-- `receipt.merged_into_id`: the receipt that took the files of a rejected one (a merge); set once, never taken back.
-- `extraction_run.further_file_ids`: the page files after the first that the run read.

ALTER TABLE receipt_file
  ADD COLUMN role       text        NOT NULL DEFAULT 'page' CHECK (role IN ('page', 'attachment')),
  ADD COLUMN added_at   timestamptz,
  ADD COLUMN added_late boolean     NOT NULL DEFAULT false;
ALTER TABLE receipt_file ALTER COLUMN added_at SET DEFAULT now();

ALTER TABLE receipt_file DROP CONSTRAINT receipt_file_organization_id_receipt_id_position_key;
ALTER TABLE receipt_file ADD CONSTRAINT receipt_file_organization_id_receipt_id_position_key
  UNIQUE (organization_id, receipt_id, position) DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE receipt ADD COLUMN merged_into_id uuid;
ALTER TABLE receipt ADD CONSTRAINT receipt_merged_into_fk
  FOREIGN KEY (organization_id, merged_into_id) REFERENCES receipt (organization_id, id);
ALTER TABLE receipt ADD CONSTRAINT receipt_merged_into_check
  CHECK (merged_into_id IS NULL OR (status = 'rejected' AND merged_into_id <> id));
CREATE INDEX receipt_merged_into ON receipt (organization_id, merged_into_id) WHERE merged_into_id IS NOT NULL;

-- A merged receipt stays merged: the pointer is set once (while the receipt is or becomes rejected) and is never changed or cleared.
CREATE FUNCTION receipt_merged_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF OLD.merged_into_id IS NOT NULL AND NEW.merged_into_id IS DISTINCT FROM OLD.merged_into_id THEN
    RAISE EXCEPTION 'marie:receipt_merged: a merged receipt stays merged; split a file off the receipt that took them instead'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.merged_into_id IS NOT NULL AND NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'marie:receipt_merged: a merged receipt cannot be reopened'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER receipt_merged_guard BEFORE UPDATE ON receipt
  FOR EACH ROW WHEN (OLD.merged_into_id IS NOT NULL OR NEW.merged_into_id IS NOT NULL)
  EXECUTE FUNCTION receipt_merged_guard();

ALTER TABLE extraction_run ADD COLUMN further_file_ids uuid[] NOT NULL DEFAULT '{}';
COMMENT ON COLUMN extraction_run.further_file_ids IS 'The page files after the first that this run read (ADR-0065); the first is file_id.';

-- Lines: as before (0008). Files: the original bytes are never removed (DELETE refused, id and file never change). A frozen receipt (booked,
-- imported or with a booking draft) takes a file only at the end, and the trigger marks it `added_late`; it never gives one up, reorders or
-- re-roles them. An open receipt arranges its files and moves them to another receipt (appended there).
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
    IF FOUND AND (parent.status IN ('booked', 'imported') OR parent.journal_entry_id IS NOT NULL) THEN
      RAISE EXCEPTION 'marie:receipt_frozen: the lines and files of a booked or imported receipt, or one with a booking draft, cannot be changed'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  -- receipt_file
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'marie:receipt_kept: the files of a receipt cannot be removed or replaced'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF (NEW.id, NEW.organization_id, NEW.file_id) IS DISTINCT FROM (OLD.id, OLD.organization_id, OLD.file_id) THEN
      RAISE EXCEPTION 'marie:receipt_kept: the files of a receipt cannot be removed or replaced'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    SELECT * INTO parent FROM receipt WHERE organization_id = OLD.organization_id AND id = OLD.receipt_id FOR SHARE;
    IF FOUND AND (parent.status IN ('booked', 'imported') OR parent.journal_entry_id IS NOT NULL) THEN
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
  IF FOUND AND (new_parent.status IN ('booked', 'imported') OR new_parent.journal_entry_id IS NOT NULL) THEN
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

GRANT UPDATE (receipt_id, position, role, added_late, added_at) ON receipt_file TO marie_app;
