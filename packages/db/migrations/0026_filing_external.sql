-- 0026 filing_external: a VAT period that was filed in another system (ADR-0022, section 4).
--
-- A person who moves to MARIE during a year has already filed some periods of that year from the old system.
-- MARIE records such a period as an *external* filing: status `submitted`, no lines and no figures. MARIE does
-- not know what was filed and trusts the person's word. The period lock (0006) treats it like any submitted
-- filing, because it looks at the status only.
--
-- Rules enforced here, not only in application code:
--   * `origin` is `marie` (computed by MARIE, as before) or `external`;
--   * an external filing starts as `submitted` (never `prepared`), corrects nothing, has no lines or sources,
--     can never be superseded, and can only be withdrawn: submitted -> discarded, with a reason, kept;
--   * the existing guards for filings of MARIE do not change.
-- Existing rows get the origin `marie` and satisfy the new constraint, because its branch for `marie` is the old one.

ALTER TABLE filing ADD COLUMN origin text NOT NULL DEFAULT 'marie' CHECK (origin IN ('marie', 'external'));
-- What the person wrote when recording the period (external filings only), and why they withdrew the record.
ALTER TABLE filing ADD COLUMN external_note text CHECK (length(external_note) BETWEEN 1 AND 2000);
ALTER TABLE filing ADD COLUMN withdrawn_reason text CHECK (length(withdrawn_reason) BETWEEN 1 AND 2000);

ALTER TABLE filing DROP CONSTRAINT filing_status_fields;
ALTER TABLE filing ADD CONSTRAINT filing_status_fields CHECK (
  (origin = 'marie' AND external_note IS NULL AND withdrawn_reason IS NULL AND (
    (status = 'prepared' AND submitted_on IS NULL AND marked_submitted_at IS NULL AND marked_submitted_by_actor_type IS NULL
       AND marked_submitted_by_actor_id IS NULL AND submission_reference IS NULL AND superseded_at IS NULL AND discarded_at IS NULL)
    OR
    (status = 'submitted' AND submitted_on IS NOT NULL AND marked_submitted_at IS NOT NULL AND marked_submitted_by_actor_type IS NOT NULL
       AND marked_submitted_by_actor_id IS NOT NULL AND superseded_at IS NULL AND discarded_at IS NULL)
    OR
    (status = 'superseded' AND submitted_on IS NOT NULL AND marked_submitted_at IS NOT NULL AND marked_submitted_by_actor_type IS NOT NULL
       AND marked_submitted_by_actor_id IS NOT NULL AND superseded_at IS NOT NULL AND discarded_at IS NULL)
    OR
    (status = 'discarded' AND submitted_on IS NULL AND marked_submitted_at IS NULL AND marked_submitted_by_actor_type IS NULL
       AND marked_submitted_by_actor_id IS NULL AND submission_reference IS NULL AND superseded_at IS NULL AND discarded_at IS NOT NULL)
  ))
  OR
  (origin = 'external' AND corrects_filing_id IS NULL AND superseded_at IS NULL
    AND submitted_on IS NOT NULL AND marked_submitted_at IS NOT NULL AND marked_submitted_by_actor_type IS NOT NULL
    AND marked_submitted_by_actor_id IS NOT NULL AND (
    (status = 'submitted' AND discarded_at IS NULL AND withdrawn_reason IS NULL)
    OR
    (status = 'discarded' AND discarded_at IS NOT NULL AND withdrawn_reason IS NOT NULL)
  ))
);

