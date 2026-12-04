-- 0046 re-verify current membership in auth_session_resolve().
-- A session bound to an organization must stop resolving as soon as the person's
-- membership in that organization is removed (and a session without an
-- organization stops resolving if the person has no membership left).

CREATE OR REPLACE FUNCTION auth_session_resolve(p_hash bytea, p_now timestamptz, p_idle_seconds integer, p_touch_seconds integer)
RETURNS TABLE (session_id uuid, user_id uuid, organization_id uuid, email text, display_name text, created_at timestamptz, expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  s public.user_session%ROWTYPE;
BEGIN
  SELECT * INTO s FROM public.user_session x WHERE x.token_hash = p_hash;
  IF NOT FOUND OR s.ended_at IS NOT NULL OR s.expires_at <= p_now OR s.last_seen_at + make_interval(secs => p_idle_seconds) <= p_now THEN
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
    SELECT s.id, s.user_id, s.organization_id, u.email, u.display_name, s.created_at, s.expires_at
    FROM public.app_user u WHERE u.id = s.user_id;
END
$$;
