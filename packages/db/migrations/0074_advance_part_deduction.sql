-- 0074 a regular invoice deducts advance invoices in parts (ADR-0047, section 6; slice 2a).
--
-- Any invoice may name advance invoices and take a part of what was received on them. A final invoice stays what ADR-0023 says (it settles the advance
-- invoices it names), but it deducts what is LEFT of each, no longer all that was received. Rules enforced here, not only in application code:
--
--   * `document.advance_deductions` (jsonb array of {advanceInvoiceId, amount?}, sorted by advance invoice id; no amount: all that is left) is the draft's list; it
--     exists on regular invoices only, not together with a discount on the whole document. Issuing writes it again with the amounts that were taken.
--   * The link `deducts_from` (new relation) joins an issued regular invoice to each advance invoice it deducts; the advance invoice keeps its status
--     and can be deducted again, and paid. Same contact and currency, no draft payment on it, the advance invoice is issued, partly paid or paid.
--   * The rows of `document_deduction` may belong to a regular invoice as well (insert while it is issued and linked, delete only while it is reopened,
--     never update). `document_deducted` and `document_expected_status` read them for every invoice, so a regular invoice that its deductions cover is
--     `paid` with no payment row, and can be cancelled and reopened like a final invoice.
--   * What is left of an advance invoice at a tax code and rate is what was received (posted payments by their allocation) less what the deductions of
--     issued (issued, partly paid, paid), not cancelled invoices hold: `document_credit_left_by_rate`. A cancelled or reopened invoice holds nothing.
--   * At the commit of an issue (or of the restoring of a reopened invoice) the deductions are checked: each row's tax code and rate is in the lines and within them,
--     the spread over the lines adds up, and no advance invoice has more deducted than was received at any tax code and rate. A final invoice deducts exactly
--     what is left.
--   * Holding fast: while the deductions of live invoices exist, the advance invoice is neither cancelled nor reopened, a refund on it must leave at least what
--     was deducted (per tax code and rate), and so must the reversal of a posted payment of it.

-- ---------------------------------------------------------------------------------------------------------------
-- columns, relation
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE document ADD COLUMN advance_deductions jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(advance_deductions) = 'array');
ALTER TABLE document ADD CONSTRAINT document_advance_deductions_regular CHECK (
  jsonb_array_length(advance_deductions) = 0 OR (type = 'invoice' AND kind = 'regular' AND discount_bp IS NULL AND discount_amount IS NULL AND discount_net = 0));

DO $$
DECLARE cname text;
BEGIN
  SELECT conname INTO cname FROM pg_constraint
  WHERE conrelid = 'document_link'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%final_for%';
  IF cname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE document_link DROP CONSTRAINT %I', cname);
  END IF;
END $$;
ALTER TABLE document_link ADD CONSTRAINT document_link_relation_check
  CHECK (relation IN ('converted_to', 'corrects', 'cancels', 'deposit_for', 'final_for', 'deducts_from'));

-- ---------------------------------------------------------------------------------------------------------------
-- what was received, what was deducted, what is left
-- ---------------------------------------------------------------------------------------------------------------

-- What was received on an invoice per tax code and rate of its lines: the allocation of the posted payments (refunds are negative), plus `p_extra` (a payment
-- that is about to be stored), less the payment `p_exclude`; with `p_reserve_refunds` the draft refunds count as paid back already.
CREATE FUNCTION document_received_by_rate(p_organization uuid, p_document uuid, p_extra jsonb DEFAULT '[]'::jsonb, p_exclude uuid DEFAULT NULL, p_reserve_refunds boolean DEFAULT false)
RETURNS TABLE (tax_code text, rate_bp integer, net bigint, tax bigint)
LANGUAGE sql STABLE AS
$$
  SELECT l.tax_code, l.tax_rate_bp, sum(a.net)::bigint, sum(a.tax)::bigint
  FROM (
    SELECT (e ->> 'position')::integer AS position, (e ->> 'net')::bigint AS net, (e ->> 'tax')::bigint AS tax
    FROM document_payment p CROSS JOIN LATERAL jsonb_array_elements(p.allocation) e
    WHERE p.organization_id = p_organization AND p.document_id = p_document AND p.id IS DISTINCT FROM p_exclude
      AND (p.state = 'posted' OR (p_reserve_refunds AND p.state = 'draft' AND p.amount < 0))
    UNION ALL
    SELECT (e ->> 'position')::integer, (e ->> 'net')::bigint, (e ->> 'tax')::bigint FROM jsonb_array_elements(p_extra) e
  ) a
  JOIN document_line l ON l.organization_id = p_organization AND l.document_id = p_document AND l.position = a.position
  GROUP BY l.tax_code, l.tax_rate_bp
$$;

-- What the deductions of live invoices (issued, partly paid, paid; not cancelled, not reopened, not a draft) hold of an advance invoice per tax code and rate,
-- without the invoice `p_except`.
CREATE FUNCTION document_deducted_live_by_rate(p_organization uuid, p_advance uuid, p_except uuid DEFAULT NULL)
RETURNS TABLE (tax_code text, rate_bp integer, net bigint, tax bigint)
LANGUAGE sql STABLE AS
$$
  SELECT d.tax_code, d.rate_bp, sum(d.net)::bigint, sum(d.tax)::bigint
  FROM document_deduction d JOIN document f ON f.organization_id = d.organization_id AND f.id = d.final_document_id
  WHERE d.organization_id = p_organization AND d.advance_document_id = p_advance AND f.status IN ('issued', 'partly_paid', 'paid')
    AND d.final_document_id IS DISTINCT FROM p_except
  GROUP BY d.tax_code, d.rate_bp
$$;

-- The gross of the same.
CREATE FUNCTION document_deducted_live(p_organization uuid, p_advance uuid, p_except uuid DEFAULT NULL) RETURNS bigint
LANGUAGE sql STABLE AS
$$
  SELECT coalesce(sum(net + tax), 0)::bigint FROM document_deducted_live_by_rate(p_organization, p_advance, p_except)
$$;

