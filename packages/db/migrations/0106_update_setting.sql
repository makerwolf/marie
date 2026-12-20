-- 0106 update_setting: a setting of the installation for the look at new releases (ADR-0064).
--
-- `check_enabled`: whether the server asks GitHub for the newest release (one request at its start, then once a day, and when the installation owner
-- asks). Default true; the page "Aktualisierung" says what leaves the server and offers the switch.
--
-- Built like `backup_setting` (0105): the table belongs to the installation, not to an organization; the application role has no privilege on it, row-level
-- security is forced and only the migration owner (thereby its SECURITY DEFINER functions) has a policy. One row at most, none meaning the default.
-- The application reads through `update_setting_get()` and writes through `update_setting_set()`, which raises unless the given user owns the installation.

CREATE TABLE update_setting (
  singleton     boolean     PRIMARY KEY DEFAULT true CHECK (singleton),
  check_enabled boolean     NOT NULL DEFAULT true,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by_user uuid      REFERENCES app_user (id)
);
COMMENT ON TABLE update_setting IS 'Settings of the installation for updates: whether the server looks for new releases (ADR-0064). At most one row.';

ALTER TABLE update_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE update_setting FORCE ROW LEVEL SECURITY;
REVOKE ALL ON update_setting FROM PUBLIC;
REVOKE ALL ON update_setting FROM marie_app;
DO $$
BEGIN
  EXECUTE format('CREATE POLICY definer_only ON update_setting TO %I USING (true) WITH CHECK (true)', current_user);
END
$$;

-- The setting; true while none was made.
CREATE FUNCTION public.update_setting_get() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce((SELECT s.check_enabled FROM public.update_setting s), true)
$$;

-- Sets it. Raises unless the user owns the installation.
CREATE FUNCTION public.update_setting_set(p_user_id uuid, p_check_enabled boolean, p_now timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM public.installation i WHERE i.owner_user_id = p_user_id) THEN
    RAISE EXCEPTION 'marie:not_installation_owner: only the owner of the installation may change the update settings' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO public.update_setting (check_enabled, updated_at, updated_by_user) VALUES (coalesce(p_check_enabled, true), p_now, p_user_id)
  ON CONFLICT (singleton) DO UPDATE SET check_enabled = excluded.check_enabled, updated_at = excluded.updated_at, updated_by_user = excluded.updated_by_user;
END
$$;

DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('update_setting_get', 'update_setting_set') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO marie_app', f);
  END LOOP;
END
$$;
