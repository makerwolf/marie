-- 0029 cancellation documents and advance invoices issued in another system (ADR-0022, section 3; docs/spikes/0024-invoices-notes.md,
-- "Cancellations and advance invoices issued in another system").
--
-- 0028 let an invoice issued in another system come in as an issued document of origin `import`. When the other system also cancelled it
-- before the switch, the cancellation document comes in the same way (`invoice.import_cancellation`). What changes here, and what does not:
--
--   * Origin `import` is allowed for the type `cancellation` as well (constraint `document_import_is_invoice`, the import branch of
--     `document_guard`). `document_issue_fields` needs no change: its import branch does not look at the type, so an imported cancellation has
--     its number, no sequence, no snapshot, and the file with its hash or neither. Like an imported invoice it needs its external reference
--     (the deferred trigger of 0028 runs for it too) and it is frozen once issued and never reopened (the guards of 0028 look at the origin).
--   * An imported cancellation must be linked to the invoice it cancels before the transaction commits (deferred trigger below), and it
--     may only cancel an imported invoice (`document_link_guard`). The link makes the invoice `cancelled` by the mechanism that exists.
--     MARIE's own cancellation of an imported invoice (`invoice.cancel`) is as it was: a document of origin `marie`.
--   * A cancellation number is unique among the cancellation documents whatever their origin (index `document_cancellation_number_unique`), and
--     MARIE's own cancellation sequence refuses a number an imported cancellation has (`document_allocate_number` checks by type since 0028).
--   * `document.imported_as` marks an imported invoice that was an advance invoice in the other system (`advance_invoice`). It exists only for
--     origin `import` and type `invoice`, and it never changes. Nothing else differs: payments are booked as for any invoice.
--   * Documents MARIE issues itself keep every rule they had.

ALTER TABLE document DROP CONSTRAINT document_import_is_invoice;
ALTER TABLE document ADD CONSTRAINT document_import_is_invoice CHECK (origin = 'marie' OR type IN ('invoice', 'cancellation'));

ALTER TABLE document ADD COLUMN imported_as text CHECK (imported_as = 'advance_invoice');
ALTER TABLE document ADD CONSTRAINT document_imported_as_import_invoice CHECK (imported_as IS NULL OR (origin = 'import' AND type = 'invoice'));

-- One cancellation number, one cancellation document: also across the origin (the unique constraint of 0011 is per sequence, and an imported cancellation has none).
CREATE UNIQUE INDEX document_cancellation_number_unique ON document (organization_id, number) WHERE type = 'cancellation' AND number IS NOT NULL;

-- An imported cancellation stands for a cancellation of an invoice: without the link to it, it must not be committed.
CREATE FUNCTION document_import_cancellation_linked() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF NOT EXISTS (SELECT FROM document_link l WHERE l.organization_id = NEW.organization_id AND l.from_document_id = NEW.id AND l.relation = 'cancels') THEN
    RAISE EXCEPTION 'marie:document_transition: a cancellation document issued in another system must be linked to the invoice it cancels' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER document_import_cancellation_linked AFTER INSERT ON document DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.origin = 'import' AND NEW.type = 'cancellation') EXECUTE FUNCTION document_import_cancellation_linked();

-- The document guard of 0028 with two additions: the mark `imported_as` never changes, and a cancellation document can be imported.

