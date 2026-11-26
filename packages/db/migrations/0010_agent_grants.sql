-- 0010 agent grants: stored OAuth state of the embedded authorization server, signing keys, and what the grant
-- needs beyond migration 0001's agent_grant.
--
-- Same rule as 0009: the tables that hold token material (oauth_record, oauth_signing_key) have row-level security
-- enabled and forced, a policy for the migration owner only, and NO privilege for marie_app. The application reaches
-- them through narrow SECURITY DEFINER functions (oauth_*, agent_grant_resolve, auth_totp_*), owned by the owner, with
-- a fixed search_path, executable by marie_app only.
--
-- What is stored of a token: the library looks tokens up by the value the client presents, so the adapter stores the
-- SHA-256 of that value (id_hash), never the value. The payload (grant id, account, scope, expiry, PKCE challenge, ...)
-- is stored as the library gives it, minus the token value itself (`jti`).

ALTER TABLE agent_grant
  -- the authorization server's own id of the grant (a random string in its tokens' `grant_id` claim); agent_grant.id
  -- (a uuid) is what the audit log, pending actions and the UI call the grant
  ADD COLUMN oidc_grant_id text,
  ADD COLUMN last_used_at timestamptz,
  -- names of `book` commands the user let this grant run without confirmation (empty until the UI manages it)
  ADD COLUMN auto_approve text[] NOT NULL DEFAULT '{}';
CREATE UNIQUE INDEX agent_grant_by_oidc_id ON agent_grant (oidc_grant_id) WHERE oidc_grant_id IS NOT NULL;
CREATE INDEX agent_grant_by_user ON agent_grant (organization_id, granted_by_user_id, created_at);

CREATE TABLE oauth_record (
  model           text        NOT NULL,
  id_hash         text        NOT NULL,
  payload         jsonb       NOT NULL,
  grant_id        text,
  uid_hash        text,
  user_code_hash  text,
  expires_at      timestamptz,
  consumed_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (model, id_hash)
);
CREATE INDEX oauth_record_by_grant ON oauth_record (grant_id) WHERE grant_id IS NOT NULL;
CREATE UNIQUE INDEX oauth_record_by_uid ON oauth_record (model, uid_hash) WHERE uid_hash IS NOT NULL;
CREATE INDEX oauth_record_by_expiry ON oauth_record (expires_at) WHERE expires_at IS NOT NULL;

-- Signing keys of the authorization server. The private key is AES-256-GCM ciphertext (key from the environment).
CREATE TABLE oauth_signing_key (
  kid                 text        PRIMARY KEY,
  private_jwk_sealed  bytea       NOT NULL,
  public_jwk          jsonb       NOT NULL,
  created_at          timestamptz NOT NULL,
  retired_at          timestamptz
);

