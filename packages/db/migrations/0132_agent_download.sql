-- 0132 download addresses for agents (ADR-0073, slice 3).
--
--   * the mirror of 0119: an agent asks for a short-lived key and fetches each file with it from `GET /api/agent-downloads/<number>`;
--     only the SHA-256 of the key is stored;
--   * own tables, so that a key for uploads can never read and a key for downloads can never store;
--   * a number is used up when its file starts to leave (`used_at`), whether it arrives or not: a key that leaked later opens nothing;
--   * the download has no session and no organization yet, so it goes through SECURITY DEFINER functions (agent_download_*). The server
--     then checks the grant, the membership and the scope as for every MCP call, and records the read in the file access log;
--   * expired downloads are removed a day after their end, with the other authorization records.

CREATE TABLE agent_download (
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
CREATE INDEX agent_download_by_grant ON agent_download (organization_id, grant_id, expires_at);

CREATE TABLE agent_download_file (
  download_id     uuid        NOT NULL,
  number          integer     NOT NULL CHECK (number BETWEEN 1 AND 50),
  organization_id uuid        NOT NULL,
  -- which file (receipt and file id); never the bytes
  spec            jsonb       NOT NULL,
  used_at         timestamptz,
  PRIMARY KEY (download_id, number),
  FOREIGN KEY (organization_id, download_id) REFERENCES agent_download (organization_id, id) ON DELETE CASCADE
);

ALTER TABLE agent_download ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_download FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON agent_download USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
ALTER TABLE agent_download_file ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_download_file FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON agent_download_file USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
GRANT SELECT, INSERT, UPDATE ON agent_download, agent_download_file TO marie_app;

DO $$
DECLARE
  owner_role name := current_user;
BEGIN
  -- The definer functions find a download across organizations (the key names it, not the organization).
  EXECUTE format('CREATE POLICY definer_access ON agent_download TO %I USING (true) WITH CHECK (true)', owner_role);
  EXECUTE format('CREATE POLICY definer_access ON agent_download_file TO %I USING (true) WITH CHECK (true)', owner_role);
END
$$;

-- A key that is unknown, cancelled or expired gives no row at all. Revocation of the grant is checked by the caller (resolveGrant).
CREATE FUNCTION agent_download_find(p_hash bytea, p_number integer, p_now timestamptz)
RETURNS TABLE (download_id uuid, organization_id uuid, grant_id uuid, oidc_grant_id text, client_id text, user_id uuid, spec jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT d.id, d.organization_id, g.id, g.oidc_grant_id, g.client_id, g.granted_by_user_id, f.spec
  FROM public.agent_download d
  JOIN public.agent_download_file f ON f.download_id = d.id AND f.number = p_number
  JOIN public.agent_grant g ON g.id = d.grant_id
  WHERE d.key_hash = p_hash AND d.cancelled_at IS NULL AND d.expires_at > p_now AND g.oidc_grant_id IS NOT NULL
$$;

-- Atomic: of two callers one gets true, and nobody after that.
CREATE FUNCTION agent_download_take(p_download_id uuid, p_number integer, p_now timestamptz) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  UPDATE public.agent_download_file SET used_at = p_now WHERE download_id = p_download_id AND number = p_number AND used_at IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n = 1;
END
$$;

CREATE FUNCTION agent_download_sweep(p_now timestamptz) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  n integer;
BEGIN
  DELETE FROM public.agent_download WHERE expires_at < p_now - interval '1 day';
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;

DO $$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN
    ('agent_download_find', 'agent_download_take', 'agent_download_sweep') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO marie_app', f);
  END LOOP;
END
$$;