-- Inserts: a filing of MARIE starts as `prepared`; an external one starts as `submitted`, by the actor of the
-- transaction, under the ledger lock (like marking a filing as submitted), and no other submitted filing of the
-- form may overlap its period.
-- Updates: only the allowed transitions; an external filing can only be withdrawn.
CREATE OR REPLACE FUNCTION filing_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  target filing%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'marie:filing_kept: filings are never deleted'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.origin = 'external' THEN
      IF NEW.status <> 'submitted' THEN
        RAISE EXCEPTION 'marie:filing_transition: a filing recorded as filed elsewhere starts as submitted'
          USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      IF app_actor_type() IS NULL OR app_actor_id() IS NULL
         OR NEW.prepared_by_actor_type <> app_actor_type() OR NEW.prepared_by_actor_id <> app_actor_id()
         OR NEW.marked_submitted_by_actor_type IS DISTINCT FROM app_actor_type()
         OR NEW.marked_submitted_by_actor_id IS DISTINCT FROM app_actor_id() THEN
        RAISE EXCEPTION 'marie:actor_missing: a filing is recorded by the actor of the transaction'
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      PERFORM ledger_lock();
      IF EXISTS (
        SELECT FROM filing o
        WHERE o.organization_id = NEW.organization_id AND o.form_key = NEW.form_key AND o.status = 'submitted'
          AND o.period_start <= NEW.period_end AND NEW.period_start <= o.period_end
      ) THEN
        RAISE EXCEPTION 'marie:filing_overlap: a submitted filing of this form already covers part of the period'
          USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      NEW.marked_submitted_at := now();
      RETURN NEW;
    END IF;
    IF NEW.status <> 'prepared' THEN
      RAISE EXCEPTION 'marie:filing_transition: a filing starts as prepared'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF app_actor_type() IS NULL OR app_actor_id() IS NULL
       OR NEW.prepared_by_actor_type <> app_actor_type() OR NEW.prepared_by_actor_id <> app_actor_id() THEN
      RAISE EXCEPTION 'marie:actor_missing: a filing is prepared by the actor of the transaction'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.corrects_filing_id IS NOT NULL THEN
      SELECT * INTO target FROM filing WHERE organization_id = NEW.organization_id AND id = NEW.corrects_filing_id;
      IF NOT FOUND OR target.status <> 'superseded' OR target.form_key <> NEW.form_key
         OR target.period_start <> NEW.period_start OR target.period_end <> NEW.period_end THEN
        RAISE EXCEPTION 'marie:filing_correction: a correction must point at a superseded filing of the same form and period'
          USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE
  IF (NEW.id, NEW.organization_id, NEW.origin, NEW.external_note, NEW.form_key, NEW.form_version, NEW.period_kind, NEW.period_start, NEW.period_end,
      NEW.prepared_at, NEW.prepared_by_actor_type, NEW.prepared_by_actor_id, NEW.corrects_filing_id, NEW.summary, NEW.diagnostics)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.origin, OLD.external_note, OLD.form_key, OLD.form_version, OLD.period_kind, OLD.period_start, OLD.period_end,
      OLD.prepared_at, OLD.prepared_by_actor_type, OLD.prepared_by_actor_id, OLD.corrects_filing_id, OLD.summary, OLD.diagnostics) THEN
    RAISE EXCEPTION 'marie:filing_frozen: the snapshot of a filing cannot change'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF NEW.status = OLD.status THEN
    RAISE EXCEPTION 'marie:filing_frozen: only the status of a filing can change'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.origin = 'external' THEN
    IF NOT (OLD.status = 'submitted' AND NEW.status = 'discarded') THEN
      RAISE EXCEPTION 'marie:filing_transition: a % filing recorded as filed elsewhere cannot become %', OLD.status, NEW.status
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  ELSIF NOT ((OLD.status = 'prepared' AND NEW.status IN ('submitted', 'discarded'))
          OR (OLD.status = 'submitted' AND NEW.status = 'superseded')) THEN
    RAISE EXCEPTION 'marie:filing_transition: a % filing cannot become %', OLD.status, NEW.status
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- what the earlier status recorded stays
  IF (NEW.submitted_on IS DISTINCT FROM OLD.submitted_on AND OLD.submitted_on IS NOT NULL)
     OR (OLD.marked_submitted_at IS NOT NULL
         AND (NEW.marked_submitted_at, NEW.marked_submitted_by_actor_type, NEW.marked_submitted_by_actor_id, NEW.submission_reference)
             IS DISTINCT FROM
             (OLD.marked_submitted_at, OLD.marked_submitted_by_actor_type, OLD.marked_submitted_by_actor_id, OLD.submission_reference)) THEN
    RAISE EXCEPTION 'marie:filing_frozen: the submission of a filing cannot change'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF OLD.origin = 'external' THEN
    -- Withdrawing unlocks the period: serialise with posting like every other change of status.
    PERFORM ledger_lock();
    NEW.discarded_at := now();
  ELSIF NEW.status = 'submitted' THEN
    -- Serialises with posting; no other submitted filing of the form may overlap.
    PERFORM ledger_lock();
    IF EXISTS (
      SELECT FROM filing o
      WHERE o.organization_id = NEW.organization_id AND o.id <> NEW.id AND o.form_key = NEW.form_key AND o.status = 'submitted'
        AND o.period_start <= NEW.period_end AND NEW.period_start <= o.period_end
    ) THEN
      RAISE EXCEPTION 'marie:filing_overlap: a submitted filing of this form already covers part of the period'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF app_actor_type() IS NULL OR app_actor_id() IS NULL
       OR NEW.marked_submitted_by_actor_type <> app_actor_type() OR NEW.marked_submitted_by_actor_id <> app_actor_id() THEN
      RAISE EXCEPTION 'marie:actor_missing: a filing is marked as submitted by the actor of the transaction'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW.marked_submitted_at := now();
  ELSIF NEW.status = 'superseded' THEN
    NEW.superseded_at := now();
  ELSE
    NEW.discarded_at := now();
  END IF;
  RETURN NEW;
