-- 0006 filing: stored returns and the lock of a filed period (DATA_MODEL 9, ADR-0010).
--
-- A filing is the snapshot of a computed return: its lines and, for every line, the
-- journal lines behind it. Rules enforced here, not only in application code:
--   * lines and sources of a filing never change after they were inserted, and are
--     only inserted while the filing is `prepared`;
--   * a filing's own columns change only along prepared -> submitted | discarded and
--     submitted -> superseded; nothing is ever deleted or truncated;
--   * at most one prepared or submitted filing per organization, form and period;
--   * a submitted filing locks its period: an entry with a tax line whose tax point
--     (or, without one, entry date) lies in a submitted filing's period cannot be
--     posted. Reversals are entries and are covered by the same rule.
--
-- Concurrency: marking a filing as submitted and posting an entry into its period
-- both take the row lock on journal_head first (ledger_lock). They queue; whichever
-- is second sees the other's committed result (READ COMMITTED takes a new snapshot
-- per statement).

-- Takes the row lock on the journal head of the current organization, the same lock
-- the posting trigger takes when it hands out the next sequence number. SECURITY
-- DEFINER because the application role may not lock rows of journal_head itself.
CREATE FUNCTION ledger_lock() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS
$$
BEGIN
  IF app_current_org() IS NULL THEN
    RAISE EXCEPTION 'marie:no_organization: app.organization_id is not set' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM 1 FROM journal_head WHERE organization_id = app_current_org() FOR UPDATE;
END
$$;

CREATE TABLE filing (
  id                         uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id            uuid        NOT NULL REFERENCES organization (id),
  form_key                   text        NOT NULL CHECK (length(form_key) BETWEEN 1 AND 100),
  form_version               text        NOT NULL CHECK (length(form_version) BETWEEN 1 AND 100),
  period_kind                text        NOT NULL CHECK (period_kind IN ('month', 'quarter')),
  -- both inclusive
  period_start               date        NOT NULL,
  period_end                 date        NOT NULL,
  status                     text        NOT NULL DEFAULT 'prepared'
                             CHECK (status IN ('prepared', 'submitted', 'superseded', 'discarded')),
  prepared_at                timestamptz NOT NULL DEFAULT now(),
  prepared_by_actor_type     text        NOT NULL,
  prepared_by_actor_id       text        NOT NULL,
  -- the date the user says the return was submitted; marked_* is when and by whom MARIE was told
  submitted_on               date,
  marked_submitted_at        timestamptz,
  marked_submitted_by_actor_type text,
  marked_submitted_by_actor_id   text,
  submission_reference       text        CHECK (length(submission_reference) BETWEEN 1 AND 200),
  superseded_at              timestamptz,
  discarded_at               timestamptz,
  corrects_filing_id         uuid,
  -- what the country module returned besides the lines (estimates), and the warnings of the computation
  summary                    jsonb       NOT NULL,
  diagnostics                jsonb       NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, corrects_filing_id) REFERENCES filing (organization_id, id),
  CHECK (period_end >= period_start),
  CHECK (corrects_filing_id IS NULL OR corrects_filing_id <> id),
  CONSTRAINT filing_status_fields CHECK (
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
  )
);
-- One live filing per period. Superseded and discarded ones are history and do not count.
CREATE UNIQUE INDEX filing_one_live_per_period ON filing (organization_id, form_key, period_start, period_end)
  WHERE status IN ('prepared', 'submitted');
CREATE INDEX filing_by_period ON filing (organization_id, period_start, period_end);

CREATE TABLE filing_line (
  id              uuid    PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid    NOT NULL REFERENCES organization (id),
  filing_id       uuid    NOT NULL,
  position        integer NOT NULL CHECK (position >= 1),
  line_key        text    NOT NULL CHECK (length(line_key) BETWEEN 1 AND 100),
  label           text,
  -- minor units; a line that nets to zero is stored too, so its journal lines stay visible
  amount          bigint  NOT NULL,
  -- ledger: the sum of booked lines; derived: computed by the form's own rules (no journal line behind it)
  origin          text    NOT NULL CHECK (origin IN ('ledger', 'derived')),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, filing_id, line_key),
  UNIQUE (organization_id, filing_id, position),
  FOREIGN KEY (organization_id, filing_id) REFERENCES filing (organization_id, id)
);

