-- 0071 reversing the entry of a refund on a cancelled invoice is refused (journal.reverse, server-side preparation).
--
-- A refund (negative document_payment) of an invoice that is now cancelled: reversing its entry retires the refund, so the payment would count again
-- while the invoice stays cancelled. document_payment_guard (newest definition: 0044) refuses the posted -> reversed transition then with
-- `marie:refund_of_cancelled_invoice`. Everything else is as in 0044.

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
    END IF;
  ELSIF NEW.state IS DISTINCT FROM OLD.state THEN
    RAISE EXCEPTION 'marie:document_transition: a % payment cannot become %', OLD.state, NEW.state USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
