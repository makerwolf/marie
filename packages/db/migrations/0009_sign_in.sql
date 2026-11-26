-- 0009 sign-in: credentials, sessions, sign-in throttling, the setup token and the file access log.
--
-- The credential, session, throttle and setup tables are NOT reachable by the application role at all:
-- RLS is enabled and forced, the only policies name the migration owner, and marie_app has no privilege on
-- them. The application reaches them through narrow SECURITY DEFINER functions (auth_*), each owned by the
-- migration owner, with a fixed search_path, executable by marie_app only. Reason: sign-in happens before
-- any organization is known, and app_user is visible only inside an organization context; a function that
-- takes an e-mail and returns exactly what the sign-in step needs is the smallest hole that works. A bug in
-- the application (or SQL injection) can call these functions, but cannot SELECT other users' password
-- hashes, TOTP secrets, recovery codes or session hashes, and cannot enumerate users or sessions.
--
-- Because the owner is subject to FORCE ROW LEVEL SECURITY too, the definer functions need a way to see
-- app_user, membership and organization across tenants: three SELECT-only policies that apply to the owner
-- role (whatever role runs this migration) and to nobody else. The owner connects only to run migrations.
--
-- Every function takes "now" from the caller: sessions and throttling are testable without waiting.

DO $$
DECLARE
  owner_role name := current_user;
BEGIN
  EXECUTE format('CREATE POLICY login_lookup ON app_user FOR SELECT TO %I USING (true)', owner_role);
  EXECUTE format('CREATE POLICY login_lookup ON membership FOR SELECT TO %I USING (true)', owner_role);
  EXECUTE format('CREATE POLICY login_lookup ON organization FOR SELECT TO %I USING (true)', owner_role);
END
$$;

-- ---------------------------------------------------------------------------------------------------
-- Credentials: separate from app_user so that the person row stays free of secrets.
-- password_hash: "$argon2id$v=19$m=<KiB>,t=<passes>,p=<lanes>$<salt b64>$<hash b64>"; the parameters travel with the hash.
-- A TOTP secret is "pending" until the user proved it with a code; a re-enrolment keeps the old secret active meanwhile.
CREATE TABLE user_credential (
  user_id             uuid        PRIMARY KEY REFERENCES app_user (id),
  password_hash       text        NOT NULL,
  password_changed_at timestamptz NOT NULL DEFAULT now(),
  totp_secret         bytea,
  totp_pending_secret bytea,
  totp_confirmed_at   timestamptz,
  -- highest time step accepted so far: a code is good once (RFC 6238 section 5.2)
  totp_last_step      bigint,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CHECK (totp_secret IS NOT NULL OR totp_pending_secret IS NOT NULL),
  CHECK ((totp_secret IS NULL) = (totp_confirmed_at IS NULL))
);

-- Recovery codes: only SHA-256 of the normalised code is stored (the codes carry 50 bits of randomness each and are single use).
CREATE TABLE recovery_code (
  id        uuid        PRIMARY KEY DEFAULT uuidv7(),
  user_id   uuid        NOT NULL REFERENCES app_user (id),
  code_hash text        NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  used_at   timestamptz,
  UNIQUE (user_id, code_hash)
);

-- Sessions: only the SHA-256 of the 256-bit random token is stored.
CREATE TABLE user_session (
  id              uuid        PRIMARY KEY DEFAULT uuidv7(),
  user_id         uuid        NOT NULL REFERENCES app_user (id),
  token_hash      bytea       NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  organization_id uuid        REFERENCES organization (id),
  created_at      timestamptz NOT NULL,
  last_seen_at    timestamptz NOT NULL,
  expires_at      timestamptz NOT NULL,
  ended_at        timestamptz,
  client_address  text,
  user_agent      text
);
CREATE INDEX user_session_by_user ON user_session (user_id, created_at);

-- Between the password step and the second factor: a short-lived single-purpose token (SHA-256 stored), never a session.
CREATE TABLE pending_sign_in (
  token_hash bytea       PRIMARY KEY CHECK (length(token_hash) = 32),
  user_id    uuid        NOT NULL REFERENCES app_user (id),
  created_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts   integer     NOT NULL DEFAULT 0
);

