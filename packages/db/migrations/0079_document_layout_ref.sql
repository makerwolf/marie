-- 0079 the choice of layout on a draft (ADR-0050, slice 5).
--
-- A draft of an invoice or an estimate (the `document` table holds both) may name the layout it is drawn with: null follows the organization's
-- standard (a reopened document: the layout of its snapshot), the text `marie_standard` is the built-in layout, anything else is the id of an
-- `document_layout`. It is a text, not a foreign key, on purpose: a layout is never deleted, only marked deleted, and a draft whose layout was marked
-- deleted falls back to the standard when it is drawn (ADR-0050 section 6); the commands check the id when it is chosen. What an issued document was
-- drawn with is in its `rendering` snapshot, as before; the issue clears the choice (the row of an issued document does not change otherwise).

ALTER TABLE document ADD COLUMN layout_ref text;
ALTER TABLE document ADD CONSTRAINT document_layout_ref_shape CHECK (layout_ref IS NULL OR layout_ref = 'marie_standard' OR layout_ref ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$');