-- What is left of an advance invoice to deduct, per tax code and rate: received less deducted by live invoices other than `p_except` (rows with nothing left are omitted).
CREATE FUNCTION document_credit_left_by_rate(p_organization uuid, p_advance uuid, p_except uuid DEFAULT NULL)
RETURNS TABLE (tax_code text, rate_bp integer, net bigint, tax bigint)
LANGUAGE sql STABLE AS
$$
  SELECT r.tax_code, r.rate_bp, greatest(r.net - coalesce(d.net, 0), 0)::bigint, greatest(r.tax - coalesce(d.tax, 0), 0)::bigint
  FROM document_received_by_rate(p_organization, p_advance) r
  LEFT JOIN document_deducted_live_by_rate(p_organization, p_advance, p_except) d ON d.tax_code = r.tax_code AND d.rate_bp = r.rate_bp
  WHERE r.net - coalesce(d.net, 0) > 0 OR r.tax - coalesce(d.tax, 0) > 0
$$;

-- Is less received (with the changes given: see document_received_by_rate) than the live invoices deducted, at some tax code and rate, net or tax?
CREATE FUNCTION document_advance_credit_short(p_organization uuid, p_advance uuid, p_extra jsonb DEFAULT '[]'::jsonb, p_exclude uuid DEFAULT NULL, p_reserve_refunds boolean DEFAULT false) RETURNS boolean
LANGUAGE sql STABLE AS
$$
  SELECT EXISTS (
    SELECT FROM document_deducted_live_by_rate(p_organization, p_advance) d
    LEFT JOIN document_received_by_rate(p_organization, p_advance, p_extra, p_exclude, p_reserve_refunds) r ON r.tax_code = d.tax_code AND r.rate_bp = d.rate_bp
    WHERE coalesce(r.net, 0) < d.net OR coalesce(r.tax, 0) < d.tax)
$$;

-- Do live invoices deduct from this advance invoice?
CREATE FUNCTION document_advance_deducted(p_organization uuid, p_advance uuid) RETURNS boolean
LANGUAGE sql STABLE AS
$$
  SELECT EXISTS (
    SELECT FROM document_deduction d JOIN document f ON f.organization_id = d.organization_id AND f.id = d.final_document_id
    WHERE d.organization_id = p_organization AND d.advance_document_id = p_advance AND f.status IN ('issued', 'partly_paid', 'paid'))
$$;

-- An invoice that is `paid` and may still be cancelled or reopened because its deductions pay it, not a payment: a final invoice, or an invoice with deductions.
CREATE FUNCTION document_paid_by_own_deductions(p_organization uuid, p_document uuid) RETURNS boolean
LANGUAGE sql STABLE AS
$$
  SELECT EXISTS (SELECT FROM document d WHERE d.organization_id = p_organization AND d.id = p_document AND (d.kind = 'final' OR document_deducted(d.organization_id, d.id) > 0))
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- the deduction rows of a regular invoice
-- ---------------------------------------------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION document_deduction_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  final_doc document%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'marie:document_frozen: a deduction cannot be changed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    SELECT * INTO final_doc FROM document WHERE organization_id = OLD.organization_id AND id = OLD.final_document_id;
    IF NOT FOUND OR final_doc.status <> 'reopened' THEN
      RAISE EXCEPTION 'marie:document_kept: the deductions of an issued invoice are never removed; they are taken anew when a reopened invoice is issued again' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;
  SELECT * INTO final_doc FROM document WHERE organization_id = NEW.organization_id AND id = NEW.final_document_id FOR UPDATE;
  IF NOT FOUND OR final_doc.type <> 'invoice' OR final_doc.kind NOT IN ('final', 'regular') OR final_doc.status <> 'issued' THEN
    RAISE EXCEPTION 'marie:document_transition: deductions are written when a final invoice or a regular invoice is issued' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NOT EXISTS (SELECT FROM document_link l WHERE l.organization_id = NEW.organization_id AND l.from_document_id = NEW.final_document_id
                   AND l.to_document_id = NEW.advance_document_id AND l.relation = CASE WHEN final_doc.kind = 'final' THEN 'final_for' ELSE 'deducts_from' END) THEN
    RAISE EXCEPTION 'marie:document_transition: a deduction belongs to an advance invoice that the invoice is linked to' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- the checks at the commit of an issue
-- ---------------------------------------------------------------------------------------------------------------

-- 0045 with: a final invoice deducts what is LEFT of each advance invoice (received less what other live invoices deducted), and no advance invoice has
-- more deducted than was received at a tax code and rate.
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
                   (SELECT coalesce(sum(p.amount), 0) FROM document_payment p WHERE p.organization_id = l.organization_id AND p.document_id = l.to_document_id AND p.state = 'posted')
                     - document_deducted_live(l.organization_id, l.to_document_id, NEW.id) AS received
                 FROM document_link l WHERE l.organization_id = NEW.organization_id AND l.from_document_id = NEW.id AND l.relation = 'final_for' LOOP
    IF advance.deducted <> advance.received THEN
      RAISE EXCEPTION 'marie:deduction_amount: the deduction of an advance invoice (%) is not what was received on it, less what other invoices deducted (%)', advance.deducted, advance.received USING ERRCODE = 'check_violation';
    END IF;
    IF document_advance_credit_short(NEW.organization_id, advance.id) THEN
      RAISE EXCEPTION 'marie:advance_credit_held: the invoices that deduct from an advance invoice have deducted more than was received on it' USING ERRCODE = 'check_violation';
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

-- The same for a regular invoice that deducts (it need not take all that is left, so only the upper bound counts).
CREATE OR REPLACE FUNCTION document_deducting_consistent() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  linked uuid[];
  rate record;
  advance record;
