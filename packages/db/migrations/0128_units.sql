-- 0128 more units for items and document lines (ADR-0079 slice 0): length, area, volume, weight and further times, and a unit the person names (`own`, with
-- `unit_name`). The unit of an issued line never changes; nothing is rewritten here.
ALTER TABLE item ADD COLUMN unit_name text;
ALTER TABLE item DROP CONSTRAINT item_unit_check;
ALTER TABLE item ADD CONSTRAINT item_unit_check CHECK (unit IN ('piece', 'hour', 'day', 'month', 'flat', 'km', 'set', 'minute', 'week', 'year', 'm', 'lfm', 'm2', 'm3', 'g', 'kg', 't', 'l', 'own'));
ALTER TABLE item ADD CONSTRAINT item_unit_name_check CHECK ((unit = 'own') = (unit_name IS NOT NULL) AND (unit_name IS NULL OR (length(unit_name) BETWEEN 1 AND 20 AND unit_name !~ '[\n\r]')));

ALTER TABLE document_line ADD COLUMN unit_name text;
ALTER TABLE document_line DROP CONSTRAINT document_line_unit_check;
ALTER TABLE document_line ADD CONSTRAINT document_line_unit_check CHECK (unit IN ('piece', 'hour', 'day', 'month', 'flat', 'km', 'set', 'minute', 'week', 'year', 'm', 'lfm', 'm2', 'm3', 'g', 'kg', 't', 'l', 'own'));
ALTER TABLE document_line ADD CONSTRAINT document_line_unit_name_check CHECK ((unit = 'own') = (unit_name IS NOT NULL) AND (unit_name IS NULL OR (length(unit_name) BETWEEN 1 AND 20 AND unit_name !~ '[\n\r]')));

-- The lines of a revision as JSON are compared with the lines of the document by the guards. A line without a unit of its own must look as it did before this
-- column existed (no key `unit_name`), or every revision issued earlier would differ from its document. The rest as in 0090.
CREATE OR REPLACE FUNCTION document_lines_json(p_organization uuid, p_document uuid) RETURNS jsonb
LANGUAGE sql STABLE AS
$$
  SELECT coalesce(jsonb_agg(to_jsonb(l) - 'id' - 'organization_id' - 'document_id' - (CASE WHEN l.item_id IS NULL THEN 'item_id' ELSE 'id' END)
                            - (CASE WHEN l.document_discount_net = 0 THEN 'document_discount_net' ELSE 'id' END)
                            - (CASE WHEN l.name IS NULL THEN 'name' ELSE 'id' END)
                            - (CASE WHEN l.description_rich IS NULL THEN 'description_rich' ELSE 'id' END)
                            - (CASE WHEN l.unit_name IS NULL THEN 'unit_name' ELSE 'id' END) ORDER BY l.position), '[]'::jsonb)
  FROM document_line l WHERE l.organization_id = p_organization AND l.document_id = p_document
$$;
