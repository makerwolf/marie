-- 0131 backup_keep_days: after how many days old backups are removed (ADR-0034, amendment of 2026-12-30).
--
-- `keep_days`: NULL while nobody chose (the nightly archives follow MARIE_BACKUP_KEEP_DAYS of the host, default 30, and the archives of the web app stay),
-- 0 = never remove any, 1 to 3650 = remove what is older. One value for the archives of the web app (the backup worker removes them) and for those of the
-- nightly job (`deploy/marie backup-cleanup` removes them). Same boundary as 0105: the application role reaches it through the two functions only.

ALTER TABLE backup_setting ADD COLUMN keep_days integer CHECK (keep_days BETWEEN 0 AND 3650);
COMMENT ON TABLE backup_setting IS 'Settings of the installation for backups: whether the nightly backup holds the exports of the old system, and after how many days old backups are removed (ADR-0034). At most one row.';

-- The setting; NULL while none was made.
CREATE FUNCTION public.backup_keep_days_get() RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT (SELECT s.keep_days FROM public.backup_setting s)
$$;

-- Sets it. Raises unless the user owns the installation.
CREATE FUNCTION public.backup_keep_days_set(p_user_id uuid, p_keep_days integer, p_now timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM public.installation i WHERE i.owner_user_id = p_user_id) THEN
    RAISE EXCEPTION 'marie:not_installation_owner: only the owner of the installation may change the backup settings' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO public.backup_setting (keep_days, updated_at, updated_by_user) VALUES (p_keep_days, p_now, p_user_id)
  ON CONFLICT (singleton) DO UPDATE SET keep_days = excluded.keep_days, updated_at = excluded.updated_at, updated_by_user = excluded.updated_by_user;
END
$$;

DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('backup_keep_days_get', 'backup_keep_days_set') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO marie_app', f);
  END LOOP;
END
$$;