BEGIN
  SELECT coalesce(array_agg(l.to_document_id ORDER BY l.to_document_id), '{}') INTO linked
    FROM document_link l WHERE l.organization_id = NEW.organization_id AND l.from_document_id = NEW.id AND l.relation = 'deducts_from';
  IF cardinality(linked) = 0 AND jsonb_array_length(NEW.advance_deductions) = 0 AND NOT EXISTS (
       SELECT FROM document_deduction d WHERE d.organization_id = NEW.organization_id AND d.final_document_id = NEW.id) THEN
    RETURN NULL; -- an invoice that deducts nothing
  END IF;
  IF linked IS DISTINCT FROM (SELECT coalesce(array_agg(DISTINCT (e ->> 'advanceInvoiceId')::uuid ORDER BY (e ->> 'advanceInvoiceId')::uuid), '{}') FROM jsonb_array_elements(NEW.advance_deductions) e) THEN
    RAISE EXCEPTION 'marie:advance_links: the advance invoices linked to the invoice are not those of its list of deductions' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF EXISTS (SELECT FROM unnest(linked) a WHERE NOT EXISTS (
       SELECT FROM document_deduction d WHERE d.organization_id = NEW.organization_id AND d.final_document_id = NEW.id AND d.advance_document_id = a)) THEN
    RAISE EXCEPTION 'marie:final_needs_advance: every advance invoice an invoice names has a deduction' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  FOR rate IN SELECT d.tax_code, d.rate_bp, sum(d.net) AS net, sum(d.tax) AS tax FROM document_deduction d
              WHERE d.organization_id = NEW.organization_id AND d.final_document_id = NEW.id GROUP BY d.tax_code, d.rate_bp LOOP
    IF NOT EXISTS (SELECT FROM document_line l WHERE l.organization_id = NEW.organization_id AND l.document_id = NEW.id AND l.tax_code = rate.tax_code AND l.tax_rate_bp = rate.rate_bp) THEN
      RAISE EXCEPTION 'marie:deduction_rate: an advance invoice was paid at % (% basis points), which no line of the invoice has', rate.tax_code, rate.rate_bp USING ERRCODE = 'check_violation';
    END IF;
    IF rate.net > (SELECT sum(l.net) FROM document_line l WHERE l.organization_id = NEW.organization_id AND l.document_id = NEW.id AND l.tax_code = rate.tax_code AND l.tax_rate_bp = rate.rate_bp)
       OR rate.tax > (SELECT sum(l.tax) FROM document_line l WHERE l.organization_id = NEW.organization_id AND l.document_id = NEW.id AND l.tax_code = rate.tax_code AND l.tax_rate_bp = rate.rate_bp) THEN
      RAISE EXCEPTION 'marie:deduction_exceeds: what was received at % (% basis points) is more than the lines of the invoice at that tax code and rate', rate.tax_code, rate.rate_bp USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  FOR advance IN SELECT l.to_document_id AS id,
                   document_deducted_from(NEW.organization_id, NEW.id, l.to_document_id) AS deducted,
                   (SELECT coalesce(sum(p.amount), 0) FROM document_payment p WHERE p.organization_id = l.organization_id AND p.document_id = l.to_document_id AND p.state = 'posted')
                     - document_deducted_live(l.organization_id, l.to_document_id, NEW.id) AS received
                 FROM document_link l WHERE l.organization_id = NEW.organization_id AND l.from_document_id = NEW.id AND l.relation = 'deducts_from' LOOP
    IF advance.deducted > advance.received THEN
      RAISE EXCEPTION 'marie:deduction_amount: the deduction of an advance invoice (%) is more than what is left of what was received on it (%)', advance.deducted, advance.received USING ERRCODE = 'check_violation';
    END IF;
    IF document_advance_credit_short(NEW.organization_id, advance.id) THEN
      RAISE EXCEPTION 'marie:advance_credit_held: the invoices that deduct from an advance invoice have deducted more than was received on it' USING ERRCODE = 'check_violation';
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
    RAISE EXCEPTION 'marie:deduction_rate: a deduction allocation points to an invoice line of another tax code or rate' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER document_deducting_consistent AFTER UPDATE ON document DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.kind = 'regular' AND NEW.type = 'invoice' AND NEW.status IN ('issued', 'partly_paid', 'paid') AND OLD.status IN ('draft', 'reopened'))
  EXECUTE FUNCTION document_deducting_consistent();

-- ---------------------------------------------------------------------------------------------------------------
-- guards replaced: the document, its links, its payments, its reopening
-- ---------------------------------------------------------------------------------------------------------------