CREATE OR REPLACE FUNCTION document_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  seq number_sequence%ROWTYPE;
  episode document_reopen%ROWTYPE;
  rev document_revision%ROWTYPE;
  sum_net bigint;
  sum_tax bigint;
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
  IF (NEW.id, NEW.organization_id, NEW.type, NEW.origin, NEW.imported_as, NEW.created_at, NEW.created_by_actor_type, NEW.created_by_actor_id)
     IS DISTINCT FROM (OLD.id, OLD.organization_id, OLD.type, OLD.origin, OLD.imported_as, OLD.created_at, OLD.created_by_actor_type, OLD.created_by_actor_id) THEN
    RAISE EXCEPTION 'marie:document_frozen: id, organization, type, origin, the mark of an imported advance invoice and creator of a document cannot change' USING ERRCODE = 'integrity_constraint_violation';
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
      IF NEW.type NOT IN ('invoice', 'cancellation') OR NEW.number IS NULL THEN
        RAISE EXCEPTION 'marie:document_transition: only an invoice or a cancellation document with its number can be imported as issued' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    END IF;
    SELECT count(*), coalesce(sum(net), 0), coalesce(sum(tax), 0) INTO line_count, sum_net, sum_tax
      FROM document_line WHERE organization_id = NEW.organization_id AND document_id = NEW.id;
    IF line_count = 0 OR sum_net <> NEW.net_total OR sum_tax <> NEW.tax_total THEN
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
          NEW.legal_notes, NEW.rendering, NEW.acknowledged_warnings, NEW.content_hash::text, NEW.issued_at, NEW.issued_by_actor_type, NEW.issued_by_actor_id)
         IS DISTINCT FROM
         (rev.contact_id, rev.issue_date, rev.service_date_from, rev.service_date_to, rev.due_date, rev.currency::text, rev.language, rev.price_mode, rev.header_text, rev.footer_text,
          rev.payment_terms, rev.net_total, rev.tax_total, rev.gross_total, rev.totals, rev.organization_snapshot, rev.contact_snapshot, rev.tax_profile_snapshot,
          rev.legal_notes, rev.rendering, rev.acknowledged_warnings, rev.content_hash::text, rev.issued_at, rev.issued_by_actor_type, rev.issued_by_actor_id)
         OR document_lines_json(NEW.organization_id, NEW.id) IS DISTINCT FROM rev.lines THEN
        RAISE EXCEPTION 'marie:document_frozen: an invoice is restored only with the content of the revision it was reopened from' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
      RETURN NEW;
    END IF;
    -- issued again: a new file, lines that add up
    IF NEW.content_hash IS NOT DISTINCT FROM OLD.content_hash THEN
      RAISE EXCEPTION 'marie:document_frozen: nothing changed; restore the invoice instead of issuing it again' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    SELECT count(*), coalesce(sum(net), 0), coalesce(sum(tax), 0) INTO line_count, sum_net, sum_tax
      FROM document_line WHERE organization_id = NEW.organization_id AND document_id = NEW.id;
    IF line_count = 0 OR sum_net <> NEW.net_total OR sum_tax <> NEW.tax_total THEN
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
    IF OLD.status <> 'issued' OR OLD.type <> 'invoice' THEN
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
    IF OLD.type <> 'invoice' OR OLD.status <> 'issued' OR NOT EXISTS (
         SELECT FROM document_link l JOIN document c ON c.organization_id = l.organization_id AND c.id = l.from_document_id
         WHERE l.organization_id = NEW.organization_id AND l.to_document_id = NEW.id AND l.relation = 'cancels'
           AND c.type = 'cancellation' AND c.status = 'issued') THEN
      RAISE EXCEPTION 'marie:document_transition: an invoice is cancelled only by an issued cancellation document linked to it, and only while it is unpaid'
        USING ERRCODE = 'integrity_constraint_violation';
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

-- The cancellation link of 0020 with one addition: an imported cancellation cancels an imported invoice only.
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

-- MARIE's own sequence: the number it would give is checked against the documents of its type that exist, whatever their origin (0028 did this for invoices;
-- the check is by type, so it holds for the cancellation sequence as well; only the text of the refusal changes).
CREATE OR REPLACE FUNCTION document_allocate_number(p_scope text, p_issue_date date)
RETURNS TABLE (sequence_id uuid, seq_value bigint, seq_year integer, formatted text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS
$$
DECLARE
  seq number_sequence%ROWTYPE;
  taken bigint;
  issue_year integer := extract(year FROM p_issue_date)::integer;
BEGIN
  IF app_current_org() IS NULL THEN
    RAISE EXCEPTION 'marie:no_organization: app.organization_id is not set' USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The row lock is what makes the numbers gapless: whoever comes second waits until the first has committed or rolled back.
  SELECT * INTO seq FROM number_sequence WHERE organization_id = app_current_org() AND scope = p_scope FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'marie:number_sequence_invalid: the sequence does not exist' USING ERRCODE = 'check_violation';
  END IF;
  taken := seq.next_value;
  IF seq.reset = 'yearly' AND seq.last_year IS NOT NULL THEN
    IF issue_year < seq.last_year THEN
      RAISE EXCEPTION 'marie:number_sequence_invalid: the issue date is in %, but numbers of % were given out already in this series', issue_year, seq.last_year
        USING ERRCODE = 'check_violation';
    ELSIF issue_year > seq.last_year THEN
      taken := 1;
    END IF;
  END IF;
  -- A number an imported document has (it took none from this sequence) is not given out again.
  IF EXISTS (SELECT FROM document d WHERE d.organization_id = seq.organization_id AND d.type = p_scope AND d.number = number_format(seq.pattern, taken, issue_year)) THEN
    RAISE EXCEPTION 'marie:number_conflict: the number % exists already (a document of another system has it); set the next value of the sequence above it (number_sequence.set)', number_format(seq.pattern, taken, issue_year)
      USING ERRCODE = 'check_violation';
  END IF;
  UPDATE number_sequence SET next_value = taken + 1, last_year = issue_year WHERE id = seq.id;
  RETURN QUERY SELECT seq.id, taken, issue_year, number_format(seq.pattern, taken, issue_year);
END
$$;