END
$$;

-- Lines and sources: written once, while the filing of MARIE is still prepared. An external filing has none, ever.
CREATE OR REPLACE FUNCTION filing_snapshot_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  parent_status text;
  parent_origin text;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'marie:filing_frozen: lines and sources of a filing cannot be changed or deleted'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_TABLE_NAME = 'filing_line' THEN
    SELECT f.status, f.origin INTO parent_status, parent_origin FROM filing f
      WHERE f.organization_id = NEW.organization_id AND f.id = NEW.filing_id FOR SHARE;
  ELSE
    SELECT f.status, f.origin INTO parent_status, parent_origin FROM filing_line l JOIN filing f ON f.organization_id = l.organization_id AND f.id = l.filing_id
      WHERE l.organization_id = NEW.organization_id AND l.id = NEW.filing_line_id FOR SHARE OF f;
  END IF;
  IF parent_origin IS NOT DISTINCT FROM 'external' THEN
    RAISE EXCEPTION 'marie:filing_frozen: a filing recorded as filed elsewhere has no lines'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF parent_status IS DISTINCT FROM 'prepared' THEN
    RAISE EXCEPTION 'marie:filing_frozen: lines can only be added while the filing is prepared'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;

-- The period lock of 0006, with a message that does not claim MARIE computed the return when it was filed elsewhere.
-- It looks at the status only, so an external filing locks its period exactly like a submitted one of MARIE.
CREATE OR REPLACE FUNCTION journal_entry_filing_lock() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  hit filing%ROWTYPE;
BEGIN
  PERFORM ledger_lock();
  SELECT f.* INTO hit FROM filing f
    WHERE f.organization_id = NEW.organization_id AND f.status = 'submitted'
      AND EXISTS (
        SELECT FROM journal_line l
        WHERE l.organization_id = NEW.organization_id AND l.entry_id = NEW.id AND l.tax_code IS NOT NULL
          AND coalesce(l.tax_point_date, NEW.entry_date) BETWEEN f.period_start AND f.period_end)
    LIMIT 1;
  IF FOUND THEN
    IF hit.origin = 'external' THEN
      RAISE EXCEPTION 'marie:period_filed: the tax period % to % was filed in another system on %; nothing can be posted into it unless that record is withdrawn',
        hit.period_start, hit.period_end, hit.submitted_on
        USING ERRCODE = 'check_violation';
    END IF;
    RAISE EXCEPTION 'marie:period_filed: the tax period % to % was filed (% %); start a correction before posting into it',
      hit.period_start, hit.period_end, hit.form_key, hit.form_version
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
