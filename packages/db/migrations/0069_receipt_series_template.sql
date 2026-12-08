-- 0069 receipt series template: a series made in MARIE (docs/adr/0044-recurring-receipts-made-in-marie.md, slice 1).
--
-- A series of 0068 was import-only and write-once. This makes it a template that MARIE makes receipts from:
--
--   * `receipt_series`: origin also `manual`; `kind` (`per_period`: every period has its own document; `standing`: one document for all
--     periods; null: no template yet, makes nothing) and `first_period` (the first period the job makes). Name, description, supplier name, end
--     date, kind and first period can change; `kind` and `first_period` not once a receipt with a period exists. Never deleted;
--   * `receipt_series_version` (+ `_line`): the template, valid from a date. Insert only; a version (with its lines) is deleted only while no
--     receipt names it. A version may carry a document (a contract, a prescription): a file belongs to one receipt OR one series OR one version;
--   * `receipt.series_period` and `series_version_id`: set at insert only. One receipt per period of a series. Origin `series`. Any receipt
--     may join a series once (0068 allowed imported ones only);
--   * `receipt_series_schedule()`: the series the job of the server looks at, across organizations (the job runs without an organization).

ALTER TABLE receipt_series DROP CONSTRAINT receipt_series_origin_check;
ALTER TABLE receipt_series ADD CONSTRAINT receipt_series_origin_check CHECK (origin IN ('import', 'manual'));
ALTER TABLE receipt_series
  ADD COLUMN kind text CHECK (kind IN ('per_period', 'standing')),
  ADD COLUMN first_period date,
  ADD CONSTRAINT receipt_series_manual_has_template CHECK (origin = 'import' OR (kind IS NOT NULL AND first_period IS NOT NULL));

CREATE TABLE receipt_series_version (
  id              uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid        NOT NULL REFERENCES organization (id),
  series_id       uuid        NOT NULL,
  valid_from      date        NOT NULL,
  supplier_name   text        CHECK (length(supplier_name) BETWEEN 1 AND 300),
  supplier_vat_id text        CHECK (length(supplier_vat_id) BETWEEN 1 AND 50),
  currency        char(3)     NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  payment_hints   jsonb       NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payment_hints) = 'object'),
  -- the due date of a receipt is its period plus this many days
  due_days        integer     NOT NULL DEFAULT 0 CHECK (due_days BETWEEN 0 AND 3650),
  -- the document of this version (a contract, a prescription); a file belongs to one receipt, one series or one version
  file_id         uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by_actor_type text  NOT NULL DEFAULT app_actor_type(),
  created_by_actor_id   text  NOT NULL DEFAULT app_actor_id(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, series_id, valid_from),
  UNIQUE (organization_id, file_id),
  FOREIGN KEY (organization_id, series_id) REFERENCES receipt_series (organization_id, id),
  FOREIGN KEY (organization_id, file_id) REFERENCES file (organization_id, id)
);

