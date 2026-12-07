-- 0065 "Stay signed in for N days": a person may choose how long a remembered session lives.
-- NULL (everyone so far) means the installation's default (MARIE_SESSION_REMEMBER_DAYS), which is also the maximum;
-- the server applies the cap, the column only holds the choice.

ALTER TABLE app_user ADD COLUMN remember_days integer CHECK (remember_days IS NULL OR remember_days BETWEEN 1 AND 90);

-- The definer functions run as the migration owner, which sees app_user through a SELECT policy only (0009).
-- Updating needs its own policy, again for the owner role alone.
DO $$
DECLARE
  owner_role name := current_user;
BEGIN
  EXECUTE format('CREATE POLICY remember_days_update ON app_user FOR UPDATE TO %I USING (true) WITH CHECK (true)', owner_role);
END
$$;

CREATE FUNCTION auth_remember_days_get(p_user_id uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT u.remember_days FROM public.app_user u WHERE u.id = p_user_id
$$;

CREATE FUNCTION auth_remember_days_set(p_user_id uuid, p_days integer) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  UPDATE public.app_user SET remember_days = p_days WHERE id = p_user_id
$$;

-- The session lookup also returns the person's choice, so a request needs no second query.
DROP FUNCTION auth_session_resolve(bytea, timestamptz, integer, integer);
CREATE FUNCTION auth_session_resolve(p_hash bytea, p_now timestamptz, p_idle_seconds integer, p_touch_seconds integer)
RETURNS TABLE (session_id uuid, user_id uuid, organization_id uuid, email text, display_name text, created_at timestamptz, expires_at timestamptz, idle_seconds integer, remembered boolean, remember_days integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  s public.user_session%ROWTYPE;
  idle integer;
BEGIN
  SELECT * INTO s FROM public.user_session x WHERE x.token_hash = p_hash;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  idle := coalesce(s.idle_seconds, p_idle_seconds);
  IF s.ended_at IS NOT NULL OR s.expires_at <= p_now OR s.last_seen_at + make_interval(secs => idle) <= p_now THEN
    RETURN;
  END IF;
  IF s.organization_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.membership m WHERE m.user_id = s.user_id AND m.organization_id = s.organization_id) THEN
      RETURN;
    END IF;
  ELSIF NOT EXISTS (SELECT 1 FROM public.membership m WHERE m.user_id = s.user_id) THEN
    RETURN;
  END IF;
  IF s.last_seen_at + make_interval(secs => p_touch_seconds) <= p_now THEN
    UPDATE public.user_session SET last_seen_at = p_now WHERE id = s.id;
  END IF;
  RETURN QUERY
    SELECT s.id, s.user_id, s.organization_id, u.email, u.display_name, s.created_at, s.expires_at, idle, s.idle_seconds IS NOT NULL, u.remember_days
    FROM public.app_user u WHERE u.id = s.user_id;
END
$$;

REVOKE ALL ON FUNCTION auth_remember_days_get(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_remember_days_set(uuid, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_session_resolve(bytea, timestamptz, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_remember_days_get(uuid) TO marie_app;
GRANT EXECUTE ON FUNCTION auth_remember_days_set(uuid, integer) TO marie_app;
GRANT EXECUTE ON FUNCTION auth_session_resolve(bytea, timestamptz, integer, integer) TO marie_app;
