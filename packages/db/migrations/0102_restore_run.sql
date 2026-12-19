-- 0102 restore_run: the record of restores made from the web app (slice 2 of the backup page, ADR-0034).
--
-- One row per finished restore, written by the backup worker into the restored database before it replaces the live one (so the row is part of the
-- database the installation runs on afterwards). Append-only. Like `backup_run` (0053) it belongs to the installation, not to an organization: the
-- application role has no privilege on the table, row-level security is forced and only the migration owner has a policy. The application reads the
-- newest row through `restore_last()`; the worker (owner role) writes through `restore_run_record()`.
--
-- `requested_by` is a person's id in the database the restore ran from, not a reference: the person need not exist in the restored database.

CREATE TABLE restore_run (
  seq          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  finished_at  timestamptz NOT NULL DEFAULT now(),
  archive_name text        NOT NULL CHECK (length(btrim(archive_name)) BETWEEN 1 AND 255),
  requested_by uuid
);
COMMENT ON TABLE restore_run IS 'Restores made from the web app, recorded by the backup worker in the restored database; append-only (ADR-0034).';

ALTER TABLE restore_run ENABLE ROW LEVEL SECURITY;
ALTER TABLE restore_run FORCE ROW LEVEL SECURITY;
REVOKE ALL ON restore_run FROM PUBLIC;
REVOKE ALL ON restore_run FROM marie_app;
DO $$
BEGIN
  EXECUTE format('CREATE POLICY definer_only ON restore_run TO %I USING (true) WITH CHECK (true)', current_user);
END
$$;

CREATE TRIGGER restore_run_guard BEFORE UPDATE OR DELETE ON restore_run FOR EACH ROW EXECUTE FUNCTION public.backup_append_only();
CREATE TRIGGER restore_run_truncate BEFORE TRUNCATE ON restore_run FOR EACH STATEMENT EXECUTE FUNCTION public.backup_append_only();

-- The newest restore (no row: none was made). For the application role.
CREATE FUNCTION public.restore_last() RETURNS TABLE (finished_at timestamptz, archive_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT r.finished_at, r.archive_name FROM public.restore_run r ORDER BY r.seq DESC LIMIT 1
$$;

-- A finished restore, written by the backup worker. For the owner role only.
CREATE FUNCTION public.restore_run_record(p_archive_name text, p_requested_by uuid, p_now timestamptz) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  INSERT INTO public.restore_run (finished_at, archive_name, requested_by) VALUES (p_now, p_archive_name, p_requested_by)
$$;

REVOKE ALL ON FUNCTION public.restore_last() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.restore_last() TO marie_app;
REVOKE ALL ON FUNCTION public.restore_run_record(text, uuid, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.restore_run_record(text, uuid, timestamptz) FROM marie_app;
