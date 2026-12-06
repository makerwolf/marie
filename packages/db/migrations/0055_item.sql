-- 0055 item: the items catalogue (ADR-0036), a template for document lines.
--
-- An item is copied into a line by the editor; the line keeps everything it needs and remembers the item only to find the documents of an item
-- (`document_line.item_id`, nullable, no cascade: an item that a line names cannot be deleted, it is archived instead). A change of an item changes no document.
CREATE TABLE item (
  id               uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id  uuid        NOT NULL REFERENCES organization (id),
  number           text        CHECK (length(number) BETWEEN 1 AND 50),
  name             text        NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  description      text        CHECK (length(description) BETWEEN 1 AND 2000),
  unit             text        NOT NULL CHECK (unit IN ('piece', 'hour', 'day', 'month', 'flat', 'km', 'set')),
  -- net price per unit in minor units of the base currency
  unit_price_net   bigint      NOT NULL CHECK (unit_price_net >= 0),
  account_id       uuid,
  tax_code_key     text        CHECK (length(tax_code_key) BETWEEN 1 AND 100),
  archived_at      timestamptz,
  version          integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, account_id) REFERENCES account (organization_id, id)
);
CREATE UNIQUE INDEX item_number_unique ON item (organization_id, number) WHERE number IS NOT NULL;
CREATE INDEX item_by_name ON item (organization_id, lower(name), id);

ALTER TABLE item ENABLE ROW LEVEL SECURITY;
ALTER TABLE item FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON item USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
CREATE TRIGGER item_truncate BEFORE TRUNCATE ON item FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();
GRANT SELECT, INSERT, UPDATE, DELETE ON item TO marie_app;

ALTER TABLE document_line ADD COLUMN item_id uuid;
ALTER TABLE document_line ADD CONSTRAINT document_line_item_fk FOREIGN KEY (organization_id, item_id) REFERENCES item (organization_id, id);
CREATE INDEX document_line_by_item ON document_line (organization_id, item_id) WHERE item_id IS NOT NULL;

-- The lines of a revision as JSON (0013) are compared with the lines of the document by the guards. A line without an item must look as it did
-- before this column existed (no key), or every revision issued earlier would differ from its document; a line with an item carries `item_id`,
-- so that restoring a revision (jsonb_populate_recordset) brings the item back.
CREATE OR REPLACE FUNCTION document_lines_json(p_organization uuid, p_document uuid) RETURNS jsonb
LANGUAGE sql STABLE AS
$$
  SELECT coalesce(jsonb_agg(to_jsonb(l) - 'id' - 'organization_id' - 'document_id' - (CASE WHEN l.item_id IS NULL THEN 'item_id' ELSE 'id' END) ORDER BY l.position), '[]'::jsonb)
  FROM document_line l WHERE l.organization_id = p_organization AND l.document_id = p_document
$$;
