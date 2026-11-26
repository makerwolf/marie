-- 0008 import: records brought in from another system, as booked (ADR-0017, docs/spikes/0017-import-sevdesk-notes.md).
--
-- Rules enforced here, not only in application code:
--   * an imported account, receipt or entry carries an external reference (source system, kind and id); the
--     reference is unique per organization, written together with the record in one transaction, and never
--     changes or disappears, so a second run of an import finds what the first one made;
--   * an import run records when, by whom, from which system and up to which cut-over date, and how many records
--     of each kind it made (counts only); a run is `running` until it is finished;
--   * a fiscal year can be marked as imported (closed at the import, no filings are computed for it); an imported
--     year never changes and never opens again;
--   * an imported receipt is a receipt with origin `import` and the terminal status `imported`: it is frozen from
--     the moment it exists (no field, line or file changes), it is never linked to one entry (its entries carry it
--     on their lines, any number of them, also none) and it cannot be reviewed, booked or rejected.

-- ---------------------------------------------------------------------------------------------------------------
-- external references and import runs
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE import_run (
  id                    uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id       uuid        NOT NULL REFERENCES organization (id),
  source_system         text        NOT NULL CHECK (source_system ~ '^[a-z][a-z0-9_]{0,39}$'),
  -- records dated before this day were imported, later ones were not
  cutover_date          date        NOT NULL,
  status                text        NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'failed', 'abandoned')),
  started_at            timestamptz NOT NULL DEFAULT now(),
  started_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  started_by_actor_id   text        NOT NULL DEFAULT app_actor_id(),
  finished_at           timestamptz,
  -- counts by record kind and by reason code; never values of the source
  counts                jsonb       NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(counts) = 'object'),
  UNIQUE (organization_id, id),
  CHECK ((status = 'running') = (finished_at IS NULL))
);
CREATE INDEX import_run_by_start ON import_run (organization_id, started_at);

