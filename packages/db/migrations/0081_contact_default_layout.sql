-- 0081 a default layout per contact (ADR-0050, slice 6).
--
-- A contact may name the layout the documents to it are drawn with: null follows the organization's standard, the text `marie_standard` is the built-in
-- layout, anything else is the id of a `document_layout`. A text, not a foreign key, as `document.layout_ref` (migration 0079): a layout is never deleted,
-- only marked deleted, and a contact whose layout was marked deleted gets the standard layout when a document is drawn; the commands check the id when it is chosen.

ALTER TABLE contact ADD COLUMN default_layout_ref text;
ALTER TABLE contact ADD CONSTRAINT contact_default_layout_ref_shape CHECK (default_layout_ref IS NULL OR default_layout_ref = 'marie_standard' OR default_layout_ref ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
