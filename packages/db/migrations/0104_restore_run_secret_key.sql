-- 0104 restore_run.secret_key_changed: a restore into a fresh installation (before its setup is complete) re-seals the restored values with the
-- MARIE_SECRET_KEY of that installation (ADR-0034, the amendment of 2026-12-20). The old recovery sheet then names a secret key the installation no
-- longer uses; the page asks for a new sheet. The row records whether the restore changed the secret key.
--
-- `restore_last()` also returns when a restore last changed the key (not only whether the newest one did: a later ordinary restore must not hide it); `restore_run_record()` takes it (default false: the restores of before did not change it). Both functions are
-- dropped and made again (a changed result type or argument list cannot be replaced), with the grants of 0102.

ALTER TABLE restore_run ADD COLUMN secret_key_changed boolean NOT NULL DEFAULT false;

DROP FUNCTION public.restore_last();
DROP FUNCTION public.restore_run_record(text, uuid, timestamptz);

-- The newest restore (no row: none was made). For the application role.
CREATE FUNCTION public.restore_last() RETURNS TABLE (finished_at timestamptz, archive_name text, secret_key_changed_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT r.finished_at, r.archive_name, (SELECT max(c.finished_at) FROM public.restore_run c WHERE c.secret_key_changed)
  FROM public.restore_run r ORDER BY r.seq DESC LIMIT 1
$$;

-- A finished restore, written by the backup worker. For the owner role only.
CREATE FUNCTION public.restore_run_record(p_archive_name text, p_requested_by uuid, p_now timestamptz, p_secret_key_changed boolean DEFAULT false) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  INSERT INTO public.restore_run (finished_at, archive_name, requested_by, secret_key_changed) VALUES (p_now, p_archive_name, p_requested_by, p_secret_key_changed)
$$;

REVOKE ALL ON FUNCTION public.restore_last() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.restore_last() TO marie_app;
REVOKE ALL ON FUNCTION public.restore_run_record(text, uuid, timestamptz, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.restore_run_record(text, uuid, timestamptz, boolean) FROM marie_app;