-- The document guard of 0059: an invoice that its deductions pay in full (also a regular one) can be cancelled and reopened; an advance invoice that live
-- invoices deduct from can be neither.
CREATE OR REPLACE FUNCTION document_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  seq number_sequence%ROWTYPE;
  episode document_reopen%ROWTYPE;
  rev document_revision%ROWTYPE;
  sum_net bigint;
  sum_tax bigint;
  sum_discount bigint;
  line_count integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'marie:document_kept: an issued document is never deleted' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'marie:document_transition: a document starts as a draft' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE
  IF (NEW.id, NEW.organization_id, NEW.type, NEW.origin, NEW.created_at, NEW.created_by_actor_type, NEW.created_by_actor_id)
     IS DISTINCT FROM (OLD.id, OLD.organization_id, OLD.type, OLD.origin, OLD.created_at, OLD.created_by_actor_type, OLD.created_by_actor_id) THEN
    RAISE EXCEPTION 'marie:document_frozen: id, organization, type, origin and creator of a document cannot change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF OLD.status = 'draft' THEN
    IF NEW.status = 'draft' THEN
      RETURN NEW;
    END IF;
    IF NEW.status <> 'issued' THEN
      RAISE EXCEPTION 'marie:document_transition: a draft can only be issued' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.type NOT IN ('invoice', 'cancellation', 'estimate') THEN
      RAISE EXCEPTION 'marie:document_transition: this document type cannot be issued yet' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.origin = 'marie' THEN
      -- the number must be the one allocated in this transaction: the sequence row is locked by document_allocate_number
      SELECT * INTO seq FROM number_sequence WHERE organization_id = NEW.organization_id AND id = NEW.number_sequence_id;
      IF NOT FOUND OR seq.scope <> NEW.type OR seq.last_year IS DISTINCT FROM NEW.sequence_year
         OR NEW.sequence_value <> seq.next_value - 1
         OR NEW.number IS DISTINCT FROM number_format(seq.pattern, NEW.sequence_value, NEW.sequence_year)
         OR NEW.sequence_year <> extract(year FROM NEW.issue_date)::integer THEN
        RAISE EXCEPTION 'marie:number_conflict: the number of an issued document must be the one just taken from its sequence'
          USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    ELSE
      -- A document issued in another system keeps the number it was given there; it takes nothing from a sequence of MARIE
      -- (the check constraint document_issue_fields says so). The number is unique among the invoices (index document_invoice_number_unique)
      -- and among the cancellation documents (index document_cancellation_number_unique).
      IF NEW.type NOT IN ('invoice', 'cancellation', 'estimate') OR NEW.number IS NULL THEN
        RAISE EXCEPTION 'marie:document_transition: only an invoice, a cancellation document or an estimate with its number can be imported as issued' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    END IF;
    SELECT count(*), coalesce(sum(net), 0), coalesce(sum(tax), 0), coalesce(sum(document_discount_net), 0) INTO line_count, sum_net, sum_tax, sum_discount
      FROM document_line WHERE organization_id = NEW.organization_id AND document_id = NEW.id;
    IF line_count = 0 OR sum_net <> NEW.net_total OR sum_tax <> NEW.tax_total OR sum_discount <> NEW.discount_net THEN
      RAISE EXCEPTION 'marie:document_totals: the lines of a document must add up to its totals' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    NEW.issued_at := now();
    NEW.issued_by_actor_type := app_actor_type();
    NEW.issued_by_actor_id := app_actor_id();
    IF NEW.issued_by_actor_type IS NULL OR NEW.issued_by_actor_id IS NULL THEN
      RAISE EXCEPTION 'marie:actor_missing: issuing needs app.actor_type and app.actor_id' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;

  -- An estimate: nothing but the status changes, and the three issued states are switched among freely.
  IF OLD.type = 'estimate' THEN
    IF (to_jsonb(NEW) - 'status') IS DISTINCT FROM (to_jsonb(OLD) - 'status') THEN
      RAISE EXCEPTION 'marie:document_frozen: an issued estimate cannot be changed' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.status NOT IN ('issued', 'accepted', 'declined') THEN
      RAISE EXCEPTION 'marie:document_transition: an issued estimate is issued, accepted or declined (it cannot become %)', NEW.status
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.status = 'reopened' THEN
    -- the number never changes across revisions
    IF (NEW.number, NEW.number_sequence_id, NEW.sequence_value, NEW.sequence_year) IS DISTINCT FROM (OLD.number, OLD.number_sequence_id, OLD.sequence_value, OLD.sequence_year) THEN
      RAISE EXCEPTION 'marie:document_frozen: the number of an invoice never changes' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.status = 'reopened' THEN
      -- header and lines are editable; what was frozen at the last issue stays until the next one
      IF (NEW.organization_snapshot, NEW.contact_snapshot, NEW.tax_profile_snapshot, NEW.legal_notes, NEW.rendering, NEW.acknowledged_warnings,
          NEW.rendered_pdf_file_id, NEW.content_hash, NEW.issued_at, NEW.issued_by_actor_type, NEW.issued_by_actor_id)
         IS DISTINCT FROM
         (OLD.organization_snapshot, OLD.contact_snapshot, OLD.tax_profile_snapshot, OLD.legal_notes, OLD.rendering, OLD.acknowledged_warnings,
          OLD.rendered_pdf_file_id, OLD.content_hash, OLD.issued_at, OLD.issued_by_actor_type, OLD.issued_by_actor_id) THEN
        RAISE EXCEPTION 'marie:document_frozen: the snapshots of a reopened invoice stay as issued until it is issued again' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      RETURN NEW;
    END IF;
    IF NEW.status <> 'issued' THEN
      RAISE EXCEPTION 'marie:document_transition: a reopened invoice is issued again or restored, nothing else' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    SELECT * INTO episode FROM document_reopen WHERE organization_id = NEW.organization_id AND document_id = NEW.id AND state = 'open';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'marie:document_transition: no open reopen episode for this invoice' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    SELECT * INTO rev FROM document_revision WHERE organization_id = NEW.organization_id AND document_id = NEW.id AND revision = episode.revision;
    IF NEW.rendered_pdf_file_id IS NOT DISTINCT FROM OLD.rendered_pdf_file_id THEN
      -- restoring: the content must be the revision's, exactly
      IF (NEW.contact_id, NEW.issue_date, NEW.service_date_from, NEW.service_date_to, NEW.due_date, NEW.currency::text, NEW.language, NEW.price_mode, NEW.header_text, NEW.footer_text,
          NEW.payment_terms, NEW.net_total, NEW.tax_total, NEW.gross_total, NEW.totals, NEW.organization_snapshot, NEW.contact_snapshot, NEW.tax_profile_snapshot,
          NEW.legal_notes, NEW.rendering, NEW.acknowledged_warnings, NEW.content_hash::text, NEW.issued_at, NEW.issued_by_actor_type, NEW.issued_by_actor_id, NEW.discount_bp, NEW.discount_amount, NEW.discount_net)
         IS DISTINCT FROM
         (rev.contact_id, rev.issue_date, rev.service_date_from, rev.service_date_to, rev.due_date, rev.currency::text, rev.language, rev.price_mode, rev.header_text, rev.footer_text,
          rev.payment_terms, rev.net_total, rev.tax_total, rev.gross_total, rev.totals, rev.organization_snapshot, rev.contact_snapshot, rev.tax_profile_snapshot,
          rev.legal_notes, rev.rendering, rev.acknowledged_warnings, rev.content_hash::text, rev.issued_at, rev.issued_by_actor_type, rev.issued_by_actor_id, rev.discount_bp, rev.discount_amount, rev.discount_net)
         OR document_lines_json(NEW.organization_id, NEW.id) IS DISTINCT FROM rev.lines THEN
        RAISE EXCEPTION 'marie:document_frozen: an invoice is restored only with the content of the revision it was reopened from' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      RETURN NEW;
    END IF;
    -- issued again: a new file, lines that add up
    IF NEW.content_hash IS NOT DISTINCT FROM OLD.content_hash THEN
      RAISE EXCEPTION 'marie:document_frozen: nothing changed; restore the invoice instead of issuing it again' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    SELECT count(*), coalesce(sum(net), 0), coalesce(sum(tax), 0), coalesce(sum(document_discount_net), 0) INTO line_count, sum_net, sum_tax, sum_discount
      FROM document_line WHERE organization_id = NEW.organization_id AND document_id = NEW.id;
    IF line_count = 0 OR sum_net <> NEW.net_total OR sum_tax <> NEW.tax_total OR sum_discount <> NEW.discount_net THEN
      RAISE EXCEPTION 'marie:document_totals: the lines of a document must add up to its totals' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    NEW.issued_at := now();
    NEW.issued_by_actor_type := app_actor_type();
    NEW.issued_by_actor_id := app_actor_id();
    IF NEW.issued_by_actor_type IS NULL OR NEW.issued_by_actor_id IS NULL THEN
      RAISE EXCEPTION 'marie:actor_missing: issuing needs app.actor_type and app.actor_id' USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;

  -- Reopening: the issued row does not change, only the status, and only with an open episode for the current revision.
  IF NEW.status = 'reopened' THEN
    IF OLD.origin = 'import' THEN
      RAISE EXCEPTION 'marie:imported_document: an invoice issued in another system cannot be reopened; MARIE cannot print a new version of it' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF OLD.status = 'settled' THEN
      RAISE EXCEPTION 'marie:settled_by_final_invoice: an advance invoice that a final invoice settles cannot be reopened; correct the final invoice first' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF document_advance_deducted(OLD.organization_id, OLD.id) THEN
      RAISE EXCEPTION 'marie:advance_deducted: invoices deduct from this advance invoice; correct them first' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF OLD.type <> 'invoice' OR NOT (OLD.status = 'issued' OR (OLD.status = 'paid' AND document_paid_by_own_deductions(OLD.organization_id, OLD.id))) THEN
      RAISE EXCEPTION 'marie:document_transition: only an issued invoice can be reopened' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF (to_jsonb(NEW) - 'status') IS DISTINCT FROM (to_jsonb(OLD) - 'status') THEN
      RAISE EXCEPTION 'marie:document_frozen: reopening changes the status and nothing else' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NOT EXISTS (SELECT FROM document_reopen e
                   WHERE e.organization_id = NEW.organization_id AND e.document_id = NEW.id AND e.state = 'open'
                     AND e.revision = (SELECT max(r.revision) FROM document_revision r WHERE r.organization_id = NEW.organization_id AND r.document_id = NEW.id)) THEN
      RAISE EXCEPTION 'marie:document_transition: reopening needs a recorded reopen episode' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF EXISTS (SELECT FROM document_payment p WHERE p.organization_id = NEW.organization_id AND p.document_id = NEW.id AND p.state <> 'reversed') THEN
      RAISE EXCEPTION 'marie:has_payments: payments are recorded on the invoice; reverse them first' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;

  -- Issued, partly paid, paid, cancelled: nothing but the status changes.
  IF (to_jsonb(NEW) - 'status') IS DISTINCT FROM (to_jsonb(OLD) - 'status') THEN
    RAISE EXCEPTION 'marie:document_frozen: an issued document cannot be changed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'cancelled' THEN
    RAISE EXCEPTION 'marie:document_frozen: a cancelled document cannot change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status = 'cancelled' THEN
    IF OLD.status = 'settled' THEN
      RAISE EXCEPTION 'marie:settled_by_final_invoice: an advance invoice that a final invoice settles cannot be cancelled; correct the final invoice first' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF document_advance_deducted(OLD.organization_id, OLD.id) THEN
      RAISE EXCEPTION 'marie:advance_deducted: invoices deduct from this advance invoice; correct them first' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    -- an invoice that its deductions pay in full (a final invoice, or a regular one that deducts) is `paid` and has no payment of its own: it can be cancelled
    IF OLD.type <> 'invoice' OR NOT (OLD.status = 'issued' OR (OLD.status = 'paid' AND document_paid_by_own_deductions(OLD.organization_id, OLD.id))) OR NOT EXISTS (
         SELECT FROM document_link l JOIN document c ON c.organization_id = l.organization_id AND c.id = l.from_document_id
         WHERE l.organization_id = NEW.organization_id AND l.to_document_id = NEW.id AND l.relation = 'cancels'
           AND c.type = 'cancellation' AND c.status = 'issued') THEN
      RAISE EXCEPTION 'marie:document_transition: an invoice is cancelled only by an issued cancellation document linked to it, and only while it is unpaid'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status = 'settled' THEN
    -- reached through the link of an issued final invoice (document_link_settled), nothing else
    IF OLD.type <> 'invoice' OR OLD.kind <> 'advance' OR OLD.status NOT IN ('issued', 'partly_paid', 'paid') OR NOT document_advance_held(NEW.organization_id, NEW.id) THEN
      RAISE EXCEPTION 'marie:document_transition: an advance invoice is settled only through the link of an issued final invoice' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'settled' THEN
    -- left when no final invoice that is not cancelled names the advance invoice any more; it returns to the status its payments give
    IF document_advance_held(NEW.organization_id, NEW.id) THEN
      RAISE EXCEPTION 'marie:settled_by_final_invoice: a final invoice settles this advance invoice' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.status IS DISTINCT FROM document_expected_status(NEW.organization_id, NEW.id) THEN
      RAISE EXCEPTION 'marie:document_transition: a released advance invoice returns to the status its posted payments give' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status NOT IN ('issued', 'partly_paid', 'paid') OR NEW.status IS DISTINCT FROM document_expected_status(NEW.organization_id, NEW.id) THEN
    RAISE EXCEPTION 'marie:document_transition: the status of an invoice follows its posted payments (it cannot become %)', NEW.status
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;

