-- 0087 advance-invoice deduction checks hold the advance invoices they judge (review finding C-6, M-5 item 6).
--
-- C-6: cancelling a reopen sets a regular or final invoice back to `issued`; the deferred consistency check then judged `document_advance_credit_short`
-- without a lock on the advance invoices, so a second invoice issued at the same time (which locks the advance invoice when its link is inserted) or a refund
-- passed the same check on its own snapshot and the advance invoice was over-deducted (write skew under READ COMMITTED). Both checks now lock every linked
-- advance invoice in id order before they evaluate anything.
--
-- M-5 item 6: `document_deduction_guard` admits an INSERT into `document_deduction` for any invoice that is `issued`, at any later time, and the check ran
-- only on the status change. The checks are now functions of a document row (`document_final_check`, `document_deducting_check`), run by the status triggers
-- as before and by a deferred trigger on every inserted deduction row.

CREATE FUNCTION document_final_check(doc document) RETURNS void
LANGUAGE plpgsql AS
$$
DECLARE
  linked uuid[];
  rate record;
  advance record;
BEGIN
  SELECT coalesce(array_agg(l.to_document_id ORDER BY l.to_document_id), '{}') INTO linked
    FROM document_link l WHERE l.organization_id = doc.organization_id AND l.from_document_id = doc.id AND l.relation = 'final_for';
  -- Hold the advance invoices in id order (the link insert of another issue does the same), so that the checks below see what a concurrent issue, refund or
  -- reversal has committed and a concurrent one waits for this transaction.
  PERFORM 1 FROM document WHERE organization_id = doc.organization_id AND id = ANY (linked) ORDER BY id FOR UPDATE;
  IF cardinality(linked) = 0 THEN
    RAISE EXCEPTION 'marie:final_needs_advance: a final invoice names at least one advance invoice' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF linked IS DISTINCT FROM (SELECT coalesce(array_agg(DISTINCT x ORDER BY x), '{}') FROM unnest(doc.advance_invoice_ids) x) THEN
    RAISE EXCEPTION 'marie:advance_links: the advance invoices linked to the final invoice are not those of its list' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  FOR rate IN SELECT d.tax_code, d.rate_bp, sum(d.net) AS net, sum(d.tax) AS tax FROM document_deduction d
              WHERE d.organization_id = doc.organization_id AND d.final_document_id = doc.id GROUP BY d.tax_code, d.rate_bp LOOP
    IF NOT EXISTS (SELECT FROM document_line l WHERE l.organization_id = doc.organization_id AND l.document_id = doc.id AND l.tax_code = rate.tax_code AND l.tax_rate_bp = rate.rate_bp) THEN
      RAISE EXCEPTION 'marie:deduction_rate: an advance invoice was paid at % (% basis points), which no line of the final invoice has', rate.tax_code, rate.rate_bp USING ERRCODE = 'check_violation';
    END IF;
    IF rate.net > (SELECT sum(l.net) FROM document_line l WHERE l.organization_id = doc.organization_id AND l.document_id = doc.id AND l.tax_code = rate.tax_code AND l.tax_rate_bp = rate.rate_bp)
       OR rate.tax > (SELECT sum(l.tax) FROM document_line l WHERE l.organization_id = doc.organization_id AND l.document_id = doc.id AND l.tax_code = rate.tax_code AND l.tax_rate_bp = rate.rate_bp) THEN
      RAISE EXCEPTION 'marie:deduction_exceeds: what was received at % (% basis points) is more than the lines of the final invoice at that tax code and rate', rate.tax_code, rate.rate_bp USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  FOR advance IN SELECT l.to_document_id AS id,
                   document_deducted_from(doc.organization_id, doc.id, l.to_document_id) AS deducted,
                   (SELECT coalesce(sum(p.amount), 0) FROM document_payment p WHERE p.organization_id = l.organization_id AND p.document_id = l.to_document_id AND p.state = 'posted')
                     - document_deducted_live(l.organization_id, l.to_document_id, doc.id) AS received
                 FROM document_link l WHERE l.organization_id = doc.organization_id AND l.from_document_id = doc.id AND l.relation = 'final_for' LOOP
    IF advance.deducted <> advance.received THEN
      RAISE EXCEPTION 'marie:deduction_amount: the deduction of an advance invoice (%) is not what was received on it, less what other invoices deducted (%)', advance.deducted, advance.received USING ERRCODE = 'check_violation';
    END IF;
    IF document_advance_credit_short(doc.organization_id, advance.id) THEN
      RAISE EXCEPTION 'marie:advance_credit_held: the invoices that deduct from an advance invoice have deducted more than was received on it' USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  IF EXISTS (
       SELECT FROM document_deduction d
       WHERE d.organization_id = doc.organization_id AND d.final_document_id = doc.id
         AND ((SELECT coalesce(sum((a ->> 'net')::bigint), 0) FROM jsonb_array_elements(d.allocation) a) <> d.net
           OR (SELECT coalesce(sum((a ->> 'tax')::bigint), 0) FROM jsonb_array_elements(d.allocation) a) <> d.tax)) THEN
    RAISE EXCEPTION 'marie:deduction_amount: the spread of a deduction over the lines does not add up to the deduction' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (
       SELECT FROM (
         SELECT (a ->> 'position')::integer AS position, sum((a ->> 'net')::bigint) AS net, sum((a ->> 'tax')::bigint) AS tax
         FROM document_deduction d, jsonb_array_elements(d.allocation) a
         WHERE d.organization_id = doc.organization_id AND d.final_document_id = doc.id GROUP BY 1) s
       LEFT JOIN document_line l ON l.organization_id = doc.organization_id AND l.document_id = doc.id AND l.position = s.position
       WHERE l.id IS NULL OR s.net > l.net OR s.tax > l.tax) THEN
    RAISE EXCEPTION 'marie:deduction_exceeds: the spread of the deductions over the lines is more than a line holds' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (
       SELECT FROM document_deduction d
       CROSS JOIN jsonb_array_elements(d.allocation) a
       JOIN document_line l ON l.organization_id = d.organization_id AND l.document_id = d.final_document_id AND l.position = (a ->> 'position')::integer
       WHERE d.organization_id = doc.organization_id AND d.final_document_id = doc.id
         AND (l.tax_code <> d.tax_code OR l.tax_rate_bp <> d.rate_bp)) THEN
    RAISE EXCEPTION 'marie:deduction_rate: a deduction allocation points to a final invoice line of another tax code or rate' USING ERRCODE = 'check_violation';
  END IF;
  RETURN;
