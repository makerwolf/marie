-- 0091 extraction_setting: how the organization reads documents with a model (ADR-0056, replaces section 2 of ADR-0030).
--
--   * extraction_setting: at most one row per organization. No row means "not decided". `state` is 'off' (the organization works without
--     extraction, by choice) or 'ollama' (an address and the tag of a vision model). `trusted_network` is the person's statement that an address
--     which is not this machine belongs to a machine and a network they trust; it is stored with the setting. Who changed the row last and when
--     are stamped on it; the audit log keeps the history (old and new state, address and model).
--   * Like the other settings of an organization (0052): the application role reads and writes the row of its own organization only (row-level
--     security). A row is replaced in place; there is no delete.

CREATE TABLE extraction_setting (
  organization_id       uuid        PRIMARY KEY REFERENCES organization (id),
  state                 text        NOT NULL CHECK (state IN ('off', 'ollama')),
  url                   text        NULL CHECK (url IS NULL OR length(url) BETWEEN 1 AND 500),
  model                 text        NULL CHECK (model IS NULL OR length(btrim(model)) BETWEEN 1 AND 300),
  trusted_network       boolean     NOT NULL DEFAULT false,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  updated_by_actor_id   text        NOT NULL DEFAULT app_actor_id(),
  CHECK ((state = 'ollama' AND url IS NOT NULL AND model IS NOT NULL) OR (state = 'off' AND url IS NULL AND model IS NULL AND NOT trusted_network))
);
COMMENT ON TABLE extraction_setting IS 'Whether and how the organization reads documents with a local model (ADR-0056); no row: not decided.';

ALTER TABLE extraction_setting ENABLE ROW LEVEL SECURITY;
ALTER TABLE extraction_setting FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON extraction_setting USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());

CREATE TRIGGER extraction_setting_truncate BEFORE TRUNCATE ON extraction_setting FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();

-- The organization a row belongs to never changes; every change stamps who made it and when.
CREATE FUNCTION public.extraction_setting_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS
$$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.organization_id <> OLD.organization_id THEN
    RAISE EXCEPTION 'marie:settings_kept: the organization of the extraction setting cannot change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  NEW.updated_at := now();
  NEW.updated_by_actor_type := public.app_actor_type();
  NEW.updated_by_actor_id := public.app_actor_id();
  IF NEW.updated_by_actor_type IS NULL OR NEW.updated_by_actor_id IS NULL THEN
    RAISE EXCEPTION 'marie:actor_missing: changing the extraction setting needs app.actor_type and app.actor_id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER extraction_setting_guard BEFORE INSERT OR UPDATE ON extraction_setting
  FOR EACH ROW EXECUTE FUNCTION public.extraction_setting_guard();

GRANT SELECT, INSERT, UPDATE ON extraction_setting TO marie_app;