-- The link guard of 0058 with `deducts_from`, and: an advance invoice that live invoices deduct from is not cancelled.
CREATE OR REPLACE FUNCTION document_link_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  source_doc document%ROWTYPE;
  target_doc document%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.relation = 'converted_to' AND EXISTS (
         SELECT FROM document t WHERE t.organization_id = OLD.organization_id AND t.id = OLD.to_document_id AND t.status = 'draft') THEN
      RETURN OLD;
    END IF;
    IF OLD.relation IN ('final_for', 'deducts_from') AND EXISTS (
         SELECT FROM document f WHERE f.organization_id = OLD.organization_id AND f.id = OLD.from_document_id AND f.status = 'reopened') THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'marie:document_kept: links between documents are never changed or deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'marie:document_kept: links between documents are never changed or deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.relation NOT IN ('cancels', 'converted_to', 'final_for', 'deducts_from') THEN
    RAISE EXCEPTION 'marie:document_transition: only cancellation, conversion, final invoice and deduction links are supported yet' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT * INTO source_doc FROM document WHERE organization_id = NEW.organization_id AND id = NEW.from_document_id;
  SELECT * INTO target_doc FROM document WHERE organization_id = NEW.organization_id AND id = NEW.to_document_id FOR UPDATE;
  IF NEW.relation = 'converted_to' THEN
    -- both documents of the old system (origin import): the invoice is issued or in any later status, the estimate issued, accepted or declined
    IF source_doc.type IS DISTINCT FROM 'estimate' OR target_doc.type IS DISTINCT FROM 'invoice' THEN
      RAISE EXCEPTION 'marie:document_transition: an issued or accepted estimate is converted to an invoice draft'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF source_doc.origin = 'import' AND target_doc.origin = 'import' THEN
      IF source_doc.status NOT IN ('issued', 'accepted', 'declined') OR target_doc.status = 'draft' THEN
        RAISE EXCEPTION 'marie:document_transition: an estimate of the old system is linked to an issued invoice of the old system'
          USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      RETURN NEW;
    END IF;
    IF source_doc.status NOT IN ('issued', 'accepted') OR target_doc.status IS DISTINCT FROM 'draft' THEN
      RAISE EXCEPTION 'marie:document_transition: an issued or accepted estimate is converted to an invoice draft'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.relation = 'final_for' THEN
    IF source_doc.type IS DISTINCT FROM 'invoice' OR source_doc.kind IS DISTINCT FROM 'final' OR source_doc.status IS DISTINCT FROM 'issued' THEN
      RAISE EXCEPTION 'marie:document_transition: an issued final invoice is linked to the advance invoices it settles' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF target_doc.type IS DISTINCT FROM 'invoice' OR target_doc.kind IS DISTINCT FROM 'advance' THEN
      RAISE EXCEPTION 'marie:advance_invalid: a final invoice settles advance invoices only' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF EXISTS (SELECT FROM document_link o JOIN document f ON f.organization_id = o.organization_id AND f.id = o.from_document_id
               WHERE o.organization_id = NEW.organization_id AND o.to_document_id = NEW.to_document_id AND o.relation = 'final_for'
                 AND o.from_document_id <> NEW.from_document_id AND f.status <> 'cancelled') THEN
      RAISE EXCEPTION 'marie:advance_taken: another final invoice that is not cancelled settles this advance invoice' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF target_doc.status NOT IN ('issued', 'partly_paid', 'paid') THEN
      RAISE EXCEPTION 'marie:advance_invalid: only an issued, partly paid or paid advance invoice can be settled (this one is %)', target_doc.status USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF target_doc.contact_id IS DISTINCT FROM source_doc.contact_id OR target_doc.currency <> source_doc.currency THEN
      RAISE EXCEPTION 'marie:advance_invalid: the advance invoice and the final invoice must have the same contact and currency' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF EXISTS (SELECT FROM document_payment p WHERE p.organization_id = NEW.organization_id AND p.document_id = NEW.to_document_id AND p.state = 'draft') THEN
      RAISE EXCEPTION 'marie:advance_draft_payment: a payment of the advance invoice is still a draft entry; post or discard it first' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NOT (NEW.to_document_id = ANY (source_doc.advance_invoice_ids)) THEN
      RAISE EXCEPTION 'marie:advance_invalid: the advance invoice is not on the list of the final invoice' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.relation = 'deducts_from' THEN
    -- a regular invoice deducts (part of) what was received on an advance invoice; the advance invoice keeps its status (ADR-0047, section 6)
    IF source_doc.type IS DISTINCT FROM 'invoice' OR source_doc.kind IS DISTINCT FROM 'regular' OR source_doc.status IS DISTINCT FROM 'issued' THEN
      RAISE EXCEPTION 'marie:document_transition: an issued regular invoice is linked to the advance invoices it deducts' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF target_doc.type IS DISTINCT FROM 'invoice' OR target_doc.kind IS DISTINCT FROM 'advance' THEN
      RAISE EXCEPTION 'marie:advance_invalid: an invoice deducts advance invoices only' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF target_doc.status NOT IN ('issued', 'partly_paid', 'paid') THEN
      RAISE EXCEPTION 'marie:advance_invalid: only an issued, partly paid or paid advance invoice can be deducted (this one is %)', target_doc.status USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF target_doc.contact_id IS DISTINCT FROM source_doc.contact_id OR target_doc.currency <> source_doc.currency THEN
      RAISE EXCEPTION 'marie:advance_invalid: the advance invoice and the invoice must have the same contact and currency' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF EXISTS (SELECT FROM document_payment p WHERE p.organization_id = NEW.organization_id AND p.document_id = NEW.to_document_id AND p.state = 'draft') THEN
      RAISE EXCEPTION 'marie:advance_draft_payment: a payment of the advance invoice is still a draft entry; post or discard it first' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NOT EXISTS (SELECT FROM jsonb_array_elements(source_doc.advance_deductions) e WHERE e ->> 'advanceInvoiceId' = NEW.to_document_id::text) THEN
      RAISE EXCEPTION 'marie:advance_invalid: the advance invoice is not on the list of deductions of the invoice' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF target_doc.status = 'settled' THEN
    RAISE EXCEPTION 'marie:settled_by_final_invoice: an advance invoice that a final invoice settles cannot be cancelled; correct the final invoice first' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF document_advance_deducted(NEW.organization_id, NEW.to_document_id) THEN
    RAISE EXCEPTION 'marie:advance_deducted: invoices deduct from this advance invoice; correct them first' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF source_doc.type IS DISTINCT FROM 'cancellation' OR source_doc.status IS DISTINCT FROM 'issued'
     OR target_doc.type IS DISTINCT FROM 'invoice'
     OR NOT (target_doc.status = 'issued' OR (target_doc.status = 'paid' AND document_paid_by_own_deductions(target_doc.organization_id, target_doc.id))) THEN
    RAISE EXCEPTION 'marie:document_transition: a cancellation document (issued) cancels an invoice that is issued and unpaid (or paid back in full)'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF source_doc.origin = 'import' AND target_doc.origin IS DISTINCT FROM 'import' THEN
    RAISE EXCEPTION 'marie:not_imported: a cancellation document issued in another system can only cancel an invoice that was issued in another system' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF EXISTS (SELECT FROM document_payment p WHERE p.organization_id = NEW.organization_id AND p.document_id = NEW.to_document_id AND p.state = 'draft')
     OR (SELECT coalesce(sum(p.amount), 0) FROM document_payment p
           WHERE p.organization_id = NEW.organization_id AND p.document_id = NEW.to_document_id AND p.state <> 'reversed') <> 0 THEN
    RAISE EXCEPTION 'marie:has_payments: payments are recorded on the invoice; reverse them first (or pay back what was paid in full)' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;