-- Throttling per key ("a:<sha256 of the e-mail>", "c:<client address>"), kept in the database so a restart does not reset it.
CREATE TABLE sign_in_throttle (
  key             text        PRIMARY KEY,
  failures        integer     NOT NULL,
  last_failure_at timestamptz NOT NULL,
  blocked_until   timestamptz
);

-- The one-time setup token of a fresh installation (SHA-256 stored); at most one row.
CREATE TABLE setup_token (
  singleton  boolean     PRIMARY KEY DEFAULT true CHECK (singleton),
  token_hash bytea       NOT NULL CHECK (length(token_hash) = 32),
  created_at timestamptz NOT NULL
);

DO $$
DECLARE
  owner_role name := current_user;
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['user_credential', 'recovery_code', 'user_session', 'pending_sign_in', 'sign_in_throttle', 'setup_token'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    -- Only the migration owner (and thereby its definer functions) has a policy. marie_app has none and no grant.
    EXECUTE format('CREATE POLICY definer_only ON %I TO %I USING (true) WITH CHECK (true)', t, owner_role);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------------------------------
-- File access log: who read the content of which file, in the transaction that authorised the read.
-- A tenant table like the others; append-only.
CREATE TABLE file_access_log (
  id                    uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id       uuid        NOT NULL REFERENCES organization (id),
  occurred_at           timestamptz NOT NULL DEFAULT now(),
  actor_type            text        NOT NULL CHECK (actor_type IN ('user', 'agent', 'system')),
  actor_id              text        NOT NULL,
  on_behalf_of_user_id  text,
  grant_id              text,
  channel               text        NOT NULL CHECK (channel IN ('ui', 'api', 'mcp', 'mail', 'job')),
  file_id               uuid        NOT NULL,
  receipt_id            uuid        NOT NULL,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, file_id) REFERENCES file (organization_id, id),
  FOREIGN KEY (organization_id, receipt_id) REFERENCES receipt (organization_id, id)
);
CREATE INDEX file_access_log_by_time ON file_access_log (organization_id, id);
ALTER TABLE file_access_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE file_access_log FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON file_access_log USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());

CREATE FUNCTION file_access_log_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'marie:file_access_log_append_only: the file access log can only be appended to' USING ERRCODE = 'P0001';
END
$$;
CREATE TRIGGER file_access_log_guard BEFORE UPDATE OR DELETE ON file_access_log
  FOR EACH ROW EXECUTE FUNCTION file_access_log_append_only();
CREATE TRIGGER file_access_log_truncate BEFORE TRUNCATE ON file_access_log
  FOR EACH STATEMENT EXECUTE FUNCTION file_access_log_append_only();
GRANT SELECT, INSERT ON file_access_log TO marie_app;

-- ---------------------------------------------------------------------------------------------------
-- Definer functions. Names start with auth_; the loop at the end revokes PUBLIC and grants marie_app.

-- 'none': no user at all. 'pending': the only user is an abandoned setup (credential without a confirmed second factor).
-- 'complete': anything else, including a database whose users have no credentials (no setup is offered there).
CREATE FUNCTION auth_setup_state() RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n bigint;
  abandoned boolean;
BEGIN
  SELECT count(*) INTO n FROM public.app_user;
  IF n = 0 THEN RETURN 'none'; END IF;
  IF n = 1 THEN
    SELECT EXISTS (SELECT FROM public.user_credential c WHERE c.totp_confirmed_at IS NULL) INTO abandoned;
    IF abandoned THEN RETURN 'pending'; END IF;
  END IF;
  RETURN 'complete';
END
$$;

