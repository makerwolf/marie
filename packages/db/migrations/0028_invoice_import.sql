-- 0028 invoices issued in another system (ADR-0022, section 3; docs/spikes/0024-invoices-notes.md, "Invoices issued in another system").
--
-- A person who switches while a year is running has issued invoices in the old system that are still open. They come into MARIE as
-- issued invoices with the number the old system gave them and the original PDF, and are then paid, sent, downloaded and cancelled
-- like any other. What changes here, and what does not:
--
--   * `document.origin` says who issued the document: `marie` (every document until now) or `import`. It never changes. Only an
--     invoice can have the origin `import`, and an imported document cannot exist without an external reference (target type
--     `document`) written in the same transaction: the check runs at commit.
--   * A document of origin `marie` has everything it had: a number from its sequence, the snapshots, the rendered file. The check
--     constraint `document_issue_fields` still demands all of it for them. For origin `import` it demands the opposite: no sequence,
--     no snapshot of the seller, the buyer, the tax profile or the legal notes (MARIE did not print the document, so it has no
--     record of what was printed except the file), a number, and either both the file and its hash or neither.
--   * An imported document may have no contact: the address as printed on the old invoice is kept in `buyer_address`.
--   * The number is unique among invoices whatever their origin (index `document_invoice_number_unique`), and MARIE's own sequence
--     refuses a number that an imported invoice has (`document_allocate_number`).
--   * An imported invoice cannot be reopened (MARIE cannot print a new version of what it did not render); the guards of the
--     document and of the reopen episode say so. Payments, refunds, sending, downloading and cancelling work as for any invoice,
--     and the status still follows the posted payments.
--   * The revision trigger writes revision 1 for an imported invoice that has its file (the delivery of a mail names a revision); the
--     snapshots of such a revision are empty and the revision says so (`origin`).

ALTER TABLE document ADD COLUMN origin text NOT NULL DEFAULT 'marie' CHECK (origin IN ('marie', 'import'));
ALTER TABLE document ADD CONSTRAINT document_import_is_invoice CHECK (origin = 'marie' OR type = 'invoice');
-- the buyer's address as it was printed on the invoice of the old system, lines separated by a line feed
ALTER TABLE document ADD COLUMN buyer_address text CHECK (length(buyer_address) BETWEEN 1 AND 1000);
ALTER TABLE document ADD CONSTRAINT document_buyer_address_import CHECK (buyer_address IS NULL OR origin = 'import');

ALTER TABLE document ALTER COLUMN contact_id DROP NOT NULL;
ALTER TABLE document ADD CONSTRAINT document_contact_present CHECK (contact_id IS NOT NULL OR origin = 'import');

-- A number of another system may be longer than MARIE's own (the import cuts it at 100).
ALTER TABLE document DROP CONSTRAINT document_number_check;
ALTER TABLE document ADD CONSTRAINT document_number_check CHECK (length(number) BETWEEN 1 AND 100);

ALTER TABLE document DROP CONSTRAINT document_issue_fields;
ALTER TABLE document ADD CONSTRAINT document_issue_fields CHECK (
  (status = 'draft'
     AND number IS NULL AND number_sequence_id IS NULL AND sequence_value IS NULL AND sequence_year IS NULL
     AND organization_snapshot IS NULL AND contact_snapshot IS NULL AND tax_profile_snapshot IS NULL AND legal_notes IS NULL
     AND rendering IS NULL AND acknowledged_warnings IS NULL AND rendered_pdf_file_id IS NULL AND content_hash IS NULL
     AND issued_at IS NULL AND issued_by_actor_type IS NULL AND issued_by_actor_id IS NULL)
  OR
  (status <> 'draft' AND origin = 'marie'
     AND number IS NOT NULL AND number_sequence_id IS NOT NULL AND sequence_value IS NOT NULL AND sequence_year IS NOT NULL
     AND organization_snapshot IS NOT NULL AND contact_snapshot IS NOT NULL AND tax_profile_snapshot IS NOT NULL AND legal_notes IS NOT NULL
     AND rendering IS NOT NULL AND acknowledged_warnings IS NOT NULL AND rendered_pdf_file_id IS NOT NULL AND content_hash IS NOT NULL
     AND issued_at IS NOT NULL AND issued_by_actor_type IS NOT NULL AND issued_by_actor_id IS NOT NULL)
  OR
  (status <> 'draft' AND origin = 'import'
     AND number IS NOT NULL AND number_sequence_id IS NULL AND sequence_value IS NULL AND sequence_year IS NULL
     AND organization_snapshot IS NULL AND contact_snapshot IS NULL AND tax_profile_snapshot IS NULL AND legal_notes IS NULL
     AND rendering IS NULL AND acknowledged_warnings IS NULL
     AND (rendered_pdf_file_id IS NULL) = (content_hash IS NULL)
     AND issued_at IS NOT NULL AND issued_by_actor_type IS NOT NULL AND issued_by_actor_id IS NOT NULL)
);

-- One invoice number, one invoice: also across the origin (the unique constraint of 0011 is per sequence, and an imported invoice has none).
CREATE UNIQUE INDEX document_invoice_number_unique ON document (organization_id, number) WHERE type = 'invoice' AND number IS NOT NULL;

