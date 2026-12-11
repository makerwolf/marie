-- 0082 own fonts of an organization (ADR-0050, slice 6): the font files a person uploaded, for the layouts to name as `own:<id>`.
--
--   * One row is one font: a name and up to four stored files (regular is required; bold, italic and bold italic are optional). The files are the same
--     file objects as a logo (`file`, same hash, same retention). A row is never changed after creation (another file is another font): only `deleted_at` is set,
--     and a row is never deleted, so that a document issued with the font draws again with the same files.
--   * `scripts`, `tabular_figures` and `fs_type` are what the application measured at upload (fontkit). MARIE reads the technical embedding flags only; whether
--     a licence allows the use is the person's statement: `licence_confirmed_*` records who made it and when (written with the row).
--   * The layout version does not copy font files: it names `own:<id>` in its data. A layout of a current version that names the font stops its deletion
--     (the command checks it, `font_in_use`). The frozen layout of an issued document carries the file ids (`rendering.layout.fonts`).

CREATE TABLE layout_font (
  id                              uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id                 uuid        NOT NULL REFERENCES organization (id),
  name                            text        NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  regular_file_id                 uuid        NOT NULL,
  bold_file_id                    uuid,
  italic_file_id                  uuid,
  bold_italic_file_id             uuid,
  scripts                         text[]      NOT NULL,
  tabular_figures                 boolean     NOT NULL,
  fs_type                         integer     NOT NULL CHECK (fs_type BETWEEN 0 AND 65535),
  licence_confirmed_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  licence_confirmed_by_actor_id   text        NOT NULL DEFAULT app_actor_id(),
  licence_confirmed_at            timestamptz NOT NULL DEFAULT now(),
  deleted_at                      timestamptz,
  created_at                      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, regular_file_id) REFERENCES file (organization_id, id),
  FOREIGN KEY (organization_id, bold_file_id) REFERENCES file (organization_id, id),
  FOREIGN KEY (organization_id, italic_file_id) REFERENCES file (organization_id, id),
  FOREIGN KEY (organization_id, bold_italic_file_id) REFERENCES file (organization_id, id)
);
-- a name is used once among the fonts that are not deleted
CREATE UNIQUE INDEX layout_font_name_once ON layout_font (organization_id, name) WHERE deleted_at IS NULL;

-- ---------------------------------------------------------------------------------------------------------------
-- guards
-- ---------------------------------------------------------------------------------------------------------------

CREATE FUNCTION layout_font_reject_truncate() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  RAISE EXCEPTION 'marie:font_kept: % cannot be truncated', TG_TABLE_NAME USING ERRCODE = 'integrity_constraint_violation';
END
$$;
CREATE TRIGGER layout_font_truncate BEFORE TRUNCATE ON layout_font FOR EACH STATEMENT EXECUTE FUNCTION layout_font_reject_truncate();

-- A font is never deleted and never changed; its deletion mark is set once.
CREATE FUNCTION layout_font_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'marie:font_kept: a font is never deleted, it is marked deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (to_jsonb(NEW) - 'deleted_at') IS DISTINCT FROM (to_jsonb(OLD) - 'deleted_at') OR OLD.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'marie:font_frozen: a font cannot be changed; only its deletion mark is set, once' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER layout_font_guard BEFORE UPDATE OR DELETE ON layout_font FOR EACH ROW EXECUTE FUNCTION layout_font_guard();

-- ---------------------------------------------------------------------------------------------------------------
-- tenant isolation and grants
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE layout_font ENABLE ROW LEVEL SECURITY;
ALTER TABLE layout_font FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON layout_font USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());

GRANT SELECT, INSERT ON layout_font TO marie_app;
GRANT UPDATE (deleted_at) ON layout_font TO marie_app;