-- The abandoned setup, if there is one: its user and organization (so that a repeated setup can reuse them).
CREATE FUNCTION auth_setup_pending() RETURNS TABLE (user_id uuid, organization_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.user_id, m.organization_id
  FROM public.user_credential c
  JOIN public.membership m ON m.user_id = c.user_id
  WHERE c.totp_confirmed_at IS NULL AND public.auth_setup_state() = 'pending'
  LIMIT 1
$$;

CREATE FUNCTION auth_setup_token_set(p_hash bytea, p_now timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF public.auth_setup_state() = 'complete' THEN RETURN false; END IF;
  INSERT INTO public.setup_token (singleton, token_hash, created_at) VALUES (true, p_hash, p_now)
  ON CONFLICT (singleton) DO UPDATE SET token_hash = EXCLUDED.token_hash, created_at = EXCLUDED.created_at;
  RETURN true;
END
$$;

CREATE FUNCTION auth_setup_token_check(p_hash bytea) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT public.auth_setup_state() <> 'complete'
     AND EXISTS (SELECT FROM public.setup_token t WHERE t.token_hash = p_hash)
$$;

CREATE FUNCTION auth_setup_token_clear() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$ DELETE FROM public.setup_token $$;

-- Login lookup by e-mail: exactly what the password step needs. Only users that have a credential.
CREATE FUNCTION auth_login_lookup(p_email text)
RETURNS TABLE (user_id uuid, display_name text, password_hash text, totp_confirmed boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT u.id, u.display_name, c.password_hash, c.totp_confirmed_at IS NOT NULL
  FROM public.app_user u JOIN public.user_credential c ON c.user_id = u.id
  WHERE u.email = lower(p_email)
$$;

-- The organizations a user belongs to (after the second factor).
CREATE FUNCTION auth_memberships(p_user_id uuid)
RETURNS TABLE (organization_id uuid, organization_name text, country text, base_currency text, role text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT o.id, o.name, o.country::text, o.base_currency::text, m.role
  FROM public.membership m JOIN public.organization o ON o.id = m.organization_id
  WHERE m.user_id = p_user_id
  ORDER BY o.name, o.id
$$;

-- Creates or replaces the credential of a user with a new password and a NEW pending TOTP secret (setup, operator reset).
-- Any active second factor and all recovery codes are dropped; sessions are not touched here.
CREATE FUNCTION auth_credential_replace(p_user_id uuid, p_password_hash text, p_pending_secret bytea, p_now timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO public.user_credential (user_id, password_hash, password_changed_at, totp_pending_secret, created_at)
  VALUES (p_user_id, p_password_hash, p_now, p_pending_secret, p_now)
  ON CONFLICT (user_id) DO UPDATE SET
    password_hash = EXCLUDED.password_hash, password_changed_at = EXCLUDED.password_changed_at,
    totp_secret = NULL, totp_confirmed_at = NULL, totp_last_step = NULL, totp_pending_secret = EXCLUDED.totp_pending_secret;
  DELETE FROM public.recovery_code WHERE user_id = p_user_id;
END
$$;

CREATE FUNCTION auth_password_set(p_user_id uuid, p_password_hash text, p_now timestamptz) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  UPDATE public.user_credential SET password_hash = p_password_hash, password_changed_at = p_now WHERE user_id = p_user_id
$$;

-- What the second-factor step needs.
CREATE FUNCTION auth_totp_get(p_user_id uuid)
RETURNS TABLE (secret bytea, pending_secret bytea, last_step bigint, password_hash text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.totp_secret, c.totp_pending_secret, c.totp_last_step, c.password_hash
  FROM public.user_credential c WHERE c.user_id = p_user_id
$$;

-- Replay protection: accepts the step only if it is higher than every step accepted before. Atomic.
CREATE FUNCTION auth_totp_accept(p_user_id uuid, p_step bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  UPDATE public.user_credential SET totp_last_step = p_step
  WHERE user_id = p_user_id AND totp_secret IS NOT NULL AND (totp_last_step IS NULL OR totp_last_step < p_step);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n = 1;
END
$$;

-- Sets a new pending secret (re-enrolment); the active secret keeps working until the new one is confirmed.
CREATE FUNCTION auth_totp_set_pending(p_user_id uuid, p_pending_secret bytea) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  UPDATE public.user_credential SET totp_pending_secret = p_pending_secret WHERE user_id = p_user_id
$$;

-- The user proved the pending secret with a code of time step p_step: it becomes the active one.
CREATE FUNCTION auth_totp_confirm(p_user_id uuid, p_step bigint, p_now timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  UPDATE public.user_credential
  SET totp_secret = totp_pending_secret, totp_pending_secret = NULL, totp_confirmed_at = p_now, totp_last_step = p_step
  WHERE user_id = p_user_id AND totp_pending_secret IS NOT NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n = 1;
END
$$;

CREATE FUNCTION auth_recovery_replace(p_user_id uuid, p_hashes text[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  DELETE FROM public.recovery_code WHERE user_id = p_user_id;
  INSERT INTO public.recovery_code (user_id, code_hash) SELECT p_user_id, h FROM unnest(p_hashes) AS h;
END
$$;

-- Single use: true exactly once per code.
CREATE FUNCTION auth_recovery_use(p_user_id uuid, p_hash text, p_now timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  UPDATE public.recovery_code SET used_at = p_now WHERE user_id = p_user_id AND code_hash = p_hash AND used_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n = 1;
END
$$;

CREATE FUNCTION auth_recovery_remaining(p_user_id uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT count(*)::integer FROM public.recovery_code WHERE user_id = p_user_id AND used_at IS NULL
$$;

-- Pending sign-in tokens.
CREATE FUNCTION auth_pending_create(p_hash bytea, p_user_id uuid, p_now timestamptz, p_ttl_seconds integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  DELETE FROM public.pending_sign_in WHERE expires_at < p_now;
  INSERT INTO public.pending_sign_in (token_hash, user_id, created_at, expires_at)
  VALUES (p_hash, p_user_id, p_now, p_now + make_interval(secs => p_ttl_seconds));
END
$$;

CREATE FUNCTION auth_pending_get(p_hash bytea, p_now timestamptz) RETURNS TABLE (user_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT p.user_id FROM public.pending_sign_in p WHERE p.token_hash = p_hash AND p.expires_at > p_now
$$;

-- A failed second factor: counts, and burns the token at the limit. Returns the attempts left (0 = burnt).
CREATE FUNCTION auth_pending_fail(p_hash bytea, p_max_attempts integer) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  a integer;
BEGIN
  UPDATE public.pending_sign_in SET attempts = attempts + 1 WHERE token_hash = p_hash RETURNING attempts INTO a;
  IF a IS NULL THEN RETURN 0; END IF;
  IF a >= p_max_attempts THEN
    DELETE FROM public.pending_sign_in WHERE token_hash = p_hash;
    RETURN 0;
  END IF;
  RETURN p_max_attempts - a;
END
$$;

CREATE FUNCTION auth_pending_delete(p_hash bytea) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$ DELETE FROM public.pending_sign_in WHERE token_hash = p_hash $$;

-- Sessions.
CREATE FUNCTION auth_session_create(
  p_hash bytea, p_user_id uuid, p_organization_id uuid, p_now timestamptz, p_absolute_seconds integer,
  p_client_address text, p_user_agent text
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  new_id uuid;
BEGIN
  -- housekeeping: sessions that ended or expired more than a month ago are of no use to anyone
  DELETE FROM public.user_session WHERE expires_at < p_now - interval '30 days' OR ended_at < p_now - interval '30 days';
  INSERT INTO public.user_session (token_hash, user_id, organization_id, created_at, last_seen_at, expires_at, client_address, user_agent)
  VALUES (p_hash, p_user_id, p_organization_id, p_now, p_now, p_now + make_interval(secs => p_absolute_seconds), p_client_address, p_user_agent)
  RETURNING id INTO new_id;
  RETURN new_id;
END
$$;

-- Resolves a token to its session if it is neither ended nor past its absolute or idle lifetime. Moves last_seen_at
-- forward at most every p_touch_seconds (not one write per request).
CREATE FUNCTION auth_session_resolve(p_hash bytea, p_now timestamptz, p_idle_seconds integer, p_touch_seconds integer)
RETURNS TABLE (session_id uuid, user_id uuid, organization_id uuid, email text, display_name text, created_at timestamptz, expires_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  s public.user_session%ROWTYPE;
BEGIN
  SELECT * INTO s FROM public.user_session x WHERE x.token_hash = p_hash;
  IF NOT FOUND OR s.ended_at IS NOT NULL OR s.expires_at <= p_now OR s.last_seen_at + make_interval(secs => p_idle_seconds) <= p_now THEN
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

CREATE FUNCTION auth_session_list(p_user_id uuid, p_now timestamptz, p_idle_seconds integer)
RETURNS TABLE (session_id uuid, created_at timestamptz, last_seen_at timestamptz, expires_at timestamptz, client_address text, user_agent text, organization_id uuid, token_hash bytea)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT s.id, s.created_at, s.last_seen_at, s.expires_at, s.client_address, s.user_agent, s.organization_id, s.token_hash
  FROM public.user_session s
  WHERE s.user_id = p_user_id AND s.ended_at IS NULL AND s.expires_at > p_now
    AND s.last_seen_at + make_interval(secs => p_idle_seconds) > p_now
  ORDER BY s.created_at, s.id
$$;

-- Ends one session of this user; false if there is none (a session of another user is never touched).
CREATE FUNCTION auth_session_end(p_user_id uuid, p_session_id uuid, p_now timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  UPDATE public.user_session SET ended_at = p_now WHERE id = p_session_id AND user_id = p_user_id AND ended_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n = 1;
END
$$;

-- Ends every session of the user except p_keep (null: all).
CREATE FUNCTION auth_session_end_all(p_user_id uuid, p_keep uuid, p_now timestamptz) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  UPDATE public.user_session SET ended_at = p_now
  WHERE user_id = p_user_id AND ended_at IS NULL AND (p_keep IS NULL OR id <> p_keep);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

-- Switches the organization of a session, only to one the user is a member of.
CREATE FUNCTION auth_session_set_organization(p_user_id uuid, p_session_id uuid, p_organization_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  IF NOT EXISTS (SELECT FROM public.membership m WHERE m.user_id = p_user_id AND m.organization_id = p_organization_id) THEN
    RETURN false;
  END IF;
  UPDATE public.user_session SET organization_id = p_organization_id WHERE id = p_session_id AND user_id = p_user_id AND ended_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n = 1;
END
$$;

-- Throttling. The latest block among the keys; null when none is blocked.
CREATE FUNCTION auth_throttle_check(p_keys text[], p_now timestamptz) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT max(t.blocked_until) FROM public.sign_in_throttle t WHERE t.key = ANY (p_keys) AND t.blocked_until > p_now
$$;

-- One more failure for the key: the first p_free failures are free, then the block doubles from p_base_seconds up to
-- p_cap_seconds. A key that has been quiet for p_decay_seconds starts from zero again.
CREATE FUNCTION auth_throttle_fail(p_key text, p_now timestamptz, p_free integer, p_base_seconds integer, p_cap_seconds integer, p_decay_seconds integer)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
  wait_seconds double precision;
BEGIN
  DELETE FROM public.sign_in_throttle WHERE last_failure_at < p_now - make_interval(secs => p_decay_seconds);
  INSERT INTO public.sign_in_throttle (key, failures, last_failure_at) VALUES (p_key, 1, p_now)
  ON CONFLICT (key) DO UPDATE SET failures = public.sign_in_throttle.failures + 1, last_failure_at = p_now
  RETURNING failures INTO n;
  IF n > p_free THEN
    wait_seconds := least(p_cap_seconds::double precision, p_base_seconds * power(2, least(n - p_free - 1, 30)));
    UPDATE public.sign_in_throttle SET blocked_until = p_now + make_interval(secs => wait_seconds) WHERE key = p_key;
  END IF;
END
$$;

CREATE FUNCTION auth_throttle_reset(p_key text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$ DELETE FROM public.sign_in_throttle WHERE key = p_key $$;

-- ---------------------------------------------------------------------------------------------------
-- Functions are executable by the application role only.
DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname LIKE 'auth\_%' LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO marie_app', f);
  END LOOP;
END
$$;