-- Versions of an imported invoice: the snapshots are empty because MARIE took none.
ALTER TABLE document_revision ADD COLUMN origin text NOT NULL DEFAULT 'marie' CHECK (origin IN ('marie', 'import'));
ALTER TABLE document_revision ALTER COLUMN contact_id DROP NOT NULL;
ALTER TABLE document_revision ALTER COLUMN organization_snapshot DROP NOT NULL;
ALTER TABLE document_revision ALTER COLUMN contact_snapshot DROP NOT NULL;
ALTER TABLE document_revision ALTER COLUMN tax_profile_snapshot DROP NOT NULL;
ALTER TABLE document_revision ALTER COLUMN legal_notes DROP NOT NULL;
ALTER TABLE document_revision ALTER COLUMN rendering DROP NOT NULL;
ALTER TABLE document_revision ALTER COLUMN acknowledged_warnings DROP NOT NULL;
ALTER TABLE document_revision ADD CONSTRAINT document_revision_snapshots CHECK (
  origin = 'import'
  OR (contact_id IS NOT NULL AND organization_snapshot IS NOT NULL AND contact_snapshot IS NOT NULL AND tax_profile_snapshot IS NOT NULL
      AND legal_notes IS NOT NULL AND rendering IS NOT NULL AND acknowledged_warnings IS NOT NULL)
);

-- An external reference can point at a document (the import of the invoices of an old system).
ALTER TABLE external_reference DROP CONSTRAINT external_reference_target_type_check;
ALTER TABLE external_reference ADD CONSTRAINT external_reference_target_type_check
  CHECK (target_type IN ('account', 'receipt', 'journal_entry', 'bank_account', 'contact', 'document'));

-- An imported document stands for a record of another system: without the reference it must not be committed.
CREATE FUNCTION document_import_reference_required() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF NOT EXISTS (SELECT FROM external_reference r WHERE r.organization_id = NEW.organization_id AND r.target_type = 'document' AND r.target_id = NEW.id) THEN
    RAISE EXCEPTION 'marie:import_reference_missing: a document issued in another system needs its external reference' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END
$$;
CREATE CONSTRAINT TRIGGER document_import_reference AFTER INSERT ON document DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.origin = 'import') EXECUTE FUNCTION document_import_reference_required();

-- Reopening: not for an imported invoice, whichever way the episode is written.
CREATE FUNCTION document_reopen_not_imported() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF EXISTS (SELECT FROM document d WHERE d.organization_id = NEW.organization_id AND d.id = NEW.document_id AND d.origin = 'import') THEN
    RAISE EXCEPTION 'marie:imported_document: an invoice issued in another system cannot be reopened; MARIE cannot print a new version of it' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER document_reopen_not_imported BEFORE INSERT ON document_reopen
  FOR EACH ROW EXECUTE FUNCTION document_reopen_not_imported();

-- The document guard of 0014 with three additions: the origin never changes, an imported document keeps the number it came with (its
-- uniqueness is the index above) and is never reopened.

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
      -- (the check constraint document_issue_fields says so) and the number is unique among the invoices (index document_invoice_number_unique).
      IF NEW.type <> 'invoice' OR NEW.number IS NULL THEN
        RAISE EXCEPTION 'marie:document_transition: only an invoice with its number can be imported as issued' USING ERRCODE = 'integrity_constraint_violation';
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

-- Every issue writes a revision (0013, 0014); a document issued in another system writes revision 1 when it has its file, with the snapshots it does not have left empty.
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
      legal_notes, rendering, acknowledged_warnings, rendered_pdf_file_id, content_hash, issued_at, issued_by_actor_type, issued_by_actor_id)
    VALUES (NEW.organization_id, NEW.id, next_revision, NEW.origin, NEW.number, NEW.contact_id, NEW.issue_date, NEW.service_date_from, NEW.service_date_to, NEW.due_date, NEW.valid_until, NEW.currency, NEW.language,
      NEW.price_mode, NEW.header_text, NEW.footer_text, NEW.payment_terms, NEW.net_total, NEW.tax_total, NEW.gross_total, NEW.totals,
      document_lines_json(NEW.organization_id, NEW.id), NEW.organization_snapshot, NEW.contact_snapshot, NEW.tax_profile_snapshot, NEW.legal_notes, NEW.rendering,
      NEW.acknowledged_warnings, NEW.rendered_pdf_file_id, NEW.content_hash, NEW.issued_at, NEW.issued_by_actor_type, NEW.issued_by_actor_id);
  IF OLD.status = 'reopened' THEN
    UPDATE document_revision SET superseded_at = now(), superseded_by_actor_type = app_actor_type(), superseded_by_actor_id = app_actor_id(), superseded_by_revision = next_revision,
        supersede_reason = episode.reason, supersede_policy = episode.policy, left_marie = episode.left_marie, left_marie_at = episode.left_marie_at, left_marie_kind = episode.left_marie_kind
      WHERE organization_id = NEW.organization_id AND document_id = NEW.id AND revision = episode.revision;
    UPDATE document_reopen SET state = 'reissued', closed_at = now(), closed_by_actor_type = app_actor_type(), closed_by_actor_id = app_actor_id() WHERE id = episode.id;
  END IF;
  RETURN NULL;
END
$$;

-- MARIE's own sequence: the number it would give is checked against the invoices that exist, whatever their origin.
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
  -- A number an imported invoice has (it took none from this sequence) is not given out again.
  IF EXISTS (SELECT FROM document d WHERE d.organization_id = seq.organization_id AND d.type = p_scope AND d.number = number_format(seq.pattern, taken, issue_year)) THEN
    RAISE EXCEPTION 'marie:number_conflict: the number % exists already (an invoice of another system has it); set the next value of the sequence above it (number_sequence.set)', number_format(seq.pattern, taken, issue_year)
      USING ERRCODE = 'check_violation';
  END IF;
  UPDATE number_sequence SET next_value = taken + 1, last_year = issue_year WHERE id = seq.id;
  RETURN QUERY SELECT seq.id, taken, issue_year, number_format(seq.pattern, taken, issue_year);
END
$$;

-- Links and payments need no change: a cancellation document links to an imported invoice like to any other, and the status of the invoice
-- still follows its posted payments (document_expected_status, document_payment_guard).
