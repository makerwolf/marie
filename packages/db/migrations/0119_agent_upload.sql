-- 0119 upload addresses for agents (ADR-0073, slice 1).
--
--   * an agent asks for a short-lived key and sends each file with it to `PUT /api/agent-uploads/<number>`; only the SHA-256 of the
--     key is stored, as for invitations;
--   * a number is used up when its file is stored (`used_at`); `claimed_at` keeps two uploads of one number apart and ends by itself
--     after five minutes, should the server stop in the middle;
--   * the upload has no session and no organization yet, so it goes through SECURITY DEFINER functions (agent_upload_*). They hand out
--     what belongs to the key; the server then checks the grant, the membership and the scope as for every MCP call;
--   * expired uploads are removed a day after their end, with the other authorization records.

CREATE TABLE agent_upload (
  id              uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid        NOT NULL REFERENCES organization (id),
  grant_id        uuid        NOT NULL,
  -- SHA-256 of the key; the key itself is answered to the agent once and never stored
  key_hash        bytea       NOT NULL UNIQUE CHECK (length(key_hash) = 32),
  created_at      timestamptz NOT NULL,
  expires_at      timestamptz NOT NULL,
  cancelled_at    timestamptz,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, grant_id) REFERENCES agent_grant (organization_id, id)
);
CREATE INDEX agent_upload_by_grant ON agent_upload (organization_id, grant_id, expires_at);

CREATE TABLE agent_upload_file (
  upload_id       uuid        NOT NULL,
  number          integer     NOT NULL CHECK (number BETWEEN 1 AND 50),
  organization_id uuid        NOT NULL,
  -- what the command was told about this file (name, direction or receipt); never the bytes
  spec            jsonb       NOT NULL,
  claimed_at      timestamptz,
  used_at         timestamptz,
  receipt_id      uuid,
  PRIMARY KEY (upload_id, number),
  FOREIGN KEY (organization_id, upload_id) REFERENCES agent_upload (organization_id, id) ON DELETE CASCADE
);

ALTER TABLE agent_upload ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_upload FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON agent_upload USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
ALTER TABLE agent_upload_file ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_upload_file FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON agent_upload_file USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
GRANT SELECT, INSERT, UPDATE ON agent_upload, agent_upload_file TO marie_app;

DO $$
DECLARE
  owner_role name := current_user;
BEGIN
  -- The definer functions find an upload across organizations (the key names it, not the organization).
  EXECUTE format('CREATE POLICY definer_access ON agent_upload TO %I USING (true) WITH CHECK (true)', owner_role);
  EXECUTE format('CREATE POLICY definer_access ON agent_upload_file TO %I USING (true) WITH CHECK (true)', owner_role);
END
$$;

-- A key that is unknown, cancelled or expired gives no row at all. Revocation of the grant is checked by the caller (resolveGrant).
CREATE FUNCTION agent_upload_find(p_hash bytea, p_number integer, p_now timestamptz)
RETURNS TABLE (upload_id uuid, organization_id uuid, grant_id uuid, oidc_grant_id text, client_id text, user_id uuid, spec jsonb, used_at timestamptz, receipt_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT u.id, u.organization_id, g.id, g.oidc_grant_id, g.client_id, g.granted_by_user_id, f.spec, f.used_at, f.receipt_id
  FROM public.agent_upload u
  JOIN public.agent_upload_file f ON f.upload_id = u.id AND f.number = p_number
  JOIN public.agent_grant g ON g.id = u.grant_id
  WHERE u.key_hash = p_hash AND u.cancelled_at IS NULL AND u.expires_at > p_now AND g.oidc_grant_id IS NOT NULL
$$;

-- Atomic: of two callers one gets true.
CREATE FUNCTION agent_upload_claim(p_upload_id uuid, p_number integer, p_now timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  UPDATE public.agent_upload_file SET claimed_at = p_now
  WHERE upload_id = p_upload_id AND number = p_number AND used_at IS NULL
    AND (claimed_at IS NULL OR claimed_at < p_now - interval '5 minutes');
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n = 1;
END
$$;

CREATE FUNCTION agent_upload_finish(p_upload_id uuid, p_number integer, p_now timestamptz, p_receipt_id uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  UPDATE public.agent_upload_file SET used_at = p_now, receipt_id = p_receipt_id WHERE upload_id = p_upload_id AND number = p_number AND used_at IS NULL
$$;

-- Gives a number back. Only the claim of the caller: one that was taken over after five minutes stays.
CREATE FUNCTION agent_upload_release(p_upload_id uuid, p_number integer, p_claimed_at timestamptz) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  UPDATE public.agent_upload_file SET claimed_at = NULL
  WHERE upload_id = p_upload_id AND number = p_number AND used_at IS NULL AND claimed_at = p_claimed_at
$$;

CREATE FUNCTION agent_upload_sweep(p_now timestamptz) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  DELETE FROM public.agent_upload WHERE expires_at < p_now - interval '1 day';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN
    ('agent_upload_find', 'agent_upload_claim', 'agent_upload_finish', 'agent_upload_release', 'agent_upload_sweep') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO marie_app', f);
  END LOOP;
END
$$;
