-- 0090 A line has a name and a formatted description (ADR-0054, slice 1).
--
-- `document_line.description` (text, 1 to 2000) keeps the lines issued before: a LEGACY line has `description` set and no `name`. A line of the new model has
-- `name` (one line, 1 to 300 characters) and `description_rich` (MARIE's rich-text structure of @marie/richtext as jsonb, null: none), and no `description`.
-- The lines of draft documents are converted here (first line -> name, rest -> unformatted paragraphs); the lines of issued documents and of every stored revision
-- stay as they are, byte for byte. `item.description` becomes the structure too, and the item name may have 300 characters.

-- "a\nb" as paragraphs of the structure: one paragraph per line, white space at the start and the end cut, null for nothing (as richTextFromPlain).
CREATE FUNCTION marie_rich_from_plain(t text) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE AS
$$
DECLARE
  s text := btrim(regexp_replace(coalesce(t, ''), E'\r\n?', E'\n', 'g'), E' \t\n');
BEGIN
  IF s = '' THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('blocks', (
    SELECT jsonb_agg(
             CASE WHEN rtrim(x.line, E' \t') = '' THEN jsonb_build_object('type', 'paragraph', 'runs', '[]'::jsonb)
                  ELSE jsonb_build_object('type', 'paragraph', 'runs', jsonb_build_array(jsonb_build_object('text', rtrim(x.line, E' \t')))) END
             ORDER BY x.ord)
    FROM unnest(string_to_array(s, E'\n')) WITH ORDINALITY AS x(line, ord)));
END
$$;

-- The old one text as name and description: the first line is the name; one above 300 characters is cut at the last word end before the limit and the rest
-- goes to the start of the description (ADR-0054 section 8).
CREATE FUNCTION marie_split_legacy_line(t text, OUT line_name text, OUT line_description jsonb)
LANGUAGE plpgsql IMMUTABLE AS
$$
DECLARE
  s text := btrim(regexp_replace(t, E'\r\n?', E'\n', 'g'), E' \t\n');
  first text;
  rest text;
  cut integer;
  head text;
BEGIN
  IF s = '' THEN
    line_name := '-';
    line_description := NULL;
    RETURN;
  END IF;
  first := rtrim(split_part(s, E'\n', 1), E' \t');
  rest := CASE WHEN position(E'\n' in s) = 0 THEN '' ELSE substr(s, position(E'\n' in s) + 1) END;
  IF length(first) > 300 THEN
    IF substr(first, 301, 1) ~ '\s' THEN
      cut := 300;
    ELSE
      head := (regexp_match(left(first, 300), '^(.*\S)\s+\S*$'))[1];
      cut := CASE WHEN head IS NOT NULL AND length(head) > 0 THEN length(head) ELSE 300 END;
    END IF;
    rest := btrim(substr(first, cut + 1), E' \t') || CASE WHEN rest = '' THEN '' ELSE E'\n' || rest END;
    first := rtrim(left(first, cut), E' \t');
  END IF;
  line_name := first;
  line_description := marie_rich_from_plain(rest);
END
$$;

ALTER TABLE document_line ADD COLUMN name text
  CHECK (length(name) BETWEEN 1 AND 300 AND position(E'\n' in name) = 0 AND position(E'\r' in name) = 0);
ALTER TABLE document_line ADD COLUMN description_rich jsonb
  CHECK (jsonb_typeof(description_rich) = 'object' AND length(description_rich::text) <= 32768);
ALTER TABLE document_line ALTER COLUMN description DROP NOT NULL;

-- Draft documents only; a reopened document is an issued one and keeps its lines. The owner of the tables sees no row while row-level security is forced.
ALTER TABLE document_line NO FORCE ROW LEVEL SECURITY;
ALTER TABLE document NO FORCE ROW LEVEL SECURITY;
UPDATE document_line l SET name = s.line_name, description_rich = s.line_description, description = NULL
FROM (SELECT x.id, y.line_name, y.line_description
      FROM document_line x
      JOIN document d ON d.organization_id = x.organization_id AND d.id = x.document_id AND d.status = 'draft',
      LATERAL marie_split_legacy_line(x.description) y) s
WHERE l.id = s.id;
ALTER TABLE document_line FORCE ROW LEVEL SECURITY;
ALTER TABLE document FORCE ROW LEVEL SECURITY;

ALTER TABLE document_line ADD CONSTRAINT document_line_text_kind CHECK (
  (description IS NOT NULL AND name IS NULL AND description_rich IS NULL) OR (name IS NOT NULL AND description IS NULL));

-- The lines of a revision as JSON are compared with the lines of the document by the guards. A legacy line (no name, no structure) must look as it did before
-- these columns existed (no key `name`, no key `description_rich`), or every revision issued earlier would differ from its document; a line of the new model
-- carries them, so that restoring a revision (jsonb_populate_recordset) brings them back. `item_id` and the document discount as in 0055 and 0059.
CREATE OR REPLACE FUNCTION document_lines_json(p_organization uuid, p_document uuid) RETURNS jsonb
LANGUAGE sql STABLE AS
$$
  SELECT coalesce(jsonb_agg(to_jsonb(l) - 'id' - 'organization_id' - 'document_id' - (CASE WHEN l.item_id IS NULL THEN 'item_id' ELSE 'id' END)
                            - (CASE WHEN l.document_discount_net = 0 THEN 'document_discount_net' ELSE 'id' END)
                            - (CASE WHEN l.name IS NULL THEN 'name' ELSE 'id' END)
                            - (CASE WHEN l.description_rich IS NULL THEN 'description_rich' ELSE 'id' END) ORDER BY l.position), '[]'::jsonb)
  FROM document_line l WHERE l.organization_id = p_organization AND l.document_id = p_document
$$;

-- The text of a structure, all runs joined by a blank: what a search looks in.
CREATE FUNCTION rich_text_search_text(value jsonb) RETURNS text
LANGUAGE sql STABLE AS
$$
  SELECT coalesce(string_agg(t #>> '{}', ' '), '') FROM jsonb_path_query(value, 'strict $.**.text', '{}', true) AS t
$$;

-- Items: the description is the structure, the name may have 300 characters.
ALTER TABLE item DROP CONSTRAINT item_description_check;
ALTER TABLE item ALTER COLUMN description TYPE jsonb USING marie_rich_from_plain(description);
ALTER TABLE item ADD CONSTRAINT item_description_check CHECK (jsonb_typeof(description) = 'object' AND length(description::text) <= 32768);
ALTER TABLE item DROP CONSTRAINT item_name_check;
ALTER TABLE item ADD CONSTRAINT item_name_check CHECK (length(name) BETWEEN 1 AND 300 AND position(E'\n' in name) = 0 AND position(E'\r' in name) = 0);

DROP FUNCTION marie_split_legacy_line(text);
DROP FUNCTION marie_rich_from_plain(text);
