-- 0078 document layouts (ADR-0050, slice 1): how an outgoing document looks, stored as data.
--
--   * `document_layout`: the name and the marks of a layout (a name, at most one standard per organization, soft delete). The layout itself
--     is in its versions. The built-in layout "MARIE Standard" is code, not a row: an organization without a standard row has it as its standard.
--   * `document_layout_version`: one saved state. Written once, never changed or deleted, as the profile versions are: an issued document
--     freezes the layout it was issued with in its own snapshot, and a stored version is what a person can bring back. The layout is plain
--     data of a schema version (the application checks it before it is stored); the logo is a stored file, as for the organization profile.

CREATE TABLE document_layout (
  id                    uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id       uuid        NOT NULL REFERENCES organization (id),
  name                  text        NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  is_standard           boolean     NOT NULL DEFAULT false,
  deleted_at            timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  created_by_actor_id   text        NOT NULL DEFAULT app_actor_id(),
  UNIQUE (organization_id, id),
  -- a deleted layout is not the standard
  CHECK (NOT (is_standard AND deleted_at IS NOT NULL))
);
-- a name is used once among the layouts that are not deleted
CREATE UNIQUE INDEX document_layout_name_once ON document_layout (organization_id, name) WHERE deleted_at IS NULL;
-- at most one standard layout per organization
CREATE UNIQUE INDEX document_layout_one_standard ON document_layout (organization_id) WHERE is_standard;

CREATE TABLE document_layout_version (
  id                    uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id       uuid        NOT NULL REFERENCES organization (id),
  layout_id             uuid        NOT NULL,
  version_no            integer     NOT NULL CHECK (version_no >= 1),
  layout                jsonb       NOT NULL CHECK (jsonb_typeof(layout) = 'object'),
  logo_file_id          uuid,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  created_by_actor_id   text        NOT NULL DEFAULT app_actor_id(),
  UNIQUE (layout_id, version_no),
  FOREIGN KEY (organization_id, layout_id) REFERENCES document_layout (organization_id, id),
  FOREIGN KEY (organization_id, logo_file_id) REFERENCES file (organization_id, id)
);
CREATE INDEX document_layout_version_by_logo ON document_layout_version (organization_id, logo_file_id) WHERE logo_file_id IS NOT NULL;

-- ---------------------------------------------------------------------------------------------------------------
-- guards
-- ---------------------------------------------------------------------------------------------------------------

CREATE FUNCTION document_layout_reject_truncate() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  RAISE EXCEPTION 'marie:layout_kept: % cannot be truncated', TG_TABLE_NAME USING ERRCODE = 'integrity_constraint_violation';
END
$$;
CREATE TRIGGER document_layout_truncate BEFORE TRUNCATE ON document_layout FOR EACH STATEMENT EXECUTE FUNCTION document_layout_reject_truncate();
CREATE TRIGGER document_layout_version_truncate BEFORE TRUNCATE ON document_layout_version FOR EACH STATEMENT EXECUTE FUNCTION document_layout_reject_truncate();

-- A layout is never deleted; only its name, its standard mark and its deletion mark change.
CREATE FUNCTION document_layout_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'marie:layout_kept: a layout is never deleted, it is marked deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.id, NEW.organization_id, NEW.created_at, NEW.created_by_actor_type, NEW.created_by_actor_id)
     IS DISTINCT FROM (OLD.id, OLD.organization_id, OLD.created_at, OLD.created_by_actor_type, OLD.created_by_actor_id) THEN
    RAISE EXCEPTION 'marie:layout_frozen: only the name and the marks of a layout change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER document_layout_guard BEFORE UPDATE OR DELETE ON document_layout FOR EACH ROW EXECUTE FUNCTION document_layout_guard();

-- A version is written once: to change a layout is to add a version.
CREATE FUNCTION document_layout_version_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  RAISE EXCEPTION 'marie:layout_frozen: a layout version cannot be changed or deleted; save a new version' USING ERRCODE = 'integrity_constraint_violation';
END
$$;
CREATE TRIGGER document_layout_version_guard BEFORE UPDATE OR DELETE ON document_layout_version FOR EACH ROW EXECUTE FUNCTION document_layout_version_guard();

-- ---------------------------------------------------------------------------------------------------------------
-- tenant isolation and grants
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE document_layout ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_layout FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON document_layout USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
ALTER TABLE document_layout_version ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_layout_version FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON document_layout_version USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());

GRANT SELECT, INSERT ON document_layout, document_layout_version TO marie_app;
GRANT UPDATE (name, is_standard, deleted_at) ON document_layout TO marie_app;
