-- 0097 further images of a layout (ADR-0050, slice 6): the image files of the image extras of a layout (a seal, a signature as a picture).
--
--   * `extra_image_file_ids`: a JSON object from the id of an image extra in the layout data to the id of a stored file (PNG or JPEG, the same file object
--     as a logo). It lives on the version row, which is written once (the guard of 0078 holds for the new column too): changing an image is a new version.
--   * A JSON object cannot carry a foreign key, so an insert trigger checks that every named file is a file of the organization.
--   * A file named here is served to the layout editor like a logo (the application's `isLogo` looks at this column too).

ALTER TABLE document_layout_version
  ADD COLUMN extra_image_file_ids jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(extra_image_file_ids) = 'object');

CREATE FUNCTION document_layout_version_extra_files_check() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  missing text;
BEGIN
  SELECT entry.value INTO missing
  FROM jsonb_each_text(NEW.extra_image_file_ids) AS entry
  WHERE NOT EXISTS (SELECT 1 FROM file WHERE file.organization_id = NEW.organization_id AND file.id::text = entry.value)
  LIMIT 1;
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'marie:layout_file_unknown: % is not a file of the organization', missing USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER document_layout_version_extra_files BEFORE INSERT ON document_layout_version FOR EACH ROW EXECUTE FUNCTION document_layout_version_extra_files_check();
