-- 0064 "Stay signed in": a session may carry its own idle limit.
-- NULL (every session so far) means the limit the server passes in (MARIE_SESSION_IDLE_MINUTES). A remembered
-- session stores its own, as long as its lifetime, so in effect it has no idle timeout.

ALTER TABLE user_session ADD COLUMN idle_seconds integer CHECK (idle_seconds IS NULL OR idle_seconds > 0);

-- The signatures and result rows change, so the three functions are dropped and made again.
DROP FUNCTION auth_session_create(bytea, uuid, uuid, timestamptz, integer, text, text);
DROP FUNCTION auth_session_resolve(bytea, timestamptz, integer, integer);
DROP FUNCTION auth_session_list(uuid, timestamptz, integer);

CREATE FUNCTION auth_session_create(
  p_hash bytea, p_user_id uuid, p_organization_id uuid, p_now timestamptz, p_absolute_seconds integer,
  p_client_address text, p_user_agent text, p_idle_seconds integer DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  new_id uuid;
BEGIN
  DELETE FROM public.user_session WHERE expires_at < p_now - interval '30 days' OR ended_at < p_now - interval '30 days';
  INSERT INTO public.user_session (token_hash, user_id, organization_id, created_at, last_seen_at, expires_at, client_address, user_agent, idle_seconds)
  VALUES (p_hash, p_user_id, p_organization_id, p_now, p_now, p_now + make_interval(secs => p_absolute_seconds), p_client_address, p_user_agent, p_idle_seconds)
  RETURNING id INTO new_id;
  RETURN new_id;
END
$$;

-- idle_seconds in the result is the limit that applied: the session's own, else the parameter.
CREATE FUNCTION auth_session_resolve(p_hash bytea, p_now timestamptz, p_idle_seconds integer, p_touch_seconds integer)
RETURNS TABLE (session_id uuid, user_id uuid, organization_id uuid, email text, display_name text, created_at timestamptz, expires_at timestamptz, idle_seconds integer, remembered boolean)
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
    SELECT s.id, s.user_id, s.organization_id, u.email, u.display_name, s.created_at, s.expires_at, idle, s.idle_seconds IS NOT NULL
    FROM public.app_user u WHERE u.id = s.user_id;
END
$$;

CREATE FUNCTION auth_session_list(p_user_id uuid, p_now timestamptz, p_idle_seconds integer)
RETURNS TABLE (session_id uuid, created_at timestamptz, last_seen_at timestamptz, expires_at timestamptz, client_address text, user_agent text, organization_id uuid, token_hash bytea, remembered boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT s.id, s.created_at, s.last_seen_at, s.expires_at, s.client_address, s.user_agent, s.organization_id, s.token_hash, s.idle_seconds IS NOT NULL
  FROM public.user_session s
  WHERE s.user_id = p_user_id AND s.ended_at IS NULL AND s.expires_at > p_now
    AND s.last_seen_at + make_interval(secs => coalesce(s.idle_seconds, p_idle_seconds)) > p_now
  ORDER BY s.created_at, s.id
$$;

REVOKE ALL ON FUNCTION auth_session_create(bytea, uuid, uuid, timestamptz, integer, text, text, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_session_resolve(bytea, timestamptz, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION auth_session_list(uuid, timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION auth_session_create(bytea, uuid, uuid, timestamptz, integer, text, text, integer) TO marie_app;
GRANT EXECUTE ON FUNCTION auth_session_resolve(bytea, timestamptz, integer, integer) TO marie_app;
GRANT EXECUTE ON FUNCTION auth_session_list(uuid, timestamptz, integer) TO marie_app;
