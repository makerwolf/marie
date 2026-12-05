-- 0051 bank_fetch_key: the key of the organization's own YAXI account for the bank fetch (ADR-0032, section 1, amended 2026-12-05).
--
--   * bank_fetch_key: at most one row per organization. The key id is plain text, the secret is stored sealed by the application like the mail
--     password (0016): the database only checks the layout of a sealed value. A row is replaced in place and deleted when a person removes the key
--     (the connections stay; their fetch pauses). Who set it and when are stamped on the row; the audit log keeps the history, never the secret.
--   * Like the mail password and the connection data (0043, 0047, 0048): the application role reads the rows of its own organization only (row-level
--     security) and has no function that reads them across organizations. `bank_fetch_key_secrets` and `bank_fetch_key_reseal` serve the operator
--     command `pnpm secrets:reseal` and are for the owner role only.
--   * `bank_connection_schedule()` (0050) now lists the connections of organizations that have a key only: an organization without one is not
--     fetched for, and the schedule does not even look at it.

CREATE TABLE bank_fetch_key (
  organization_id   uuid        PRIMARY KEY REFERENCES organization (id),
  provider          text        NOT NULL CHECK (provider IN ('yaxi')),
  key_id            text        NOT NULL CHECK (length(btrim(key_id)) BETWEEN 1 AND 200),
  -- 0x01 | key id (4) | nonce (12) | ciphertext | tag (16): the layout of a sealed value
  secret_sealed     bytea       NOT NULL CHECK (length(secret_sealed) >= 34 AND get_byte(secret_sealed, 0) = 1),
  set_at            timestamptz NOT NULL DEFAULT now(),
  set_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  set_by_actor_id   text        NOT NULL DEFAULT app_actor_id()
);
COMMENT ON TABLE bank_fetch_key IS 'The key of the organization''s own YAXI account for the bank fetch; the secret is sealed with MARIE_SECRET_KEY like the mail password (ADR-0032).';

ALTER TABLE bank_fetch_key ENABLE ROW LEVEL SECURITY;
ALTER TABLE bank_fetch_key FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON bank_fetch_key USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());

CREATE TRIGGER bank_fetch_key_truncate BEFORE TRUNCATE ON bank_fetch_key FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();

-- The organization a key belongs to never changes; every change stamps who made it and when.
CREATE FUNCTION public.bank_fetch_key_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS
$$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.organization_id <> OLD.organization_id THEN
    RAISE EXCEPTION 'marie:settings_kept: the organization of the bank fetch key cannot change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- A re-seal by the operator command (key rotation) changes the sealed value only: it keeps who set the key and when.
  IF TG_OP = 'UPDATE' AND NEW.key_id = OLD.key_id AND NEW.provider = OLD.provider AND public.app_actor_id() = 'key-rotation' THEN
    RETURN NEW;
  END IF;
  NEW.set_at := now();
  NEW.set_by_actor_type := public.app_actor_type();
  NEW.set_by_actor_id := public.app_actor_id();
  IF NEW.set_by_actor_type IS NULL OR NEW.set_by_actor_id IS NULL THEN
    RAISE EXCEPTION 'marie:actor_missing: changing the bank fetch key needs app.actor_type and app.actor_id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER bank_fetch_key_guard BEFORE INSERT OR UPDATE ON bank_fetch_key
  FOR EACH ROW EXECUTE FUNCTION public.bank_fetch_key_guard();

GRANT SELECT, INSERT, UPDATE, DELETE ON bank_fetch_key TO marie_app;

-- ---------------------------------------------------------------------------------------------------------------
-- key rotation across all organizations: the owner role only (see 0043, 0047 and 0048)
-- ---------------------------------------------------------------------------------------------------------------

DO $$
DECLARE
  owner_role name := current_user;
BEGIN
  EXECUTE format('CREATE POLICY definer_select ON public.bank_fetch_key FOR SELECT TO %I USING (true)', owner_role);
  EXECUTE format('CREATE POLICY definer_update ON public.bank_fetch_key FOR UPDATE TO %I USING (true) WITH CHECK (true)', owner_role);
END
$$;

CREATE FUNCTION public.bank_fetch_key_secrets() RETURNS TABLE (organization_id uuid, secret_sealed bytea)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT k.organization_id, k.secret_sealed FROM public.bank_fetch_key k
$$;

-- Compare-and-set: replaces secret_sealed only while it still equals what was read.
CREATE FUNCTION public.bank_fetch_key_reseal(p_organization_id uuid, p_old_sealed bytea, p_new_sealed bytea) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$
DECLARE
  prev_type text := current_setting('app.actor_type', true);
  prev_id   text := current_setting('app.actor_id', true);
BEGIN
  PERFORM set_config('app.actor_type', 'system', true);
  PERFORM set_config('app.actor_id', 'key-rotation', true);
  UPDATE public.bank_fetch_key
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
             AND p.proname IN ('bank_fetch_key_secrets', 'bank_fetch_key_reseal') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM marie_app', f);
  END LOOP;
END
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- the schedule looks only at organizations that have a key
-- ---------------------------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.bank_connection_schedule()
RETURNS TABLE (organization_id uuid, bank_account_id uuid, fetched_from date, last_fetch_at timestamptz, last_fetch_result text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.organization_id, c.bank_account_id, c.fetched_from, c.last_fetch_at, c.last_fetch_result
  FROM public.bank_connection c
  WHERE c.status = 'active'
    AND EXISTS (SELECT 1 FROM public.bank_fetch_key k WHERE k.organization_id = c.organization_id)
  ORDER BY c.last_fetch_at NULLS FIRST, c.id
$$;
