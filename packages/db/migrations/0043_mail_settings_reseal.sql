-- 0043 mail_settings_reseal: start-up key rotation for mail_settings.password_sealed across all organizations.
-- Like auth_totp_secrets / auth_totp_reseal (0010), the application role has no cross-tenant access to mail_settings:
-- narrow SECURITY DEFINER functions owned by marie_owner read and compare-and-set sealed passwords only.

CREATE OR REPLACE FUNCTION public.mail_settings_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'marie:settings_kept: the mail settings are never deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.organization_id <> OLD.organization_id THEN
    RAISE EXCEPTION 'marie:settings_kept: the organization of the mail settings cannot change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  NEW.updated_at := now();
  NEW.updated_by_actor_type := public.app_actor_type();
  NEW.updated_by_actor_id := public.app_actor_id();
  IF NEW.updated_by_actor_type IS NULL OR NEW.updated_by_actor_id IS NULL THEN
    RAISE EXCEPTION 'marie:actor_missing: changing the mail settings needs app.actor_type and app.actor_id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;

DO $$
DECLARE
  owner_role name := current_user;
BEGIN
  EXECUTE format('CREATE POLICY definer_select ON public.mail_settings FOR SELECT TO %I USING (true)', owner_role);
  EXECUTE format('CREATE POLICY definer_update ON public.mail_settings FOR UPDATE TO %I USING (true) WITH CHECK (true)', owner_role);
END
$$;

CREATE FUNCTION public.mail_settings_secrets() RETURNS TABLE (organization_id uuid, password_sealed bytea)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT m.organization_id, m.password_sealed FROM public.mail_settings m WHERE m.password_sealed IS NOT NULL
$$;

-- Compare-and-set: replaces password_sealed only while it still equals what was read.
CREATE FUNCTION public.mail_settings_reseal(p_organization_id uuid, p_old_password_sealed bytea, p_new_password_sealed bytea) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$
DECLARE
  prev_type text := current_setting('app.actor_type', true);
  prev_id   text := current_setting('app.actor_id', true);
BEGIN
  PERFORM set_config('app.actor_type', 'system', true);
  PERFORM set_config('app.actor_id', 'key-rotation', true);
  UPDATE public.mail_settings
  SET password_sealed = p_new_password_sealed
  WHERE organization_id = p_organization_id AND password_sealed = p_old_password_sealed;
  PERFORM set_config('app.actor_type', COALESCE(prev_type, ''), true);
  PERFORM set_config('app.actor_id', COALESCE(prev_id, ''), true);
END
$$;

DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND p.proname IN ('mail_settings_secrets', 'mail_settings_reseal') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO marie_app', f);
  END LOOP;
END
$$;
