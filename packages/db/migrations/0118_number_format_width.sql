-- 0118 a counter wider than {seq:N} stays whole.
--
-- lpad() cuts a text that is longer than the width: with {seq:4} the value 10000 was printed as 1000, with {seq:1} the value 10 as 1. The number
-- then existed already (issuing failed with number_conflict) or, in a series that started above it, was given out cut. Now it is printed the way
-- packages/invoicing/src/numbering.ts does. Documents issued before keep their number: document_guard compares it with this function only
-- when a draft is issued.
CREATE OR REPLACE FUNCTION number_format(p_pattern text, p_value bigint, p_year integer) RETURNS text
LANGUAGE plpgsql IMMUTABLE AS
$$
DECLARE
  result text := p_pattern;
  width integer;
BEGIN
  result := replace(result, '{YYYY}', lpad(p_year::text, 4, '0'));
  result := replace(result, '{YY}', lpad((p_year % 100)::text, 2, '0'));
  width := substring(result FROM '\{seq:([1-9])\}')::integer;
  RETURN replace(result, '{seq:' || width::text || '}', lpad(p_value::text, greatest(width, length(p_value::text)), '0'));
END
$$;