-- The payment guard of 0071: while live invoices deduct from an advance invoice a refund and the reversal of a payment leave at least what was deducted.
CREATE OR REPLACE FUNCTION document_payment_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  doc document%ROWTYPE;
  entry journal_entry%ROWTYPE;
  entry_found boolean := false;
  reserved bigint;
  refundable bigint;
  remaining bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.state <> 'draft' THEN
      RAISE EXCEPTION 'marie:document_kept: a posted payment is never deleted; reverse its entry' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'draft' THEN
      RAISE EXCEPTION 'marie:document_transition: a payment starts as a draft, with its draft entry' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    -- Lock the entry before the document (same order as posting) so a concurrent post cannot slip past the draft check.
    SELECT * INTO entry FROM journal_entry WHERE organization_id = NEW.organization_id AND id = NEW.journal_entry_id FOR SHARE;
    entry_found := FOUND;
    -- serialises concurrent payments and refunds on one invoice
    SELECT * INTO doc FROM document WHERE organization_id = NEW.organization_id AND id = NEW.document_id FOR UPDATE;
    IF NOT FOUND OR doc.type <> 'invoice' THEN
      RAISE EXCEPTION 'marie:document_transition: a payment is recorded on an invoice' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF doc.status = 'settled' THEN
      RAISE EXCEPTION 'marie:settled_by_final_invoice: a final invoice settles this advance invoice; nothing is paid or paid back on it any more' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.amount > 0 AND doc.status NOT IN ('issued', 'partly_paid') THEN
      RAISE EXCEPTION 'marie:document_transition: a payment is recorded on an issued, unpaid or partly paid invoice' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.amount < 0 AND doc.status NOT IN ('partly_paid', 'paid') THEN
      RAISE EXCEPTION 'marie:document_transition: a refund is recorded on a partly paid or paid invoice' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NOT entry_found OR entry.status <> 'draft' OR NOT (
         (entry.source_type = 'document' AND entry.source_id IS NOT DISTINCT FROM NEW.document_id)
         OR (entry.source_type = 'manual' AND EXISTS (SELECT FROM journal_line l WHERE l.organization_id = entry.organization_id AND l.entry_id = entry.id AND l.document_id = NEW.document_id))) THEN
      RAISE EXCEPTION 'marie:document_transition: a payment points at a draft entry that was made from its invoice' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.amount > 0 THEN
      -- posted rows (refunds included) and draft payments; a draft refund does not make room
      SELECT coalesce(sum(p.amount), 0) INTO reserved FROM document_payment p
        WHERE p.organization_id = NEW.organization_id AND p.document_id = NEW.document_id AND (p.state = 'posted' OR (p.state = 'draft' AND p.amount > 0));
      IF reserved + NEW.amount > doc.gross_total - document_deducted(NEW.organization_id, NEW.document_id) THEN
        RAISE EXCEPTION 'marie:overpayment: the payments would exceed what is open on the invoice (% of % less the deductions)', reserved + NEW.amount, doc.gross_total
          USING ERRCODE = 'check_violation';
      END IF;
    ELSE
      -- what posted payments less posted refunds cover, less what draft refunds reserve
      SELECT coalesce(sum(p.amount), 0) INTO refundable FROM document_payment p
        WHERE p.organization_id = NEW.organization_id AND p.document_id = NEW.document_id AND (p.state = 'posted' OR (p.state = 'draft' AND p.amount < 0));
      IF refundable + NEW.amount < 0 THEN
        RAISE EXCEPTION 'marie:overrefund: the refund (%) is more than the posted payments less refunds cover (%)', -NEW.amount, refundable
          USING ERRCODE = 'check_violation';
      END IF;
      -- invoices that deduct from this advance invoice hold fast what they took (ADR-0047, section 6): at every tax code and rate the received amount stays at least what was deducted
      IF doc.kind = 'advance' AND document_advance_credit_short(NEW.organization_id, NEW.document_id, NEW.allocation, NULL, true) THEN
        RAISE EXCEPTION 'marie:advance_credit_held: invoices deduct from this advance invoice; only what is left of it can be paid back' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE: only the state moves, along the entry
  IF (to_jsonb(NEW) - 'state') IS DISTINCT FROM (to_jsonb(OLD) - 'state') THEN
    RAISE EXCEPTION 'marie:document_frozen: a payment cannot be changed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    -- Serialises payment posting/reversal against concurrent draft payments or refunds on the same invoice.
    SELECT * INTO doc FROM document WHERE organization_id = NEW.organization_id AND id = NEW.document_id FOR UPDATE;
    IF doc.status = 'settled' THEN
      RAISE EXCEPTION 'marie:settled_by_final_invoice: a final invoice settles this advance invoice; its payments stay as they are' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  IF OLD.state = 'draft' AND NEW.state = 'posted' THEN
    IF NOT EXISTS (SELECT FROM journal_entry e WHERE e.organization_id = NEW.organization_id AND e.id = NEW.journal_entry_id AND e.status = 'posted') THEN
      RAISE EXCEPTION 'marie:document_transition: a payment counts only when its entry is posted' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  ELSIF OLD.state = 'posted' AND NEW.state = 'reversed' THEN
    IF NOT EXISTS (SELECT FROM journal_entry r WHERE r.organization_id = NEW.organization_id AND r.reverses_entry_id = NEW.journal_entry_id AND r.status = 'posted') THEN
      RAISE EXCEPTION 'marie:document_transition: a payment is retired only when a posted entry reverses its entry' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF OLD.amount < 0 AND doc.status = 'cancelled' THEN
      -- the payment would count again while the invoice stays cancelled
      RAISE EXCEPTION 'marie:refund_of_cancelled_invoice: the invoice was cancelled after this refund; its refund cannot be reversed' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.amount > 0 THEN
      -- the refunds (posted or reserved) must stay covered
      SELECT coalesce(sum(p.amount), 0) INTO remaining FROM document_payment p
        WHERE p.organization_id = NEW.organization_id AND p.document_id = NEW.document_id AND (p.state = 'posted' OR (p.state = 'draft' AND p.amount < 0));
      IF remaining - OLD.amount < 0 THEN
        RAISE EXCEPTION 'marie:overrefund: this payment was paid back (in part) already; reverse the refund first' USING ERRCODE = 'check_violation';
      END IF;
      IF doc.kind = 'advance' AND document_advance_credit_short(NEW.organization_id, NEW.document_id, '[]'::jsonb, OLD.id, true) THEN
        RAISE EXCEPTION 'marie:advance_credit_held: invoices deduct from this advance invoice; this payment cannot be reversed while what they deducted is more than what would stay received' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  ELSIF NEW.state IS DISTINCT FROM OLD.state THEN
    RAISE EXCEPTION 'marie:document_transition: a % payment cannot become %', OLD.state, NEW.state USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;

