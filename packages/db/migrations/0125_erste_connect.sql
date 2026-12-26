-- 0125 erste_connect: Erste Connect as a second provider of the bank fetch (ADR-0077).
--
--   * bank_connection.provider may be erste_connect.
--   * bank_erste_connect: at most one row per organization. The environment, the client id and the day the client certificate ends are plain; the
--     credentials and the wallet are one JSON value stored sealed by the application like the YAXI key (0051): the database only checks the layout.
--     A row is replaced in place and deleted when a person removes the credentials (the connections stay; their fetch pauses).
--   * Like the YAXI key: the application role reads the rows of its own organization only, and `bank_erste_connect_secrets` and
--     `bank_erste_connect_reseal` serve the operator command `pnpm secrets:reseal` and are for the owner role only.
--   * `bank_connection_schedule()` lists a connection only where the organization has the key or the credentials of the connection's provider.

ALTER TABLE bank_connection DROP CONSTRAINT bank_connection_provider_check;
ALTER TABLE bank_connection ADD CONSTRAINT bank_connection_provider_check CHECK (provider IN ('yaxi', 'erste_connect'));

CREATE TABLE bank_erste_connect (
  organization_id   uuid        PRIMARY KEY REFERENCES organization (id),
  environment       text        NOT NULL CHECK (environment IN ('sandbox', 'production')),
  client_id         text        NOT NULL CHECK (length(btrim(client_id)) BETWEEN 1 AND 200),
  certificate_until date        NOT NULL,
  -- 0x01 | key id (4) | nonce (12) | ciphertext | tag (16): the layout of a sealed value
  secret_sealed     bytea       NOT NULL CHECK (length(secret_sealed) >= 34 AND get_byte(secret_sealed, 0) = 1),
  set_at            timestamptz NOT NULL DEFAULT now(),
  set_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  set_by_actor_id   text        NOT NULL DEFAULT app_actor_id()
);
COMMENT ON TABLE bank_erste_connect IS 'The credentials of the organization for Erste Connect; they and the wallet are sealed with MARIE_SECRET_KEY like the YAXI key (ADR-0077).';

ALTER TABLE bank_erste_connect ENABLE ROW LEVEL SECURITY;
ALTER TABLE bank_erste_connect FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON bank_erste_connect USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());

CREATE TRIGGER bank_erste_connect_truncate BEFORE TRUNCATE ON bank_erste_connect FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();

-- The organization never changes; every change stamps who made it and when.
CREATE FUNCTION public.bank_erste_connect_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS
$$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.organization_id <> OLD.organization_id THEN
    RAISE EXCEPTION 'marie:settings_kept: the organization of the Erste Connect credentials cannot change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- A re-seal by the operator command (key rotation) changes the sealed value only: it keeps who set the credentials and when.
  IF TG_OP = 'UPDATE' AND NEW.environment = OLD.environment AND NEW.client_id = OLD.client_id AND NEW.certificate_until = OLD.certificate_until AND public.app_actor_id() = 'key-rotation' THEN
    RETURN NEW;
  END IF;
  NEW.set_at := now();
  NEW.set_by_actor_type := public.app_actor_type();
  NEW.set_by_actor_id := public.app_actor_id();
  IF NEW.set_by_actor_type IS NULL OR NEW.set_by_actor_id IS NULL THEN
    RAISE EXCEPTION 'marie:actor_missing: changing the Erste Connect credentials needs app.actor_type and app.actor_id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER bank_erste_connect_guard BEFORE INSERT OR UPDATE ON bank_erste_connect
  FOR EACH ROW EXECUTE FUNCTION public.bank_erste_connect_guard();

GRANT SELECT, INSERT, UPDATE, DELETE ON bank_erste_connect TO marie_app;

-- ---------------------------------------------------------------------------------------------------------------
-- key rotation across all organizations: the owner role only (see 0051)
-- ---------------------------------------------------------------------------------------------------------------

DO $$
DECLARE
  owner_role name := current_user;
BEGIN
  EXECUTE format('CREATE POLICY definer_select ON public.bank_erste_connect FOR SELECT TO %I USING (true)', owner_role);
  EXECUTE format('CREATE POLICY definer_update ON public.bank_erste_connect FOR UPDATE TO %I USING (true) WITH CHECK (true)', owner_role);
END
$$;

CREATE FUNCTION public.bank_erste_connect_secrets() RETURNS TABLE (organization_id uuid, secret_sealed bytea)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT e.organization_id, e.secret_sealed FROM public.bank_erste_connect e
$$;

-- Compare-and-set: replaces secret_sealed only while it still equals what was read.
CREATE FUNCTION public.bank_erste_connect_reseal(p_organization_id uuid, p_old_sealed bytea, p_new_sealed bytea) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$
DECLARE
  prev_type text := current_setting('app.actor_type', true);
  prev_id   text := current_setting('app.actor_id', true);
BEGIN
  PERFORM set_config('app.actor_type', 'system', true);
  PERFORM set_config('app.actor_id', 'key-rotation', true);
  UPDATE public.bank_erste_connect
  SET secret_sealed = p_new_sealed
  WHERE organization_id = p_organization_id AND secret_sealed = p_old_sealed;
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
             AND p.proname IN ('bank_erste_connect_secrets', 'bank_erste_connect_reseal') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM marie_app', f);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- the schedule looks only at connections whose provider the organization has set up
-- ---------------------------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.bank_connection_schedule()
RETURNS TABLE (organization_id uuid, bank_account_id uuid, fetched_from date, last_fetch_at timestamptz, last_fetch_result text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.organization_id, c.bank_account_id, c.fetched_from, c.last_fetch_at, c.last_fetch_result
  FROM public.bank_connection c
  WHERE c.status = 'active'
    AND (
      (c.provider = 'yaxi' AND EXISTS (SELECT 1 FROM public.bank_fetch_key k WHERE k.organization_id = c.organization_id))
      OR (c.provider = 'erste_connect' AND EXISTS (SELECT 1 FROM public.bank_erste_connect e WHERE e.organization_id = c.organization_id))
    )
  ORDER BY c.last_fetch_at NULLS FIRST, c.id
$$;
