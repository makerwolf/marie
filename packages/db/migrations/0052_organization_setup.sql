-- 0052 organization_setup: the answer to the first question and the dismissed set-up list (ADR-0033, sections 1 and 2).
--
--   * organization_setup: at most one row per organization. `origin` says where the data comes from ('sevdesk': move from the old system, 'new':
--     start new; null: not answered yet). `list_dismissed` hides the set-up list on the overview. Both only steer screens, so they may change any
--     time. Everything else the list shows is read from what exists. Who changed the row last and when are stamped on it; the audit log keeps the history.
--   * Like the other settings of an organization: the application role reads and writes the row of its own organization only (row-level security).

CREATE TABLE organization_setup (
  organization_id       uuid        PRIMARY KEY REFERENCES organization (id),
  origin                text        NULL CHECK (origin IN ('sevdesk', 'new')),
  list_dismissed        boolean     NOT NULL DEFAULT false,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  updated_by_actor_id   text        NOT NULL DEFAULT app_actor_id()
);
COMMENT ON TABLE organization_setup IS 'The answer to "move from the old system or start new" and whether the set-up list is dismissed (ADR-0033); steers screens only.';

ALTER TABLE organization_setup ENABLE ROW LEVEL SECURITY;
ALTER TABLE organization_setup FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON organization_setup USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());

CREATE TRIGGER organization_setup_truncate BEFORE TRUNCATE ON organization_setup FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();

-- The organization a row belongs to never changes; every change stamps who made it and when.
CREATE FUNCTION public.organization_setup_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS
$$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.organization_id <> OLD.organization_id THEN
    RAISE EXCEPTION 'marie:settings_kept: the organization of the set-up row cannot change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  NEW.updated_at := now();
  NEW.updated_by_actor_type := public.app_actor_type();
  NEW.updated_by_actor_id := public.app_actor_id();
  IF NEW.updated_by_actor_type IS NULL OR NEW.updated_by_actor_id IS NULL THEN
    RAISE EXCEPTION 'marie:actor_missing: changing the set-up needs app.actor_type and app.actor_id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER organization_setup_guard BEFORE INSERT OR UPDATE ON organization_setup
  FOR EACH ROW EXECUTE FUNCTION public.organization_setup_guard();

GRANT SELECT, INSERT, UPDATE ON organization_setup TO marie_app;
