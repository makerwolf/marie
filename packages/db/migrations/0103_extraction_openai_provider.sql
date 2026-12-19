-- 0103 a second provider for reading documents (ADR-0063 section 5, points 1, 3, 4, 6 and 10).
--
--   * extraction_setting: `state` gains 'openai_compatible' (a base URL, a model name and an optional reasoning effort of an OpenAI-compatible
--     provider). `reasoning_effort` is text, null. The consent to send documents to a public host lives on the same row, independent of the state:
--     `external_consent` (jsonb: provider name, host, country, storage statement, agreement concluded), `external_consent_at` and
--     `external_consent_by` (the id of the person) are all set or all null. A consent is for one host: the application compares it with the host of `url`.
--   * extraction_token: the token of the organization's account at the provider, at most one row per organization, sealed by the application like
--     the YAXI key (0051): the database only checks the layout of a sealed value. `extraction_token_secrets` and `extraction_token_reseal` serve
--     `pnpm secrets:reseal` and are for the owner role only. The token is never in the audit log.
--   * extraction_run: the host that answered (`provider_host`) and the four token counts the provider reported, all null until a run fills them.

ALTER TABLE extraction_setting DROP CONSTRAINT extraction_setting_state_check;
ALTER TABLE extraction_setting DROP CONSTRAINT extraction_setting_check;
ALTER TABLE extraction_setting ADD COLUMN reasoning_effort    text        NULL CHECK (reasoning_effort IS NULL OR reasoning_effort ~ '^[a-z][a-z_-]{0,31}$');
ALTER TABLE extraction_setting ADD COLUMN external_consent    jsonb       NULL CHECK (external_consent IS NULL OR jsonb_typeof(external_consent) = 'object');
ALTER TABLE extraction_setting ADD COLUMN external_consent_at timestamptz NULL;
ALTER TABLE extraction_setting ADD COLUMN external_consent_by text        NULL CHECK (external_consent_by IS NULL OR length(external_consent_by) BETWEEN 1 AND 200);
ALTER TABLE extraction_setting ADD CONSTRAINT extraction_setting_state_check CHECK (state IN ('off', 'ollama', 'openai_compatible'));
ALTER TABLE extraction_setting ADD CONSTRAINT extraction_setting_shape CHECK (
  (state = 'ollama' AND url IS NOT NULL AND model IS NOT NULL AND reasoning_effort IS NULL)
  OR (state = 'openai_compatible' AND url IS NOT NULL AND model IS NOT NULL)
  OR (state = 'off' AND url IS NULL AND model IS NULL AND NOT trusted_network AND reasoning_effort IS NULL)
);
ALTER TABLE extraction_setting ADD CONSTRAINT extraction_setting_consent_whole CHECK (
  (external_consent IS NULL AND external_consent_at IS NULL AND external_consent_by IS NULL)
  OR (external_consent IS NOT NULL AND external_consent_at IS NOT NULL AND external_consent_by IS NOT NULL)
);
COMMENT ON COLUMN extraction_setting.external_consent IS 'What a person confirmed before documents may go to one public host (ADR-0063): providerName, host, country, storageStatement, agreementConcluded.';

CREATE TABLE extraction_token (
  organization_id   uuid        PRIMARY KEY REFERENCES organization (id),
  -- 0x01 | key id (4) | nonce (12) | ciphertext | tag (16): the layout of a sealed value
  token_sealed      bytea       NOT NULL CHECK (length(token_sealed) >= 34 AND get_byte(token_sealed, 0) = 1),
  set_at            timestamptz NOT NULL DEFAULT now(),
  set_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  set_by_actor_id   text        NOT NULL DEFAULT app_actor_id()
);
COMMENT ON TABLE extraction_token IS 'The token of the organization''s account at an OpenAI-compatible provider; sealed with MARIE_SECRET_KEY like the YAXI key (ADR-0063).';

ALTER TABLE extraction_token ENABLE ROW LEVEL SECURITY;
ALTER TABLE extraction_token FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON extraction_token USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());

CREATE TRIGGER extraction_token_truncate BEFORE TRUNCATE ON extraction_token FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();

CREATE FUNCTION public.extraction_token_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS
$$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.organization_id <> OLD.organization_id THEN
    RAISE EXCEPTION 'marie:settings_kept: the organization of the extraction token cannot change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- A re-seal by the operator command (key rotation) changes the sealed value only: it keeps who set the token and when.
  IF TG_OP = 'UPDATE' AND public.app_actor_id() = 'key-rotation' THEN
    RETURN NEW;
  END IF;
  NEW.set_at := now();
  NEW.set_by_actor_type := public.app_actor_type();
  NEW.set_by_actor_id := public.app_actor_id();
  IF NEW.set_by_actor_type IS NULL OR NEW.set_by_actor_id IS NULL THEN
    RAISE EXCEPTION 'marie:actor_missing: changing the extraction token needs app.actor_type and app.actor_id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER extraction_token_guard BEFORE INSERT OR UPDATE ON extraction_token
  FOR EACH ROW EXECUTE FUNCTION public.extraction_token_guard();

GRANT SELECT, INSERT, UPDATE, DELETE ON extraction_token TO marie_app;

-- key rotation across all organizations: the owner role only (see 0043, 0047, 0048 and 0051)
DO $$
DECLARE
  owner_role name := current_user;
BEGIN
  EXECUTE format('CREATE POLICY definer_select ON public.extraction_token FOR SELECT TO %I USING (true)', owner_role);
  EXECUTE format('CREATE POLICY definer_update ON public.extraction_token FOR UPDATE TO %I USING (true) WITH CHECK (true)', owner_role);
END
$$;

CREATE FUNCTION public.extraction_token_secrets() RETURNS TABLE (organization_id uuid, token_sealed bytea)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT t.organization_id, t.token_sealed FROM public.extraction_token t
$$;

-- Compare-and-set: replaces token_sealed only while it still equals what was read.
CREATE FUNCTION public.extraction_token_reseal(p_organization_id uuid, p_old_sealed bytea, p_new_sealed bytea) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS
$$
DECLARE
  prev_type text := current_setting('app.actor_type', true);
  prev_id   text := current_setting('app.actor_id', true);
BEGIN
  PERFORM set_config('app.actor_type', 'system', true);
  PERFORM set_config('app.actor_id', 'key-rotation', true);
  UPDATE public.extraction_token
  SET token_sealed = p_new_sealed
  WHERE organization_id = p_organization_id AND token_sealed = p_old_sealed;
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
             AND p.proname IN ('extraction_token_secrets', 'extraction_token_reseal') LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM marie_app', f);
  END LOOP;
END
$$;

ALTER TABLE extraction_run ADD COLUMN provider_host     text NULL CHECK (provider_host IS NULL OR length(provider_host) BETWEEN 1 AND 253);
ALTER TABLE extraction_run ADD COLUMN tokens_prompt     int  NULL CHECK (tokens_prompt IS NULL OR tokens_prompt >= 0);
ALTER TABLE extraction_run ADD COLUMN tokens_cached     int  NULL CHECK (tokens_cached IS NULL OR tokens_cached >= 0);
ALTER TABLE extraction_run ADD COLUMN tokens_completion int  NULL CHECK (tokens_completion IS NULL OR tokens_completion >= 0);
ALTER TABLE extraction_run ADD COLUMN tokens_reasoning  int  NULL CHECK (tokens_reasoning IS NULL OR tokens_reasoning >= 0);
COMMENT ON COLUMN extraction_run.provider_host IS 'The host of an OpenAI-compatible provider that answered a model run (ADR-0063); null for Ollama and before 0103.';