END
$$;

CREATE OR REPLACE FUNCTION document_final_consistent() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  PERFORM document_final_check(NEW);
  RETURN NULL;
END
$$;

CREATE FUNCTION document_deducting_check(doc document) RETURNS void
LANGUAGE plpgsql AS
$$
DECLARE
  linked uuid[];
  rate record;
  advance record;
BEGIN
  SELECT coalesce(array_agg(l.to_document_id ORDER BY l.to_document_id), '{}') INTO linked
    FROM document_link l WHERE l.organization_id = doc.organization_id AND l.from_document_id = doc.id AND l.relation = 'deducts_from';
  -- Hold the advance invoices in id order (the link insert of another issue does the same), so that the checks below see what a concurrent issue, refund or
  -- reversal has committed and a concurrent one waits for this transaction.
  PERFORM 1 FROM document WHERE organization_id = doc.organization_id AND id = ANY (linked) ORDER BY id FOR UPDATE;
  IF cardinality(linked) = 0 AND jsonb_array_length(doc.advance_deductions) = 0 AND NOT EXISTS (
       SELECT FROM document_deduction d WHERE d.organization_id = doc.organization_id AND d.final_document_id = doc.id) THEN
    RETURN; -- an invoice that deducts nothing
  END IF;
  IF linked IS DISTINCT FROM (SELECT coalesce(array_agg(DISTINCT (e ->> 'advanceInvoiceId')::uuid ORDER BY (e ->> 'advanceInvoiceId')::uuid), '{}') FROM jsonb_array_elements(doc.advance_deductions) e) THEN
    RAISE EXCEPTION 'marie:advance_links: the advance invoices linked to the invoice are not those of its list of deductions' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF EXISTS (SELECT FROM unnest(linked) a WHERE NOT EXISTS (
       SELECT FROM document_deduction d WHERE d.organization_id = doc.organization_id AND d.final_document_id = doc.id AND d.advance_document_id = a)) THEN
    RAISE EXCEPTION 'marie:final_needs_advance: every advance invoice an invoice names has a deduction' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  FOR rate IN SELECT d.tax_code, d.rate_bp, sum(d.net) AS net, sum(d.tax) AS tax FROM document_deduction d
              WHERE d.organization_id = doc.organization_id AND d.final_document_id = doc.id GROUP BY d.tax_code, d.rate_bp LOOP
    IF NOT EXISTS (SELECT FROM document_line l WHERE l.organization_id = doc.organization_id AND l.document_id = doc.id AND l.tax_code = rate.tax_code AND l.tax_rate_bp = rate.rate_bp) THEN
      RAISE EXCEPTION 'marie:deduction_rate: an advance invoice was paid at % (% basis points), which no line of the invoice has', rate.tax_code, rate.rate_bp USING ERRCODE = 'check_violation';
    END IF;
    IF rate.net > (SELECT sum(l.net) FROM document_line l WHERE l.organization_id = doc.organization_id AND l.document_id = doc.id AND l.tax_code = rate.tax_code AND l.tax_rate_bp = rate.rate_bp)
       OR rate.tax > (SELECT sum(l.tax) FROM document_line l WHERE l.organization_id = doc.organization_id AND l.document_id = doc.id AND l.tax_code = rate.tax_code AND l.tax_rate_bp = rate.rate_bp) THEN
      RAISE EXCEPTION 'marie:deduction_exceeds: what was received at % (% basis points) is more than the lines of the invoice at that tax code and rate', rate.tax_code, rate.rate_bp USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  FOR advance IN SELECT l.to_document_id AS id,
                   document_deducted_from(doc.organization_id, doc.id, l.to_document_id) AS deducted,
                   (SELECT coalesce(sum(p.amount), 0) FROM document_payment p WHERE p.organization_id = l.organization_id AND p.document_id = l.to_document_id AND p.state = 'posted')
                     - document_deducted_live(l.organization_id, l.to_document_id, doc.id) AS received
                 FROM document_link l WHERE l.organization_id = doc.organization_id AND l.from_document_id = doc.id AND l.relation = 'deducts_from' LOOP
    IF advance.deducted > advance.received THEN
      RAISE EXCEPTION 'marie:deduction_amount: the deduction of an advance invoice (%) is more than what is left of what was received on it (%)', advance.deducted, advance.received USING ERRCODE = 'check_violation';
    END IF;
    IF document_advance_credit_short(doc.organization_id, advance.id) THEN
      RAISE EXCEPTION 'marie:advance_credit_held: the invoices that deduct from an advance invoice have deducted more than was received on it' USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  IF EXISTS (
       SELECT FROM document_deduction d
       WHERE d.organization_id = doc.organization_id AND d.final_document_id = doc.id
         AND ((SELECT coalesce(sum((a ->> 'net')::bigint), 0) FROM jsonb_array_elements(d.allocation) a) <> d.net
           OR (SELECT coalesce(sum((a ->> 'tax')::bigint), 0) FROM jsonb_array_elements(d.allocation) a) <> d.tax)) THEN
    RAISE EXCEPTION 'marie:deduction_amount: the spread of a deduction over the lines does not add up to the deduction' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (
       SELECT FROM (
         SELECT (a ->> 'position')::integer AS position, sum((a ->> 'net')::bigint) AS net, sum((a ->> 'tax')::bigint) AS tax
         FROM document_deduction d, jsonb_array_elements(d.allocation) a
         WHERE d.organization_id = doc.organization_id AND d.final_document_id = doc.id GROUP BY 1) s
       LEFT JOIN document_line l ON l.organization_id = doc.organization_id AND l.document_id = doc.id AND l.position = s.position
       WHERE l.id IS NULL OR s.net > l.net OR s.tax > l.tax) THEN
    RAISE EXCEPTION 'marie:deduction_exceeds: the spread of the deductions over the lines is more than a line holds' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (
       SELECT FROM document_deduction d
       CROSS JOIN jsonb_array_elements(d.allocation) a
       JOIN document_line l ON l.organization_id = d.organization_id AND l.document_id = d.final_document_id AND l.position = (a ->> 'position')::integer
       WHERE d.organization_id = doc.organization_id AND d.final_document_id = doc.id
         AND (l.tax_code <> d.tax_code OR l.tax_rate_bp <> d.rate_bp)) THEN
    RAISE EXCEPTION 'marie:deduction_rate: a deduction allocation points to an invoice line of another tax code or rate' USING ERRCODE = 'check_violation';
  END IF;
  RETURN;
END
$$;

CREATE OR REPLACE FUNCTION document_deducting_consistent() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  PERFORM document_deducting_check(NEW);
  RETURN NULL;
END
$$;


-- Every deduction row is checked again at the commit of its transaction, whatever the invoice's status trigger saw.
CREATE FUNCTION document_deduction_row_consistent() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  doc document%ROWTYPE;
BEGIN
  SELECT * INTO doc FROM document WHERE organization_id = NEW.organization_id AND id = NEW.final_document_id;
  IF NOT FOUND OR doc.type <> 'invoice' OR doc.status NOT IN ('issued', 'partly_paid', 'paid') THEN
    RETURN NULL; -- reopened or cancelled by the end of the transaction: nothing stands on the rows
  END IF;
  IF doc.kind = 'final' THEN
    PERFORM document_final_check(doc);
  ELSIF doc.kind = 'regular' THEN
    PERFORM document_deducting_check(doc);
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER document_deduction_row_consistent AFTER INSERT ON document_deduction DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION document_deduction_row_consistent();
