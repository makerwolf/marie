-- 0048 bank_connection: the connection of a bank account to its bank through a provider (ADR-0032, sections 2 and 4).
--
--   * bank_connection: at most one per bank account that is not ended (partial unique index). It names the bank the provider knows,
--     the account as the bank writes it (IBAN and currency go back to the provider unchanged), the day the fetch becomes the source
--     (fetched_from) and the day the consent of the bank ends (consent_until: the day of connecting + 180 days).
--   * connection_sealed: the provider's connection data, sealed by the application like the mail password (0016): the database only
--     checks the layout of a sealed value. It is cleared when the connection ends; an ended connection is final (a new one is a new row).
--   * Like the mail password and the authenticator secrets (0043, 0047): the application role reads the rows of its own organization
--     only (row-level security) and has no function that reads them across organizations. `bank_connection_secrets` and
--     `bank_connection_reseal` serve the operator command `pnpm secrets:reseal` and are for the owner role only.

CREATE TABLE bank_connection (
  id                    uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id       uuid        NOT NULL REFERENCES organization (id),
  bank_account_id       uuid        NOT NULL,
  provider              text        NOT NULL CHECK (provider IN ('yaxi')),
  provider_bank_id      text        NOT NULL CHECK (length(provider_bank_id) BETWEEN 1 AND 200),
  bank_name             text        NOT NULL CHECK (length(bank_name) BETWEEN 1 AND 300),
  -- as the bank wrote it (spaces and case included)
  iban                  text        NOT NULL CHECK (length(btrim(iban)) BETWEEN 5 AND 60),
  currency              char(3)     NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  -- 0x01 | key id (4) | nonce (12) | ciphertext | tag (16): the layout of a sealed value
  connection_sealed     bytea       CHECK (connection_sealed IS NULL OR (length(connection_sealed) >= 34 AND get_byte(connection_sealed, 0) = 1)),
  status                text        NOT NULL CHECK (status IN ('active', 'needs_person', 'ended')),
  fetched_from          date        NOT NULL,
  consent_until         date        NOT NULL,
  last_day              date,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  created_by_actor_id   text        NOT NULL DEFAULT app_actor_id(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  updated_by_actor_id   text        NOT NULL DEFAULT app_actor_id(),
  ended_at              timestamptz,
  ended_by_actor_type   text,
  ended_by_actor_id     text,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, bank_account_id) REFERENCES bank_account (organization_id, id),
  -- an ended connection has its last day and no data; one that is not ended has data and no end
  CONSTRAINT bank_connection_end_state CHECK (
    (status = 'ended' AND connection_sealed IS NULL AND last_day IS NOT NULL AND ended_at IS NOT NULL AND ended_by_actor_type IS NOT NULL AND ended_by_actor_id IS NOT NULL)
    OR (status <> 'ended' AND connection_sealed IS NOT NULL AND last_day IS NULL AND ended_at IS NULL AND ended_by_actor_type IS NULL AND ended_by_actor_id IS NULL)
  )
);
COMMENT ON TABLE bank_connection IS 'The connection of a bank account to its bank through a provider; the sealed connection data is cleared when it ends (ADR-0032).';
COMMENT ON COLUMN bank_connection.fetched_from IS 'The first booking day the fetch is the source for; statement files cover the days before it (ADR-0032, section 4).';
COMMENT ON COLUMN bank_connection.last_day IS 'Set when the connection ends: the last day the fetch was the source for; files take over after it.';
COMMENT ON COLUMN bank_connection.connection_sealed IS 'The provider''s connection data, sealed with MARIE_SECRET_KEY like the mail password; null once ended.';

CREATE UNIQUE INDEX bank_connection_one_open ON bank_connection (bank_account_id) WHERE status <> 'ended';
CREATE INDEX bank_connection_by_account ON bank_connection (organization_id, bank_account_id, id);

ALTER TABLE bank_connection ENABLE ROW LEVEL SECURITY;
ALTER TABLE bank_connection FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON bank_connection USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());

CREATE TRIGGER bank_connection_truncate BEFORE TRUNCATE ON bank_connection FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();

-- A connection is kept for good (an ended one stays as history); what it belongs to never changes; ended is final.
CREATE FUNCTION public.bank_connection_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'marie:bank_connection_kept: a bank connection is never deleted; end it' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status = 'ended' THEN
      RAISE EXCEPTION 'marie:bank_connection_invalid: a connection starts active' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  ELSE
    IF NEW.organization_id <> OLD.organization_id OR NEW.bank_account_id <> OLD.bank_account_id OR NEW.provider <> OLD.provider
       OR NEW.provider_bank_id <> OLD.provider_bank_id OR NEW.iban <> OLD.iban OR NEW.currency <> OLD.currency OR NEW.fetched_from <> OLD.fetched_from THEN
      RAISE EXCEPTION 'marie:bank_connection_invalid: the account, the bank and the first day of a connection cannot change' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF OLD.status = 'ended' THEN
      RAISE EXCEPTION 'marie:bank_connection_invalid: an ended connection cannot change' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.status = 'ended' THEN
      NEW.ended_at := now();
      NEW.ended_by_actor_type := public.app_actor_type();
      NEW.ended_by_actor_id := public.app_actor_id();
    END IF;
  END IF;
  NEW.updated_at := now();
  NEW.updated_by_actor_type := public.app_actor_type();
  NEW.updated_by_actor_id := public.app_actor_id();
  IF NEW.updated_by_actor_type IS NULL OR NEW.updated_by_actor_id IS NULL THEN
    RAISE EXCEPTION 'marie:actor_missing: changing a bank connection needs app.actor_type and app.actor_id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER bank_connection_guard BEFORE INSERT OR UPDATE OR DELETE ON bank_connection
  FOR EACH ROW EXECUTE FUNCTION public.bank_connection_guard();

GRANT SELECT, INSERT, UPDATE ON bank_connection TO marie_app;

-- ---------------------------------------------------------------------------------------------------------------
-- key rotation across all organizations: the owner role only (see 0043 and 0047)
-- ---------------------------------------------------------------------------------------------------------------

DO $$
DECLARE
  owner_role name := current_user;
BEGIN
  EXECUTE format('CREATE POLICY definer_select ON public.bank_connection FOR SELECT TO %I USING (true)', owner_role);
  EXECUTE format('CREATE POLICY definer_update ON public.bank_connection FOR UPDATE TO %I USING (true) WITH CHECK (true)', owner_role);
END
$$;

CREATE FUNCTION public.bank_connection_secrets() RETURNS TABLE (organization_id uuid, bank_account_id uuid, connection_sealed bytea)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.organization_id, c.bank_account_id, c.connection_sealed FROM public.bank_connection c WHERE c.connection_sealed IS NOT NULL
$$;

-- Compare-and-set: replaces connection_sealed only while it still equals what was read.
CREATE FUNCTION public.bank_connection_reseal(p_organization_id uuid, p_bank_account_id uuid, p_old_sealed bytea, p_new_sealed bytea) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$
DECLARE
  prev_type text := current_setting('app.actor_type', true);
  prev_id   text := current_setting('app.actor_id', true);
BEGIN
  PERFORM set_config('app.actor_type', 'system', true);
  PERFORM set_config('app.actor_id', 'key-rotation', true);
  UPDATE public.bank_connection
  SET connection_sealed = p_new_sealed
  WHERE organization_id = p_organization_id AND bank_account_id = p_bank_account_id AND status <> 'ended' AND connection_sealed = p_old_sealed;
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
             AND p.proname IN ('bank_connection_secrets', 'bank_connection_reseal') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM marie_app', f);
  END LOOP;
END
$$;
