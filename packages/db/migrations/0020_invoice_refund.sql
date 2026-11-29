-- 0020 invoice refund (ADR-0021, section 4): money paid back to a customer of a paid or partly paid invoice.
--
--   * document_payment.amount may be negative: a REFUND. Same state machine as a payment (draft, posted, reversed), same
--     link to its journal entry; its allocation is negative too.
--   * A refund is recorded on a partly paid or paid invoice and may not exceed what the posted payments less the posted
--     refunds cover (draft refunds reserve their share). A draft payment does not count towards what can be refunded;
--     a draft refund does not open room for a further payment.
--   * The status follows the NET of the posted rows: paid, partly paid, issued again as refunds are posted.
--   * A payment that was refunded cannot be reversed before the refund is (the net may not drop below zero).
--   * Cancelling an invoice: allowed when the rows that are not reversed net to zero and none of them is a draft.
--   * Reopening stays refused while any row that is not reversed exists.

ALTER TABLE document_payment DROP CONSTRAINT document_payment_amount_check;
ALTER TABLE document_payment ADD CONSTRAINT document_payment_amount_check CHECK (amount <> 0);
COMMENT ON COLUMN document_payment.amount IS 'Positive: money received. Negative: money paid back (a refund), with a negative allocation.';

CREATE OR REPLACE FUNCTION document_expected_status(p_organization uuid, p_document uuid) RETURNS text
LANGUAGE plpgsql STABLE AS
$$
DECLARE
  gross bigint;
  paid bigint;
BEGIN
  SELECT d.gross_total INTO gross FROM document d WHERE d.organization_id = p_organization AND d.id = p_document;
  SELECT coalesce(sum(p.amount), 0) INTO paid FROM document_payment p
    WHERE p.organization_id = p_organization AND p.document_id = p_document AND p.state = 'posted';
  RETURN CASE WHEN paid <= 0 THEN 'issued' WHEN paid >= gross THEN 'paid' ELSE 'partly_paid' END;
END
$$;

CREATE OR REPLACE FUNCTION document_payment_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  doc document%ROWTYPE;
  entry journal_entry%ROWTYPE;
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
    -- serialises concurrent payments and refunds on one invoice
    SELECT * INTO doc FROM document WHERE organization_id = NEW.organization_id AND id = NEW.document_id FOR UPDATE;
    IF NOT FOUND OR doc.type <> 'invoice' THEN
      RAISE EXCEPTION 'marie:document_transition: a payment is recorded on an invoice' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.amount > 0 AND doc.status NOT IN ('issued', 'partly_paid') THEN
      RAISE EXCEPTION 'marie:document_transition: a payment is recorded on an issued, unpaid or partly paid invoice' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.amount < 0 AND doc.status NOT IN ('partly_paid', 'paid') THEN
      RAISE EXCEPTION 'marie:document_transition: a refund is recorded on a partly paid or paid invoice' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    SELECT * INTO entry FROM journal_entry WHERE organization_id = NEW.organization_id AND id = NEW.journal_entry_id;
    IF NOT FOUND OR entry.status <> 'draft' OR entry.source_type <> 'document' OR entry.source_id IS DISTINCT FROM NEW.document_id THEN
      RAISE EXCEPTION 'marie:document_transition: a payment points at a draft entry that was made from its invoice' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.amount > 0 THEN
      -- posted rows (refunds included) and draft payments; a draft refund does not make room
      SELECT coalesce(sum(p.amount), 0) INTO reserved FROM document_payment p
        WHERE p.organization_id = NEW.organization_id AND p.document_id = NEW.document_id AND (p.state = 'posted' OR (p.state = 'draft' AND p.amount > 0));
      IF reserved + NEW.amount > doc.gross_total THEN
        RAISE EXCEPTION 'marie:overpayment: the payments would exceed the total of the invoice (% of %)', reserved + NEW.amount, doc.gross_total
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
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE: only the state moves, along the entry
  IF (to_jsonb(NEW) - 'state') IS DISTINCT FROM (to_jsonb(OLD) - 'state') THEN
    RAISE EXCEPTION 'marie:document_frozen: a payment cannot be changed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.state = 'draft' AND NEW.state = 'posted' THEN
    IF NOT EXISTS (SELECT FROM journal_entry e WHERE e.organization_id = NEW.organization_id AND e.id = NEW.journal_entry_id AND e.status = 'posted') THEN
      RAISE EXCEPTION 'marie:document_transition: a payment counts only when its entry is posted' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  ELSIF OLD.state = 'posted' AND NEW.state = 'reversed' THEN
    IF NOT EXISTS (SELECT FROM journal_entry r WHERE r.organization_id = NEW.organization_id AND r.reverses_entry_id = NEW.journal_entry_id AND r.status = 'posted') THEN
      RAISE EXCEPTION 'marie:document_transition: a payment is retired only when a posted entry reverses its entry' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF OLD.amount > 0 THEN
      -- the refunds (posted or reserved) must stay covered
      SELECT coalesce(sum(p.amount), 0) INTO remaining FROM document_payment p
        WHERE p.organization_id = NEW.organization_id AND p.document_id = NEW.document_id AND (p.state = 'posted' OR (p.state = 'draft' AND p.amount < 0));
      IF remaining - OLD.amount < 0 THEN
        RAISE EXCEPTION 'marie:overrefund: this payment was paid back (in part) already; reverse the refund first' USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  ELSIF NEW.state IS DISTINCT FROM OLD.state THEN
    RAISE EXCEPTION 'marie:document_transition: a % payment cannot become %', OLD.state, NEW.state USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;

-- Cancelling: an issued invoice whose rows that are not reversed net to zero, none of them a draft (paid, then paid back in full).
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
    RAISE EXCEPTION 'marie:document_kept: links between documents are never changed or deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'marie:document_kept: links between documents are never changed or deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.relation NOT IN ('cancels', 'converted_to') THEN
    RAISE EXCEPTION 'marie:document_transition: only cancellation and conversion links are supported yet' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT * INTO source_doc FROM document WHERE organization_id = NEW.organization_id AND id = NEW.from_document_id;
  SELECT * INTO target_doc FROM document WHERE organization_id = NEW.organization_id AND id = NEW.to_document_id FOR UPDATE;
  IF NEW.relation = 'converted_to' THEN
    IF source_doc.type IS DISTINCT FROM 'estimate' OR source_doc.status NOT IN ('issued', 'accepted')
       OR target_doc.type IS DISTINCT FROM 'invoice' OR target_doc.status IS DISTINCT FROM 'draft' THEN
      RAISE EXCEPTION 'marie:document_transition: an issued or accepted estimate is converted to an invoice draft'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF source_doc.type IS DISTINCT FROM 'cancellation' OR source_doc.status IS DISTINCT FROM 'issued'
     OR target_doc.type IS DISTINCT FROM 'invoice' OR target_doc.status IS DISTINCT FROM 'issued' THEN
    RAISE EXCEPTION 'marie:document_transition: a cancellation document (issued) cancels an invoice that is issued and unpaid (or paid back in full)'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF EXISTS (SELECT FROM document_payment p WHERE p.organization_id = NEW.organization_id AND p.document_id = NEW.to_document_id AND p.state = 'draft')
     OR (SELECT coalesce(sum(p.amount), 0) FROM document_payment p
           WHERE p.organization_id = NEW.organization_id AND p.document_id = NEW.to_document_id AND p.state <> 'reversed') <> 0 THEN
    RAISE EXCEPTION 'marie:has_payments: payments are recorded on the invoice; reverse them first (or pay back what was paid in full)' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