DO $$
DECLARE
  owner_role name := current_user;
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['oauth_record', 'oauth_signing_key'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY definer_only ON %I TO %I USING (true) WITH CHECK (true)', t, owner_role);
  END LOOP;
  -- The definer functions read and revoke grants across tenants (a token does not say which organization it is for).
  EXECUTE format('CREATE POLICY definer_only ON agent_grant TO %I USING (true) WITH CHECK (true)', owner_role);
END
$$;

-- ---------------------------------------------------------------------------------------------------
-- Authorization server storage.

CREATE FUNCTION oauth_upsert(
  p_model text, p_id_hash text, p_payload jsonb, p_grant_id text, p_uid_hash text, p_user_code_hash text, p_expires_at timestamptz
) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  INSERT INTO public.oauth_record (model, id_hash, payload, grant_id, uid_hash, user_code_hash, expires_at)
  VALUES (p_model, p_id_hash, p_payload, p_grant_id, p_uid_hash, p_user_code_hash, p_expires_at)
  ON CONFLICT (model, id_hash) DO UPDATE SET
    payload = EXCLUDED.payload, grant_id = EXCLUDED.grant_id, uid_hash = EXCLUDED.uid_hash,
    user_code_hash = EXCLUDED.user_code_hash, expires_at = EXCLUDED.expires_at
$$;

CREATE FUNCTION oauth_find(p_model text, p_id_hash text, p_now timestamptz)
RETURNS TABLE (payload jsonb, consumed_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT r.payload, r.consumed_at FROM public.oauth_record r
  WHERE r.model = p_model AND r.id_hash = p_id_hash AND (r.expires_at IS NULL OR r.expires_at > p_now)
$$;

CREATE FUNCTION oauth_find_by_uid(p_model text, p_uid_hash text, p_now timestamptz)
RETURNS TABLE (id_hash text, payload jsonb, consumed_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT r.id_hash, r.payload, r.consumed_at FROM public.oauth_record r
  WHERE r.model = p_model AND r.uid_hash = p_uid_hash AND (r.expires_at IS NULL OR r.expires_at > p_now)
$$;

-- Atomic: true for exactly one caller (a code or refresh token is used once).
CREATE FUNCTION oauth_consume(p_model text, p_id_hash text, p_now timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  UPDATE public.oauth_record SET consumed_at = p_now
  WHERE model = p_model AND id_hash = p_id_hash AND consumed_at IS NULL AND (expires_at IS NULL OR expires_at > p_now);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n = 1;
END
$$;

-- Removes every record of a grant (tokens, codes) and the grant record itself, and marks the MARIE grant revoked.
CREATE FUNCTION oauth_revoke_grant(p_grant_id text, p_now timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  DELETE FROM public.oauth_record WHERE grant_id = p_grant_id OR (model = 'Grant' AND id_hash = p_grant_id);
  UPDATE public.agent_grant SET revoked_at = p_now WHERE oidc_grant_id = p_grant_id AND revoked_at IS NULL;
END
$$;

CREATE FUNCTION oauth_destroy(p_model text, p_id_hash text, p_now timestamptz) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF p_model = 'Grant' THEN
    PERFORM public.oauth_revoke_grant(p_id_hash, p_now);
  ELSE
    DELETE FROM public.oauth_record WHERE model = p_model AND id_hash = p_id_hash;
  END IF;
END
$$;

CREATE FUNCTION oauth_sweep(p_now timestamptz) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  DELETE FROM public.oauth_record WHERE expires_at IS NOT NULL AND expires_at <= p_now;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

-- Signing keys.
CREATE FUNCTION oauth_keys_list() RETURNS TABLE (kid text, private_jwk_sealed bytea, public_jwk jsonb, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT k.kid, k.private_jwk_sealed, k.public_jwk, k.created_at FROM public.oauth_signing_key k
  WHERE k.retired_at IS NULL ORDER BY k.created_at, k.kid
$$;

CREATE FUNCTION oauth_key_add(p_kid text, p_sealed bytea, p_public jsonb, p_now timestamptz) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  INSERT INTO public.oauth_signing_key (kid, private_jwk_sealed, public_jwk, created_at) VALUES (p_kid, p_sealed, p_public, p_now)
  ON CONFLICT (kid) DO NOTHING
$$;

CREATE FUNCTION oauth_key_retire(p_kid text, p_now timestamptz) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  UPDATE public.oauth_signing_key SET retired_at = p_now WHERE kid = p_kid AND retired_at IS NULL
$$;

-- Replaces the sealed private key (re-encryption under a new data key).
CREATE FUNCTION oauth_key_reseal(p_kid text, p_old bytea, p_new bytea) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  UPDATE public.oauth_signing_key SET private_jwk_sealed = p_new WHERE kid = p_kid AND private_jwk_sealed = p_old;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n = 1;
END
$$;

-- Token to grant: what an access token's grant id means. Fails closed: revoked or expired grants resolve to nothing.
-- last_used_at moves at most every p_touch_seconds.
CREATE FUNCTION agent_grant_resolve(p_oidc_grant_id text, p_now timestamptz, p_touch_seconds integer)
RETURNS TABLE (id uuid, organization_id uuid, user_id uuid, client_id text, scopes text[], auto_approve text[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  g public.agent_grant%ROWTYPE;
BEGIN
  SELECT * INTO g FROM public.agent_grant x WHERE x.oidc_grant_id = p_oidc_grant_id;
  IF NOT FOUND OR g.revoked_at IS NOT NULL OR (g.expires_at IS NOT NULL AND g.expires_at <= p_now) THEN
    RETURN;
  END IF;
  IF g.last_used_at IS NULL OR g.last_used_at + make_interval(secs => p_touch_seconds) <= p_now THEN
    UPDATE public.agent_grant SET last_used_at = p_now WHERE agent_grant.id = g.id;
  END IF;
  RETURN QUERY SELECT g.id, g.organization_id, g.granted_by_user_id, g.client_id, g.scopes, g.auto_approve;
END
$$;

-- TOTP secrets at rest (encrypted by the application with a key from the environment; the database only moves bytes).
-- All secrets, for the start-up step that seals legacy plain text and re-seals after a key change.
CREATE FUNCTION auth_totp_secrets() RETURNS TABLE (user_id uuid, secret bytea, pending_secret bytea)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.user_id, c.totp_secret, c.totp_pending_secret FROM public.user_credential c
$$;

-- Compare-and-set: a value is replaced only while it still is what the caller read, so two starting servers cannot clash.
CREATE FUNCTION auth_totp_reseal(p_user_id uuid, p_old_secret bytea, p_new_secret bytea, p_old_pending bytea, p_new_pending bytea) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  UPDATE public.user_credential SET
    totp_secret = CASE WHEN totp_secret = p_old_secret THEN p_new_secret ELSE totp_secret END,
    totp_pending_secret = CASE WHEN totp_pending_secret = p_old_pending THEN p_new_pending ELSE totp_pending_secret END
  WHERE user_id = p_user_id
$$;

DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace
             AND (p.proname LIKE 'oauth\_%' OR p.proname LIKE 'agent\_grant\_%' OR p.proname IN ('auth_totp_secrets', 'auth_totp_reseal')) LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO marie_app', f);
  END LOOP;
END
$$;
