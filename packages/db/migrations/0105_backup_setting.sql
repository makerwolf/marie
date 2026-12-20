-- 0105 backup_setting: a setting of the installation for the nightly backup (ADR-0034, amendment of 2026-12-20).
--
-- `nightly_include_import`: whether the scheduled backup of a server set up with the Proxmox files (`deploy/proxmox/nightly-backup.sh`, which calls
-- `deploy/marie backup --scheduled`) takes the exports of the old system along. Default false: every nightly archive would hold a full copy.
--
-- Like `installation` (0053) the table belongs to the installation, not to an organization, and `installation` itself refuses every UPDATE, so this is a
-- table of its own: one row at most, none meaning the default. The application role has no privilege on it, row-level security is forced and only the
-- migration owner (thereby its SECURITY DEFINER functions) has a policy. The application reads through `backup_setting_get()` and writes through
-- `backup_setting_set()`, which raises unless the given user owns the installation. The operator command that asks the setting runs as the owner role
-- and uses `backup_setting_get()` too.

CREATE TABLE backup_setting (
  singleton              boolean     PRIMARY KEY DEFAULT true CHECK (singleton),
  nightly_include_import boolean     NOT NULL DEFAULT false,
  updated_at             timestamptz NOT NULL DEFAULT now(),
  updated_by_user        uuid        REFERENCES app_user (id)
);
COMMENT ON TABLE backup_setting IS 'Settings of the installation for backups: whether the nightly backup holds the exports of the old system (ADR-0034). At most one row.';

ALTER TABLE backup_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE backup_setting FORCE ROW LEVEL SECURITY;
REVOKE ALL ON backup_setting FROM PUBLIC;
REVOKE ALL ON backup_setting FROM marie_app;
DO $$
BEGIN
  EXECUTE format('CREATE POLICY definer_only ON backup_setting TO %I USING (true) WITH CHECK (true)', current_user);
END
$$;

-- The setting; false while none was made.
CREATE FUNCTION public.backup_setting_get() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce((SELECT s.nightly_include_import FROM public.backup_setting s), false)
$$;

-- Sets it. Raises unless the user owns the installation.
CREATE FUNCTION public.backup_setting_set(p_user_id uuid, p_nightly_include_import boolean, p_now timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM public.installation i WHERE i.owner_user_id = p_user_id) THEN
    RAISE EXCEPTION 'marie:not_installation_owner: only the owner of the installation may change the backup settings' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO public.backup_setting (nightly_include_import, updated_at, updated_by_user) VALUES (coalesce(p_nightly_include_import, false), p_now, p_user_id)
  ON CONFLICT (singleton) DO UPDATE SET nightly_include_import = excluded.nightly_include_import, updated_at = excluded.updated_at, updated_by_user = excluded.updated_by_user;
END
$$;

DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('backup_setting_get', 'backup_setting_set') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO marie_app', f);
  END LOOP;
END
$$;
