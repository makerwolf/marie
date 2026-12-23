-- 0116 a document names its contact person and holds the buyer reference; the organization names who is asked about an invoice
-- (docs/adr/0071-contact-persons-and-electronic-addresses.md, slice 2).
--
--   * document: the contact person (an entry of the document's contact) and the buyer reference (BT-10). Both belong to a revision, so
--     document_revision holds them too; the two functions below are those of 0074 and 0059 with these two columns added.
--   * organization_profile: "Ansprechperson für Rechnungen" (BT-41).

ALTER TABLE contact_person ADD CONSTRAINT contact_person_of_contact UNIQUE (organization_id, contact_id, id);

ALTER TABLE document ADD COLUMN contact_person_id uuid;
ALTER TABLE document ADD COLUMN buyer_reference text CHECK (length(buyer_reference) BETWEEN 1 AND 200);
ALTER TABLE document ADD CONSTRAINT document_contact_person_fk
  FOREIGN KEY (organization_id, contact_id, contact_person_id) REFERENCES contact_person (organization_id, contact_id, id);
CREATE INDEX document_by_contact_person ON document (organization_id, contact_person_id) WHERE contact_person_id IS NOT NULL;

ALTER TABLE document_revision ADD COLUMN contact_person_id uuid;
ALTER TABLE document_revision ADD COLUMN buyer_reference text;

ALTER TABLE organization_profile ADD COLUMN invoice_contact_name text CHECK (length(invoice_contact_name) BETWEEN 1 AND 200);

-- The document guard of 0074: a restored invoice also has the person and the reference of its revision.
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
          NEW.legal_notes, NEW.rendering, NEW.acknowledged_warnings, NEW.content_hash::text, NEW.issued_at, NEW.issued_by_actor_type, NEW.issued_by_actor_id, NEW.discount_bp, NEW.discount_amount, NEW.discount_net, NEW.contact_person_id, NEW.buyer_reference)
         IS DISTINCT FROM
         (rev.contact_id, rev.issue_date, rev.service_date_from, rev.service_date_to, rev.due_date, rev.currency::text, rev.language, rev.price_mode, rev.header_text, rev.footer_text,
          rev.payment_terms, rev.net_total, rev.tax_total, rev.gross_total, rev.totals, rev.organization_snapshot, rev.contact_snapshot, rev.tax_profile_snapshot,
          rev.legal_notes, rev.rendering, rev.acknowledged_warnings, rev.content_hash::text, rev.issued_at, rev.issued_by_actor_type, rev.issued_by_actor_id, rev.discount_bp, rev.discount_amount, rev.discount_net, rev.contact_person_id, rev.buyer_reference)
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

-- The revision written at every issue (0059) also keeps the person and the reference.
CREATE OR REPLACE FUNCTION document_issued_revision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS
$$
DECLARE
  next_revision integer;
  episode document_reopen%ROWTYPE;
BEGIN
  IF OLD.status = 'reopened' THEN
    SELECT * INTO episode FROM document_reopen WHERE organization_id = NEW.organization_id AND document_id = NEW.id AND state = 'open';
    IF NEW.rendered_pdf_file_id IS NOT DISTINCT FROM OLD.rendered_pdf_file_id THEN
      UPDATE document_reopen SET state = 'cancelled', closed_at = now(), closed_by_actor_type = app_actor_type(), closed_by_actor_id = app_actor_id() WHERE id = episode.id;
      RETURN NULL;
    END IF;
  END IF;
  -- A document issued in another system without its file has no version MARIE can show or send.
  IF NEW.origin = 'import' AND NEW.rendered_pdf_file_id IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT coalesce(max(revision), 0) + 1 INTO next_revision FROM document_revision WHERE organization_id = NEW.organization_id AND document_id = NEW.id;
  INSERT INTO document_revision (organization_id, document_id, revision, origin, number, contact_id, issue_date, service_date_from, service_date_to, due_date, valid_until, currency, language,
      price_mode, header_text, footer_text, payment_terms, net_total, tax_total, gross_total, totals, lines, organization_snapshot, contact_snapshot, tax_profile_snapshot,
      legal_notes, rendering, acknowledged_warnings, rendered_pdf_file_id, content_hash, issued_at, issued_by_actor_type, issued_by_actor_id, discount_bp, discount_amount, discount_net, contact_person_id, buyer_reference)
    VALUES (NEW.organization_id, NEW.id, next_revision, NEW.origin, NEW.number, NEW.contact_id, NEW.issue_date, NEW.service_date_from, NEW.service_date_to, NEW.due_date, NEW.valid_until, NEW.currency, NEW.language,
      NEW.price_mode, NEW.header_text, NEW.footer_text, NEW.payment_terms, NEW.net_total, NEW.tax_total, NEW.gross_total, NEW.totals,
      document_lines_json(NEW.organization_id, NEW.id), NEW.organization_snapshot, NEW.contact_snapshot, NEW.tax_profile_snapshot, NEW.legal_notes, NEW.rendering,
      NEW.acknowledged_warnings, NEW.rendered_pdf_file_id, NEW.content_hash, NEW.issued_at, NEW.issued_by_actor_type, NEW.issued_by_actor_id, NEW.discount_bp, NEW.discount_amount, NEW.discount_net, NEW.contact_person_id, NEW.buyer_reference);
  IF OLD.status = 'reopened' THEN
    UPDATE document_revision SET superseded_at = now(), superseded_by_actor_type = app_actor_type(), superseded_by_actor_id = app_actor_id(), superseded_by_revision = next_revision,
        supersede_reason = episode.reason, supersede_policy = episode.policy, left_marie = episode.left_marie, left_marie_at = episode.left_marie_at, left_marie_kind = episode.left_marie_kind
      WHERE organization_id = NEW.organization_id AND document_id = NEW.id AND revision = episode.revision;
    UPDATE document_reopen SET state = 'reissued', closed_at = now(), closed_by_actor_type = app_actor_type(), closed_by_actor_id = app_actor_id() WHERE id = episode.id;
  END IF;
  RETURN NULL;
END
$$;
