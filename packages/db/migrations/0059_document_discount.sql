-- 0059 a discount on the whole document (ADR-0037).
--
-- An estimate and an ordinary invoice may carry one discount for the whole document: a percentage (`discount_bp`, 1 to 10 000) or an amount in minor
-- units in the price mode of the document (`discount_amount`), one of them or neither; `discount_net` is what it comes to, net (negative on a
-- cancellation document, which mirrors its invoice). Each line carries its share (`document_discount_net`), and its `net` is the net AFTER that share, so
-- the sums the guards already check (lines against the document's totals) stay as they were; what is new is that the shares add up to `discount_net`.
-- A revision keeps the discount of the version it was issued with. Not on advance and final invoices (the check below; the commands answer
-- `document_discount_not_allowed` before the database does).

ALTER TABLE document ADD COLUMN discount_bp integer CHECK (discount_bp BETWEEN 1 AND 10000);
ALTER TABLE document ADD COLUMN discount_amount bigint;
ALTER TABLE document ADD COLUMN discount_net bigint NOT NULL DEFAULT 0;
ALTER TABLE document ADD CONSTRAINT document_discount_one CHECK (discount_bp IS NULL OR discount_amount IS NULL);
ALTER TABLE document ADD CONSTRAINT document_discount_net_stated CHECK (discount_net = 0 OR discount_bp IS NOT NULL OR discount_amount IS NOT NULL);
ALTER TABLE document ADD CONSTRAINT document_discount_where CHECK (
  (discount_bp IS NULL AND discount_amount IS NULL AND discount_net = 0) OR (type IN ('estimate', 'invoice', 'cancellation') AND kind = 'regular'));

ALTER TABLE document_revision ADD COLUMN discount_bp integer;
ALTER TABLE document_revision ADD COLUMN discount_amount bigint;
ALTER TABLE document_revision ADD COLUMN discount_net bigint NOT NULL DEFAULT 0;

ALTER TABLE document_line ADD COLUMN document_discount_net bigint NOT NULL DEFAULT 0;

-- The lines of a revision as JSON are compared with the lines of the document by the guards. A line without a share must look as it did before this column
-- existed (no key), or every revision issued earlier would differ from its document; a line with a share carries it, so that restoring a revision
-- (jsonb_populate_recordset, which leaves a missing key null: the repository reads it as 0) brings the share back. Items as in 0055.
CREATE OR REPLACE FUNCTION document_lines_json(p_organization uuid, p_document uuid) RETURNS jsonb
LANGUAGE sql STABLE AS
$$
  SELECT coalesce(jsonb_agg(to_jsonb(l) - 'id' - 'organization_id' - 'document_id' - (CASE WHEN l.item_id IS NULL THEN 'item_id' ELSE 'id' END)
                            - (CASE WHEN l.document_discount_net = 0 THEN 'document_discount_net' ELSE 'id' END) ORDER BY l.position), '[]'::jsonb)
  FROM document_line l WHERE l.organization_id = p_organization AND l.document_id = p_document
$$;

-- The document guard of 0057 with two changes: the shares of the lines must add up to the discount of the document, and a restored revision brings back its discount.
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
    IF OLD.type <> 'invoice' OR NOT (OLD.status = 'issued' OR (OLD.status = 'paid' AND OLD.kind = 'final')) THEN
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
    -- a final invoice that its deductions pay in full is `paid` and has no payment of its own: it can be cancelled
    IF OLD.type <> 'invoice' OR NOT (OLD.status = 'issued' OR (OLD.status = 'paid' AND OLD.kind = 'final')) OR NOT EXISTS (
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

-- The revision written at every issue (0028) also keeps the discount.
CREATE OR REPLACE FUNCTION document_issued_revision() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS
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
      legal_notes, rendering, acknowledged_warnings, rendered_pdf_file_id, content_hash, issued_at, issued_by_actor_type, issued_by_actor_id, discount_bp, discount_amount, discount_net)
    VALUES (NEW.organization_id, NEW.id, next_revision, NEW.origin, NEW.number, NEW.contact_id, NEW.issue_date, NEW.service_date_from, NEW.service_date_to, NEW.due_date, NEW.valid_until, NEW.currency, NEW.language,
      NEW.price_mode, NEW.header_text, NEW.footer_text, NEW.payment_terms, NEW.net_total, NEW.tax_total, NEW.gross_total, NEW.totals,
      document_lines_json(NEW.organization_id, NEW.id), NEW.organization_snapshot, NEW.contact_snapshot, NEW.tax_profile_snapshot, NEW.legal_notes, NEW.rendering,
      NEW.acknowledged_warnings, NEW.rendered_pdf_file_id, NEW.content_hash, NEW.issued_at, NEW.issued_by_actor_type, NEW.issued_by_actor_id, NEW.discount_bp, NEW.discount_amount, NEW.discount_net);
  IF OLD.status = 'reopened' THEN
    UPDATE document_revision SET superseded_at = now(), superseded_by_actor_type = app_actor_type(), superseded_by_actor_id = app_actor_id(), superseded_by_revision = next_revision,
        supersede_reason = episode.reason, supersede_policy = episode.policy, left_marie = episode.left_marie, left_marie_at = episode.left_marie_at, left_marie_kind = episode.left_marie_kind
      WHERE organization_id = NEW.organization_id AND document_id = NEW.id AND revision = episode.revision;
    UPDATE document_reopen SET state = 'reissued', closed_at = now(), closed_by_actor_type = app_actor_type(), closed_by_actor_id = app_actor_id() WHERE id = episode.id;
  END IF;
  RETURN NULL;
END
$$;
