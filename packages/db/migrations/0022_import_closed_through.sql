-- 0022 closed years of an import (ADR-0022, section 1): the run records the last year it imports as closed. Set when
-- the run starts, never changed afterwards (not while the run is running, not when it is finished). Null: no year is
-- closed by the run, or the run did not say (runs before this migration).

ALTER TABLE import_run
  ADD COLUMN closed_through_year integer CONSTRAINT import_run_closed_through_year_range CHECK (closed_through_year BETWEEN 2000 AND 2100);
COMMENT ON COLUMN import_run.closed_through_year IS 'The last year the run imports as closed and for good; null when it closes none or did not say.';

-- As in 0021, with the closed-through year among the columns that only the insert may set.
CREATE OR REPLACE FUNCTION import_run_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'marie:import_kept: import runs are never deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.status <> 'running' THEN
    RAISE EXCEPTION 'marie:import_kept: a finished import run cannot be changed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.id, NEW.organization_id, NEW.source_system, NEW.cutover_date, NEW.started_at, NEW.started_by_actor_type, NEW.started_by_actor_id, NEW.manifest_sha256, NEW.closed_through_year)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.source_system, OLD.cutover_date, OLD.started_at, OLD.started_by_actor_type, OLD.started_by_actor_id, OLD.manifest_sha256, OLD.closed_through_year) THEN
    RAISE EXCEPTION 'marie:import_kept: the origin of an import run cannot be changed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
