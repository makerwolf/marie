-- Deduction rows for advance/final invoices must distinguish tax codes (e.g. different 0 % exemptions/out-of-scope rules),
-- not just rate_bp (review section 6.3, block 3).

ALTER TABLE document_deduction ADD COLUMN tax_code text;

ALTER TABLE document_deduction NO FORCE ROW LEVEL SECURITY;
ALTER TABLE document_line NO FORCE ROW LEVEL SECURITY;
ALTER TABLE document_deduction DISABLE TRIGGER document_deduction_guard;

UPDATE document_deduction d
SET tax_code = coalesce(
  (SELECT l.tax_code FROM document_line l
   WHERE l.organization_id = d.organization_id AND l.document_id = d.final_document_id
     AND l.position = (d.allocation -> 0 ->> 'position')::integer LIMIT 1),
  (SELECT l.tax_code FROM document_line l
   WHERE l.organization_id = d.organization_id AND l.document_id = d.final_document_id
     AND l.tax_rate_bp = d.rate_bp ORDER BY l.position LIMIT 1),
  (SELECT l.tax_code FROM document_line l
   WHERE l.organization_id = d.organization_id AND l.document_id = d.advance_document_id
     AND l.tax_rate_bp = d.rate_bp ORDER BY l.position LIMIT 1)
)
WHERE d.tax_code IS NULL;

ALTER TABLE document_deduction ENABLE TRIGGER document_deduction_guard;
ALTER TABLE document_deduction FORCE ROW LEVEL SECURITY;
ALTER TABLE document_line FORCE ROW LEVEL SECURITY;

-- Valid pre-0045 deductions always match a document_line (whose tax_code is NOT NULL); if none of the three look-ups finds one, NULL stays and SET NOT NULL fails closed, rolling back the migration.
ALTER TABLE document_deduction ALTER COLUMN tax_code SET NOT NULL;

DO $$
DECLARE cname text;
BEGIN
  SELECT conname INTO cname FROM pg_constraint
  WHERE conrelid = 'document_deduction'::regclass AND contype = 'u';
  IF cname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE document_deduction DROP CONSTRAINT %I', cname);
  END IF;
END $$;

ALTER TABLE document_deduction
  ADD CONSTRAINT document_deduction_unique_tax_code
  UNIQUE (organization_id, final_document_id, advance_document_id, tax_code, rate_bp);

CREATE OR REPLACE FUNCTION document_final_consistent() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  linked uuid[];
  rate record;
  advance record;
BEGIN
  SELECT coalesce(array_agg(l.to_document_id ORDER BY l.to_document_id), '{}') INTO linked
    FROM document_link l WHERE l.organization_id = NEW.organization_id AND l.from_document_id = NEW.id AND l.relation = 'final_for';
  IF cardinality(linked) = 0 THEN
    RAISE EXCEPTION 'marie:final_needs_advance: a final invoice names at least one advance invoice' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF linked IS DISTINCT FROM (SELECT coalesce(array_agg(DISTINCT x ORDER BY x), '{}') FROM unnest(NEW.advance_invoice_ids) x) THEN
    RAISE EXCEPTION 'marie:advance_links: the advance invoices linked to the final invoice are not those of its list' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  FOR rate IN SELECT d.tax_code, d.rate_bp, sum(d.net) AS net, sum(d.tax) AS tax FROM document_deduction d
              WHERE d.organization_id = NEW.organization_id AND d.final_document_id = NEW.id GROUP BY d.tax_code, d.rate_bp LOOP
    IF NOT EXISTS (SELECT FROM document_line l WHERE l.organization_id = NEW.organization_id AND l.document_id = NEW.id AND l.tax_code = rate.tax_code AND l.tax_rate_bp = rate.rate_bp) THEN
      RAISE EXCEPTION 'marie:deduction_rate: an advance invoice was paid at % (% basis points), which no line of the final invoice has', rate.tax_code, rate.rate_bp USING ERRCODE = 'check_violation';
    END IF;
    IF rate.net > (SELECT sum(l.net) FROM document_line l WHERE l.organization_id = NEW.organization_id AND l.document_id = NEW.id AND l.tax_code = rate.tax_code AND l.tax_rate_bp = rate.rate_bp)
       OR rate.tax > (SELECT sum(l.tax) FROM document_line l WHERE l.organization_id = NEW.organization_id AND l.document_id = NEW.id AND l.tax_code = rate.tax_code AND l.tax_rate_bp = rate.rate_bp) THEN
      RAISE EXCEPTION 'marie:deduction_exceeds: what was received at % (% basis points) is more than the lines of the final invoice at that tax code and rate', rate.tax_code, rate.rate_bp USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  FOR advance IN SELECT l.to_document_id AS id,
                   document_deducted_from(NEW.organization_id, NEW.id, l.to_document_id) AS deducted,
                   (SELECT coalesce(sum(p.amount), 0) FROM document_payment p WHERE p.organization_id = l.organization_id AND p.document_id = l.to_document_id AND p.state = 'posted') AS received
                 FROM document_link l WHERE l.organization_id = NEW.organization_id AND l.from_document_id = NEW.id AND l.relation = 'final_for' LOOP
    IF advance.deducted <> advance.received THEN
      RAISE EXCEPTION 'marie:deduction_amount: the deduction of an advance invoice (%) is not what was received on it (%)', advance.deducted, advance.received USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  IF EXISTS (
       SELECT FROM document_deduction d
       WHERE d.organization_id = NEW.organization_id AND d.final_document_id = NEW.id
         AND ((SELECT coalesce(sum((a ->> 'net')::bigint), 0) FROM jsonb_array_elements(d.allocation) a) <> d.net
           OR (SELECT coalesce(sum((a ->> 'tax')::bigint), 0) FROM jsonb_array_elements(d.allocation) a) <> d.tax)) THEN
    RAISE EXCEPTION 'marie:deduction_amount: the spread of a deduction over the lines does not add up to the deduction' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (
       SELECT FROM (
         SELECT (a ->> 'position')::integer AS position, sum((a ->> 'net')::bigint) AS net, sum((a ->> 'tax')::bigint) AS tax
         FROM document_deduction d, jsonb_array_elements(d.allocation) a
         WHERE d.organization_id = NEW.organization_id AND d.final_document_id = NEW.id GROUP BY 1) s
       LEFT JOIN document_line l ON l.organization_id = NEW.organization_id AND l.document_id = NEW.id AND l.position = s.position
       WHERE l.id IS NULL OR s.net > l.net OR s.tax > l.tax) THEN
    RAISE EXCEPTION 'marie:deduction_exceeds: the spread of the deductions over the lines is more than a line holds' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (
       SELECT FROM document_deduction d
       CROSS JOIN jsonb_array_elements(d.allocation) a
       JOIN document_line l ON l.organization_id = d.organization_id AND l.document_id = d.final_document_id AND l.position = (a ->> 'position')::integer
       WHERE d.organization_id = NEW.organization_id AND d.final_document_id = NEW.id
         AND (l.tax_code <> d.tax_code OR l.tax_rate_bp <> d.rate_bp)) THEN
    RAISE EXCEPTION 'marie:deduction_rate: a deduction allocation points to a final invoice line of another tax code or rate' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