-- The journal lines a figure is made of: the real link between a number on a form and the ledger.
CREATE TABLE filing_line_source (
  id              uuid    PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid    NOT NULL REFERENCES organization (id),
  filing_line_id  uuid    NOT NULL,
  ordinal         integer NOT NULL CHECK (ordinal >= 1),
  journal_line_id uuid    NOT NULL,
  side            text    NOT NULL CHECK (side IN ('output', 'input')),
  amount_type     text    NOT NULL CHECK (amount_type IN ('base', 'tax')),
  -- what this journal line adds to the figure, signed minor units
  amount          bigint  NOT NULL CHECK (amount <> 0),
  UNIQUE (organization_id, filing_line_id, ordinal),
  FOREIGN KEY (organization_id, filing_line_id) REFERENCES filing_line (organization_id, id),
  FOREIGN KEY (organization_id, journal_line_id) REFERENCES journal_line (organization_id, id)
);
CREATE INDEX filing_line_source_by_journal_line ON filing_line_source (organization_id, journal_line_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['filing', 'filing_line', 'filing_line_source'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
  END LOOP;
END
$$;

-- Inserts: a filing starts as `prepared`, by the actor of the transaction, and a correction
-- points at a superseded filing of the same form and period.
-- Updates: only the allowed transitions; everything that is the snapshot stays as it was.
-- Deletes: never.
CREATE FUNCTION filing_guard() RETURNS trigger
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
  IF (NEW.id, NEW.organization_id, NEW.form_key, NEW.form_version, NEW.period_kind, NEW.period_start, NEW.period_end,
      NEW.prepared_at, NEW.prepared_by_actor_type, NEW.prepared_by_actor_id, NEW.corrects_filing_id, NEW.summary, NEW.diagnostics)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.form_key, OLD.form_version, OLD.period_kind, OLD.period_start, OLD.period_end,
      OLD.prepared_at, OLD.prepared_by_actor_type, OLD.prepared_by_actor_id, OLD.corrects_filing_id, OLD.summary, OLD.diagnostics) THEN
    RAISE EXCEPTION 'marie:filing_frozen: the snapshot of a filing cannot change'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF NEW.status = OLD.status THEN
    RAISE EXCEPTION 'marie:filing_frozen: only the status of a filing can change'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NOT ((OLD.status = 'prepared' AND NEW.status IN ('submitted', 'discarded'))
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

  IF NEW.status = 'submitted' THEN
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
CREATE TRIGGER filing_guard BEFORE INSERT OR UPDATE OR DELETE ON filing
  FOR EACH ROW EXECUTE FUNCTION filing_guard();

-- Lines and sources: written once, while the filing is still prepared. The parent is locked
-- FOR SHARE so a line cannot slip in while the filing is being submitted in another transaction.
CREATE FUNCTION filing_snapshot_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  parent_status text;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'marie:filing_frozen: lines and sources of a filing cannot be changed or deleted'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_TABLE_NAME = 'filing_line' THEN
    SELECT f.status INTO parent_status FROM filing f
      WHERE f.organization_id = NEW.organization_id AND f.id = NEW.filing_id FOR SHARE;
  ELSE
    SELECT f.status INTO parent_status FROM filing_line l JOIN filing f ON f.organization_id = l.organization_id AND f.id = l.filing_id
      WHERE l.organization_id = NEW.organization_id AND l.id = NEW.filing_line_id FOR SHARE OF f;
  END IF;
  IF parent_status IS DISTINCT FROM 'prepared' THEN
    RAISE EXCEPTION 'marie:filing_frozen: lines can only be added while the filing is prepared'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER filing_line_guard BEFORE INSERT OR UPDATE OR DELETE ON filing_line
  FOR EACH ROW EXECUTE FUNCTION filing_snapshot_guard();
CREATE TRIGGER filing_line_source_guard BEFORE INSERT OR UPDATE OR DELETE ON filing_line_source
  FOR EACH ROW EXECUTE FUNCTION filing_snapshot_guard();

CREATE FUNCTION filing_reject_truncate() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  RAISE EXCEPTION 'marie:filing_kept: % cannot be truncated', TG_TABLE_NAME
    USING ERRCODE = 'integrity_constraint_violation';
END
$$;
CREATE TRIGGER filing_truncate BEFORE TRUNCATE ON filing FOR EACH STATEMENT EXECUTE FUNCTION filing_reject_truncate();
CREATE TRIGGER filing_line_truncate BEFORE TRUNCATE ON filing_line FOR EACH STATEMENT EXECUTE FUNCTION filing_reject_truncate();
CREATE TRIGGER filing_line_source_truncate BEFORE TRUNCATE ON filing_line_source FOR EACH STATEMENT EXECUTE FUNCTION filing_reject_truncate();

-- The period lock. Fires before the posting trigger of 0003 (triggers run in name order) so the
-- journal head is locked before the check; the check then sees every filing committed before the lock
-- was granted. Only the draft -> posted transition matters: posted entries and their lines are frozen,
-- and a draft is not in the books. A line counts when it has tax fields and its tax point date (its entry's date
-- if it has none, which the return reports as a problem) lies in the period of a submitted filing.
CREATE FUNCTION journal_entry_filing_lock() RETURNS trigger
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
    RAISE EXCEPTION 'marie:period_filed: the tax period % to % was filed (% %); start a correction before posting into it',
      hit.period_start, hit.period_end, hit.form_key, hit.form_version
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER journal_entry_filing_lock BEFORE UPDATE ON journal_entry
  FOR EACH ROW WHEN (OLD.status = 'draft' AND NEW.status = 'posted')
  EXECUTE FUNCTION journal_entry_filing_lock();

GRANT SELECT, INSERT, UPDATE ON filing TO marie_app;
GRANT SELECT, INSERT ON filing_line, filing_line_source TO marie_app;
