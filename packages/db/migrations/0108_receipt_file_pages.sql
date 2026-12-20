-- 0108 one file with several documents (docs/adr/0066-one-file-with-several-documents.md).
--
-- A link between a receipt and a file can name the pages of the file that belong to the receipt (`page_from`, `page_to`, 1-based, inclusive; both null: the whole
-- file). The same file may be linked to several receipts when every link of it has a range and no two ranges of the file overlap. A link without a range is the only
-- link of its file. One receipt holds a file once (to join two ranges of one file in one receipt the commands extend one link).
--
-- Ranges are written once with the link and change only while the receipt is open (the guard of 0107 refuses every change of a link of a frozen receipt). A link that has
-- a range may be deleted from an open receipt (two touching ranges of one file become one link); the file itself and a link without a range are never removed.
-- `extraction_run.document_ranges`: the proposal of a run that found several documents in the file (jsonb array of {pageFrom, pageTo}); null when none.

ALTER TABLE receipt_file
  ADD COLUMN page_from integer,
  ADD COLUMN page_to   integer,
  ADD CONSTRAINT receipt_file_pages_check CHECK ((page_from IS NULL) = (page_to IS NULL) AND (page_from IS NULL OR (page_from >= 1 AND page_from <= page_to)));

ALTER TABLE receipt_file DROP CONSTRAINT receipt_file_organization_id_file_id_key;
ALTER TABLE receipt_file ADD CONSTRAINT receipt_file_organization_id_receipt_id_file_id_key UNIQUE (organization_id, receipt_id, file_id);
-- a link without a range is the only link of its file
CREATE UNIQUE INDEX receipt_file_whole ON receipt_file (organization_id, file_id) WHERE page_from IS NULL;
CREATE INDEX receipt_file_by_file ON receipt_file (organization_id, file_id);

CREATE FUNCTION receipt_file_range_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  -- two writers of ranges of one file take turns
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.organization_id::text || ':' || NEW.file_id::text, 0));
  IF NEW.page_from IS NULL THEN
    IF EXISTS (SELECT 1 FROM receipt_file o WHERE o.organization_id = NEW.organization_id AND o.file_id = NEW.file_id AND o.id <> NEW.id) THEN
      RAISE EXCEPTION 'marie:file_pages_taken: a file without a page range belongs to one receipt only'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  ELSIF EXISTS (
    SELECT 1 FROM receipt_file o
    WHERE o.organization_id = NEW.organization_id AND o.file_id = NEW.file_id AND o.id <> NEW.id
      AND (o.page_from IS NULL OR (o.page_from <= NEW.page_to AND o.page_to >= NEW.page_from))
  ) THEN
    RAISE EXCEPTION 'marie:file_pages_taken: another receipt holds some of these pages of the file already'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER receipt_file_range_guard BEFORE INSERT OR UPDATE OF page_from, page_to ON receipt_file
  FOR EACH ROW EXECUTE FUNCTION receipt_file_range_guard();

ALTER TABLE extraction_run ADD COLUMN document_ranges jsonb;
COMMENT ON COLUMN extraction_run.document_ranges IS 'The page ranges of the documents the run found in the file (ADR-0066 section 4); at least two, or null.';

-- As 0107, with one more rule: a link that has a page range can be deleted from an open receipt (never one without a range, never from a frozen receipt),
-- and a range changes only while the receipt is open (every UPDATE of a frozen receipt's link is refused below).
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
    IF OLD.page_from IS NULL THEN
      RAISE EXCEPTION 'marie:receipt_kept: the files of a receipt cannot be removed or replaced'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    SELECT * INTO parent FROM receipt WHERE organization_id = OLD.organization_id AND id = OLD.receipt_id FOR SHARE;
    IF FOUND AND (parent.status IN ('booked', 'imported') OR parent.journal_entry_id IS NOT NULL) THEN
      RAISE EXCEPTION 'marie:receipt_frozen: the files of a booked or imported receipt, or one with a booking draft, cannot be moved, reordered or changed'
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

GRANT UPDATE (page_from, page_to) ON receipt_file TO marie_app;
GRANT DELETE ON receipt_file TO marie_app;