CREATE TABLE external_reference (
  id              uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid        NOT NULL REFERENCES organization (id),
  source_system   text        NOT NULL CHECK (source_system ~ '^[a-z][a-z0-9_]{0,39}$'),
  -- what the id identifies in the source (a booking account, a voucher, a payment link, ...)
  source_kind     text        NOT NULL CHECK (source_kind ~ '^[a-z][a-z0-9_]{0,39}$'),
  source_id       text        NOT NULL CHECK (length(source_id) BETWEEN 1 AND 200),
  -- the number the source knew the record by (an account number), when there is one
  source_number   text        CHECK (length(source_number) BETWEEN 1 AND 100),
  target_type     text        NOT NULL CHECK (target_type IN ('account', 'receipt', 'journal_entry')),
  target_id       uuid        NOT NULL,
  import_run_id   uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  -- the source record is imported once ...
  CONSTRAINT external_reference_source_key UNIQUE (organization_id, source_system, source_kind, source_id),
  -- ... and a record of MARIE comes from at most one source record
  CONSTRAINT external_reference_target_key UNIQUE (organization_id, target_type, target_id),
  FOREIGN KEY (organization_id, import_run_id) REFERENCES import_run (organization_id, id)
);
CREATE INDEX external_reference_by_kind ON external_reference (organization_id, source_system, source_kind, id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['import_run', 'external_reference'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
  END LOOP;
END
$$;

-- A reference is written once and stays. A run keeps who and when it started and what system and cut-over it
-- is for; only its status, end and counts move, and only until it is finished.
CREATE FUNCTION external_reference_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  RAISE EXCEPTION 'marie:import_kept: external references are never changed or deleted'
    USING ERRCODE = 'integrity_constraint_violation';
END
$$;
CREATE TRIGGER external_reference_kept BEFORE UPDATE OR DELETE ON external_reference
  FOR EACH ROW EXECUTE FUNCTION external_reference_guard();

CREATE FUNCTION import_run_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'marie:import_kept: import runs are never deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status <> 'running' THEN
    RAISE EXCEPTION 'marie:import_kept: a finished import run cannot be changed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.id, NEW.organization_id, NEW.source_system, NEW.cutover_date, NEW.started_at, NEW.started_by_actor_type, NEW.started_by_actor_id)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.source_system, OLD.cutover_date, OLD.started_at, OLD.started_by_actor_type, OLD.started_by_actor_id) THEN
    RAISE EXCEPTION 'marie:import_kept: the origin of an import run cannot be changed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER import_run_kept BEFORE UPDATE OR DELETE ON import_run
  FOR EACH ROW EXECUTE FUNCTION import_run_guard();

CREATE FUNCTION import_reject_truncate() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  RAISE EXCEPTION 'marie:import_kept: % cannot be truncated', TG_TABLE_NAME USING ERRCODE = 'integrity_constraint_violation';
END
$$;
CREATE TRIGGER import_run_truncate BEFORE TRUNCATE ON import_run FOR EACH STATEMENT EXECUTE FUNCTION import_reject_truncate();
CREATE TRIGGER external_reference_truncate BEFORE TRUNCATE ON external_reference FOR EACH STATEMENT EXECUTE FUNCTION import_reject_truncate();

GRANT SELECT, INSERT, UPDATE ON import_run TO marie_app;
GRANT SELECT, INSERT ON external_reference TO marie_app;

-- ---------------------------------------------------------------------------------------------------------------
-- accounts and fiscal years
-- ---------------------------------------------------------------------------------------------------------------

-- Where an account comes from. Imported accounts are archived after the import and keep their original names.
ALTER TABLE account
  ADD COLUMN origin text NOT NULL DEFAULT 'native' CHECK (origin IN ('native', 'import'));

-- A year can be closed and marked as imported. An imported year never changes and never opens again.
ALTER TABLE fiscal_period
  ADD COLUMN imported boolean NOT NULL DEFAULT false,
  ADD COLUMN closed_at timestamptz,
  ADD COLUMN closed_by_actor_type text,
  ADD COLUMN closed_by_actor_id text,
  ADD CONSTRAINT fiscal_period_imported_is_closed CHECK (NOT imported OR status = 'closed');

CREATE FUNCTION fiscal_period_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  -- An imported year is the record of what another system held: it is never changed, opened or removed.
  IF OLD.imported THEN
    RAISE EXCEPTION 'marie:period_closed: fiscal year % was imported and cannot be changed or opened again', OLD.year
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
CREATE TRIGGER fiscal_period_kept BEFORE UPDATE OR DELETE ON fiscal_period
  FOR EACH ROW EXECUTE FUNCTION fiscal_period_guard();

-- ---------------------------------------------------------------------------------------------------------------
-- receipts: origin and the imported status
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE receipt
  ADD COLUMN origin text NOT NULL DEFAULT 'capture' CHECK (origin IN ('capture', 'import')),
  DROP CONSTRAINT receipt_status_check,
  ADD CONSTRAINT receipt_status_check
    CHECK (status IN ('inbox', 'needs_review', 'ready', 'booked', 'duplicate', 'rejected', 'imported')),
  -- an imported receipt is born in `inbox` inside the transaction that imports it and ends in `imported`
  ADD CONSTRAINT receipt_origin_status CHECK ((origin = 'import' AND status IN ('inbox', 'imported')) OR (origin = 'capture' AND status <> 'imported'));

-- Same as 0007, plus: an imported receipt is frozen for good (no change at all, no entry link), `imported` is
-- reached only from `inbox` and only by an imported receipt, and the origin never changes.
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
  IF OLD.origin = 'import' THEN
    RAISE EXCEPTION 'marie:receipt_frozen: an imported receipt cannot be changed'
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

-- Lines and files of an imported receipt are written in the transaction that imports it (while the receipt is
-- still in the inbox) and are frozen once it is `imported`.
CREATE OR REPLACE FUNCTION receipt_child_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  parent receipt%ROWTYPE;
  parent_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.receipt_id ELSE NEW.receipt_id END;
  org_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.organization_id ELSE NEW.organization_id END;
BEGIN
  SELECT * INTO parent FROM receipt WHERE organization_id = org_id AND id = parent_id FOR SHARE;
  IF FOUND AND (parent.status IN ('booked', 'imported') OR parent.journal_entry_id IS NOT NULL) THEN
    RAISE EXCEPTION 'marie:receipt_frozen: the lines and files of a booked or imported receipt, or one with a booking draft, cannot be changed'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_TABLE_NAME = 'receipt_file' AND TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'marie:receipt_kept: the files of a receipt cannot be removed or replaced'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
