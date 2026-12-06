-- 0058 an estimate of the old system is linked to the invoice that was made from it (docs/spikes/0017-import-sevdesk-notes.md, "Estimates").
--
-- The link guard of 0030 with one change: a `converted_to` link may also join an estimate and an invoice that BOTH have the origin `import`, whatever the
-- invoice's status (issued or later) and the estimate's (issued, accepted or declined). Such a link can never be deleted: the delete rule of 0030 lets a
-- `converted_to` link go only while its invoice is a draft, and an imported invoice never is one. Every other rule is the one of 0030.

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
    IF OLD.relation = 'final_for' AND EXISTS (
         SELECT FROM document f WHERE f.organization_id = OLD.organization_id AND f.id = OLD.from_document_id AND f.status = 'reopened') THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'marie:document_kept: links between documents are never changed or deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'marie:document_kept: links between documents are never changed or deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.relation NOT IN ('cancels', 'converted_to', 'final_for') THEN
    RAISE EXCEPTION 'marie:document_transition: only cancellation, conversion and final invoice links are supported yet' USING ERRCODE = 'integrity_constraint_violation';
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
  IF target_doc.status = 'settled' THEN
    RAISE EXCEPTION 'marie:settled_by_final_invoice: an advance invoice that a final invoice settles cannot be cancelled; correct the final invoice first' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF source_doc.type IS DISTINCT FROM 'cancellation' OR source_doc.status IS DISTINCT FROM 'issued'
     OR target_doc.type IS DISTINCT FROM 'invoice'
     OR NOT (target_doc.status = 'issued' OR (target_doc.kind = 'final' AND target_doc.status = 'paid')) THEN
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