-- The reopen guard of 0030: an invoice that its deductions pay in full is reopened like a final invoice; an advance invoice that live invoices deduct from is not.
CREATE OR REPLACE FUNCTION document_reopen_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  doc document%ROWTYPE;
  rev document_revision%ROWTYPE;
  current_policy text;
  seen record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'marie:document_kept: reopen episodes are never deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.state <> 'open' OR NEW.state NOT IN ('cancelled', 'reissued') OR NEW.closed_at IS NULL
       OR (to_jsonb(NEW) - 'state' - 'closed_at' - 'closed_by_actor_type' - 'closed_by_actor_id')
          IS DISTINCT FROM (to_jsonb(OLD) - 'state' - 'closed_at' - 'closed_by_actor_type' - 'closed_by_actor_id') THEN
      RAISE EXCEPTION 'marie:document_frozen: a reopen episode is only closed, once' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;

  -- INSERT. The document row is locked first: a payment or a second reopen waits for this transaction.
  SELECT * INTO doc FROM document WHERE organization_id = NEW.organization_id AND id = NEW.document_id FOR UPDATE;
  IF NOT FOUND OR doc.type <> 'invoice' THEN
    RAISE EXCEPTION 'marie:document_transition: only an invoice can be reopened' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF doc.status = 'cancelled' THEN
    RAISE EXCEPTION 'marie:document_transition: a cancelled invoice cannot be reopened' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF doc.status = 'settled' THEN
    RAISE EXCEPTION 'marie:settled_by_final_invoice: an advance invoice that a final invoice settles cannot be reopened; correct the final invoice first' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF document_advance_deducted(NEW.organization_id, NEW.document_id) THEN
    RAISE EXCEPTION 'marie:advance_deducted: invoices deduct from this advance invoice; correct them first' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF EXISTS (SELECT FROM document_payment p WHERE p.organization_id = NEW.organization_id AND p.document_id = NEW.document_id AND p.state <> 'reversed') THEN
    RAISE EXCEPTION 'marie:has_payments: payments are recorded on the invoice; reverse them first' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NOT (doc.status = 'issued' OR (doc.status = 'paid' AND document_paid_by_own_deductions(doc.organization_id, doc.id))) THEN
    RAISE EXCEPTION 'marie:document_transition: only an issued invoice can be reopened (it is %)', doc.status USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT * INTO rev FROM document_revision r WHERE r.organization_id = NEW.organization_id AND r.document_id = NEW.document_id ORDER BY r.revision DESC LIMIT 1;
  IF NOT FOUND OR rev.revision <> NEW.revision THEN
    RAISE EXCEPTION 'marie:document_transition: the revision to reopen is the current one' USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  current_policy := invoice_policy_current();
  NEW.policy := current_policy;
  SELECT * INTO seen FROM document_file_left(NEW.organization_id, rev.rendered_pdf_file_id);
  NEW.left_marie := FOUND;
  NEW.left_marie_at := CASE WHEN FOUND THEN seen.left_at END;
  NEW.left_marie_kind := CASE WHEN FOUND THEN seen.left_kind END;
  NEW.state := 'open';
  NEW.closed_at := NULL;
  NEW.reopened_at := now();
  NEW.reopened_by_actor_type := app_actor_type();
  NEW.reopened_by_actor_id := app_actor_id();
  IF NEW.reopened_by_actor_type IS NULL OR NEW.reopened_by_actor_id IS NULL THEN
    RAISE EXCEPTION 'marie:actor_missing: reopening needs app.actor_type and app.actor_id' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF current_policy = 'strict' THEN
    RAISE EXCEPTION 'marie:policy_strict: the invoice policy of this organization is strict: issued invoices are corrected by a cancellation and a new invoice'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.left_marie AND current_policy = 'until_released' THEN
    RAISE EXCEPTION 'marie:left_marie: the invoice has left MARIE (% at %); under the policy until_released it cannot be reopened', NEW.left_marie_kind, NEW.left_marie_at
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.left_marie AND (NEW.reason IS NULL OR btrim(NEW.reason) = '') THEN
    RAISE EXCEPTION 'marie:reason_required: a reason is required to reopen an invoice that has left MARIE' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