CREATE TABLE receipt_series_version_line (
  id              uuid    PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid    NOT NULL REFERENCES organization (id),
  version_id      uuid    NOT NULL,
  position        integer NOT NULL CHECK (position >= 1),
  description     text    NOT NULL CHECK (length(description) BETWEEN 1 AND 300),
  account_id      uuid,
  tax_code        text    CHECK (length(tax_code) BETWEEN 1 AND 100),
  net             bigint  NOT NULL,
  tax             bigint  NOT NULL DEFAULT 0,
  UNIQUE (organization_id, version_id, position),
  FOREIGN KEY (organization_id, version_id) REFERENCES receipt_series_version (organization_id, id),
  FOREIGN KEY (organization_id, account_id) REFERENCES account (organization_id, id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['receipt_series_version', 'receipt_series_version_line'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
  END LOOP;
END
$$;

ALTER TABLE receipt ADD COLUMN series_period date, ADD COLUMN series_version_id uuid;
ALTER TABLE receipt ADD CONSTRAINT receipt_series_version_fk FOREIGN KEY (organization_id, series_version_id) REFERENCES receipt_series_version (organization_id, id);
ALTER TABLE receipt ADD CONSTRAINT receipt_series_period_pair CHECK ((series_period IS NULL) = (series_version_id IS NULL));
ALTER TABLE receipt ADD CONSTRAINT receipt_series_period_in_series CHECK (series_period IS NULL OR series_id IS NOT NULL);
ALTER TABLE receipt DROP CONSTRAINT receipt_origin_check;
ALTER TABLE receipt ADD CONSTRAINT receipt_origin_check CHECK (origin IN ('capture', 'import', 'series'));
ALTER TABLE receipt ADD CONSTRAINT receipt_origin_series_period CHECK (origin <> 'series' OR series_period IS NOT NULL);
CREATE UNIQUE INDEX receipt_one_per_series_period ON receipt (organization_id, series_id, series_period) WHERE series_period IS NOT NULL;
CREATE INDEX receipt_by_series_version ON receipt (organization_id, series_version_id) WHERE series_version_id IS NOT NULL;

-- The guard of the series: insert as before (a file belongs to one owner), update only the fields a person may change.
CREATE OR REPLACE FUNCTION receipt_series_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.file_id IS NOT NULL AND (
         EXISTS (SELECT FROM receipt_file rf WHERE rf.organization_id = NEW.organization_id AND rf.file_id = NEW.file_id)
         OR EXISTS (SELECT FROM receipt_series_version v WHERE v.organization_id = NEW.organization_id AND v.file_id = NEW.file_id)) THEN
      RAISE EXCEPTION 'marie:receipt_kept: this file belongs to a receipt or a template version already' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'marie:receipt_kept: a receipt series is never deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.id, NEW.organization_id, NEW.interval_months, NEW.start_date, NEW.origin, NEW.file_id, NEW.created_at, NEW.created_by_actor_type, NEW.created_by_actor_id)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.interval_months, OLD.start_date, OLD.origin, OLD.file_id, OLD.created_at, OLD.created_by_actor_type, OLD.created_by_actor_id) THEN
    RAISE EXCEPTION 'marie:receipt_kept: only the name, description, supplier, end, kind and first period of a receipt series change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.kind, NEW.first_period) IS DISTINCT FROM (OLD.kind, OLD.first_period)
     AND EXISTS (SELECT FROM receipt r WHERE r.organization_id = OLD.organization_id AND r.series_id = OLD.id AND r.series_period IS NOT NULL) THEN
    RAISE EXCEPTION 'marie:receipt_kept: the kind and the first period of a receipt series do not change once it has made a receipt' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION receipt_file_not_series_file() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF EXISTS (SELECT FROM receipt_series s WHERE s.organization_id = NEW.organization_id AND s.file_id = NEW.file_id)
     OR EXISTS (SELECT FROM receipt_series_version v WHERE v.organization_id = NEW.organization_id AND v.file_id = NEW.file_id) THEN
    RAISE EXCEPTION 'marie:receipt_kept: this file belongs to a receipt series already' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;

-- A version is written once; it goes only while no receipt names it. Its file belongs to it alone.
CREATE FUNCTION receipt_series_version_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.file_id IS NOT NULL AND (
         EXISTS (SELECT FROM receipt_file rf WHERE rf.organization_id = NEW.organization_id AND rf.file_id = NEW.file_id)
         OR EXISTS (SELECT FROM receipt_series s WHERE s.organization_id = NEW.organization_id AND s.file_id = NEW.file_id)) THEN
      RAISE EXCEPTION 'marie:receipt_kept: this file belongs to a receipt or a receipt series already' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT FROM receipt r WHERE r.organization_id = OLD.organization_id AND r.series_version_id = OLD.id) THEN
      RAISE EXCEPTION 'marie:receipt_kept: a template version that a receipt names is never deleted' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'marie:receipt_kept: a template version is never changed' USING ERRCODE = 'integrity_constraint_violation';
END
$$;
CREATE TRIGGER receipt_series_version_guard BEFORE INSERT OR UPDATE OR DELETE ON receipt_series_version
  FOR EACH ROW EXECUTE FUNCTION receipt_series_version_guard();
CREATE TRIGGER receipt_series_version_truncate BEFORE TRUNCATE ON receipt_series_version FOR EACH STATEMENT EXECUTE FUNCTION receipt_reject_truncate();

CREATE FUNCTION receipt_series_version_line_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  version_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.version_id ELSE NEW.version_id END;
  org_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.organization_id ELSE NEW.organization_id END;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'marie:receipt_kept: a template line is never changed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF EXISTS (SELECT FROM receipt r WHERE r.organization_id = org_id AND r.series_version_id = version_id) THEN
    RAISE EXCEPTION 'marie:receipt_kept: the lines of a template version that a receipt names do not change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
CREATE TRIGGER receipt_series_version_line_guard BEFORE INSERT OR UPDATE OR DELETE ON receipt_series_version_line
  FOR EACH ROW EXECUTE FUNCTION receipt_series_version_line_guard();
CREATE TRIGGER receipt_series_version_line_truncate BEFORE TRUNCATE ON receipt_series_version_line FOR EACH STATEMENT EXECUTE FUNCTION receipt_reject_truncate();

GRANT SELECT, INSERT, DELETE ON receipt_series_version, receipt_series_version_line TO marie_app;
GRANT UPDATE (name, description, supplier_name, end_date, kind, first_period) ON receipt_series TO marie_app;

-- The job of the server finds the series that can make receipts across organizations: the application role reads one organization at a time,
-- so, as for the bank fetch (0050), one narrow SECURITY DEFINER function owned by the owner role. It returns two ids and nothing else.
DO $$
DECLARE
  owner_role name := current_user;
BEGIN
  EXECUTE format('CREATE POLICY definer_select ON public.receipt_series FOR SELECT TO %I USING (true)', owner_role);
  EXECUTE format('CREATE POLICY definer_select ON public.receipt_series_version FOR SELECT TO %I USING (true)', owner_role);
END
$$;

CREATE FUNCTION public.receipt_series_schedule()
RETURNS TABLE (organization_id uuid, series_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT s.organization_id, s.id
  FROM public.receipt_series s
  WHERE s.kind IS NOT NULL AND s.first_period IS NOT NULL
    AND EXISTS (SELECT FROM public.receipt_series_version v WHERE v.organization_id = s.organization_id AND v.series_id = s.id)
  ORDER BY s.organization_id, s.id
$$;
COMMENT ON FUNCTION public.receipt_series_schedule() IS 'The receipt series that have a kind, a first period and a template, across organizations; for the job of the server (ADR-0044). Returns two ids.';
REVOKE ALL ON FUNCTION public.receipt_series_schedule() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.receipt_series_schedule() TO marie_app;

-- The receipt guard of 0068 with two changes: the period and the template version of a receipt never change, and any receipt joins a series (once).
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

  -- The period and the template version of a receipt that a series made are set at insert and never change (0069).
  IF (NEW.series_period, NEW.series_version_id) IS DISTINCT FROM (OLD.series_period, OLD.series_version_id) THEN
    RAISE EXCEPTION 'marie:receipt_frozen: the period of a receipt of a series never changes'
      USING ERRCODE = 'integrity_constraint_violation';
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
