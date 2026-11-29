-- 0021 import manifest (ADR-0022, section 6): the run records the SHA-256 of the manifest that sealed the export it
-- read. Set when the run starts, never changed afterwards (not while the run is running, not when it is finished).
-- Null for a run that read an export without a manifest (flag --allow-unsealed) and for runs before this migration.

ALTER TABLE import_run
  ADD COLUMN manifest_sha256 text CONSTRAINT import_run_manifest_sha256_format CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$');
COMMENT ON COLUMN import_run.manifest_sha256 IS 'SHA-256 (lower-case hex) of the manifest.json of the export the run read; null when the export was not sealed.';

-- As in 0008, with the manifest hash among the columns that only the insert may set.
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
  IF (NEW.id, NEW.organization_id, NEW.source_system, NEW.cutover_date, NEW.started_at, NEW.started_by_actor_type, NEW.started_by_actor_id, NEW.manifest_sha256)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.source_system, OLD.cutover_date, OLD.started_at, OLD.started_by_actor_type, OLD.started_by_actor_id, OLD.manifest_sha256) THEN
    RAISE EXCEPTION 'marie:import_kept: the origin of an import run cannot be changed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
