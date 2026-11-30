-- 0030 advance invoices and final invoices (ADR-0023; docs/spikes/0024-invoices-notes.md, "Advance and final invoices").
--
-- An invoice gets a kind: `regular` (everything MARIE issued so far), `advance` or `final`. An advance invoice bills a payment before the supply; a final
-- invoice bills the whole supply and takes off what was received on the advance invoices it names. Rules enforced here, not only in application code:
--
--   * `document.kind` exists for invoices only, is chosen in the draft and never changes once the document has a number (also not while it is reopened).
--     It replaces `document.imported_as` (0029): an imported advance invoice is kind `advance`, the column is dropped. A final invoice is MARIE's own
--     (origin `marie`); final invoices of another system do not come in.
--   * An advance invoice says what it is expected to supply: `expected_supply` is `dated` (the service period is the expected period) or `none_agreed`
--     (no time of supply is agreed; the service dates are then the issue date and carry no meaning). It exists for advance invoices only and is needed
--     at issue (not for an imported invoice, which MARIE did not check).
--   * A final invoice names the advance invoices it settles: `advance_invoice_ids` while it is a draft or reopened. Issuing writes one `final_for` link per advance
--     invoice (from the final invoice to the advance invoice) and freezes the deductions in `document_deduction`: per advance invoice and tax rate what was
--     received (posted payments less posted refunds), net and tax, with the way it is spread over the lines of the final invoice (`allocation`).
--   * The link is guarded: the final invoice is issued, the advance invoice is an issued, partly paid or paid advance invoice of the same contact and currency,
--     no other final invoice that is not cancelled names it, and no payment of it is still a draft entry.
--   * New status `settled`, for advance invoices only: reached through the link of an issued final invoice (the link trigger sets it), left when no final invoice
--     that is not cancelled names the advance invoice any more (the cancellation of the final invoice, or a new issue after a reopening, releases it). The advance
--     invoice then returns to the status its posted payments give. A settled invoice is neither paid, nor refunded, nor cancelled, nor reopened, and no posted
--     payment of it is reversed.
--   * The open amount of a final invoice is its gross total less the deductions less its own posted payments: the status follows that (`document_expected_status`,
--     refreshed when the deductions are written), a payment cannot exceed it. A final invoice whose deductions cover everything is `paid` with no payment row; it
--     can still be cancelled and reopened.
--   * At the commit of an issue the deductions are checked as a whole (deferred trigger): the advance invoices of the link are those of the list, each rate of a
--     deduction is a rate of the lines of the final invoice and its net and tax do not exceed those lines, the deductions of an advance invoice are exactly what
--     its posted payments less refunds amount to, and the spread over the lines stays within the lines.
--   * Documents MARIE issued before keep every rule they had; the migration changes nothing on them but the replacement of `imported_as` by `kind`.

-- ---------------------------------------------------------------------------------------------------------------
-- columns
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE document ADD COLUMN kind text NOT NULL DEFAULT 'regular' CHECK (kind IN ('regular', 'advance', 'final'));

-- `imported_as` (0029) is folded into the kind. The issued rows are frozen by their guards, so the guards are off for this one statement, and so is the
-- row level security of the owner (as 0013 did for its backfill).
ALTER TABLE document NO FORCE ROW LEVEL SECURITY;
ALTER TABLE document DISABLE TRIGGER USER;
UPDATE document SET kind = 'advance' WHERE imported_as = 'advance_invoice';
ALTER TABLE document ENABLE TRIGGER USER;
ALTER TABLE document FORCE ROW LEVEL SECURITY;
-- the checks that name the column go with it
ALTER TABLE document DROP COLUMN imported_as;

ALTER TABLE document ADD CONSTRAINT document_kind_is_invoice CHECK (kind = 'regular' OR type = 'invoice');
ALTER TABLE document ADD CONSTRAINT document_final_is_marie CHECK (kind <> 'final' OR origin = 'marie');

ALTER TABLE document ADD COLUMN expected_supply text CHECK (expected_supply IN ('dated', 'none_agreed'));
ALTER TABLE document ADD CONSTRAINT document_expected_supply_advance CHECK (expected_supply IS NULL OR kind = 'advance');
ALTER TABLE document ADD CONSTRAINT document_advance_supply_stated CHECK (kind <> 'advance' OR status = 'draft' OR origin = 'import' OR expected_supply IS NOT NULL);

ALTER TABLE document ADD COLUMN advance_invoice_ids uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE document ADD CONSTRAINT document_advance_ids_final CHECK (kind = 'final' OR cardinality(advance_invoice_ids) = 0);

ALTER TABLE document DROP CONSTRAINT document_status_check;
ALTER TABLE document ADD CONSTRAINT document_status_check
  CHECK (status IN ('draft', 'issued', 'partly_paid', 'paid', 'cancelled', 'reopened', 'accepted', 'declined', 'expired', 'settled'));
ALTER TABLE document ADD CONSTRAINT document_settled_advance CHECK (status <> 'settled' OR (type = 'invoice' AND kind = 'advance'));

CREATE INDEX document_advance_by_contact ON document (organization_id, contact_id, id) WHERE kind = 'advance';

-- ---------------------------------------------------------------------------------------------------------------
-- deductions
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE document_deduction (
  id                   uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id      uuid        NOT NULL REFERENCES organization (id),
  final_document_id    uuid        NOT NULL,
  advance_document_id  uuid        NOT NULL,
  rate_bp              integer     NOT NULL CHECK (rate_bp BETWEEN 0 AND 100000),
  -- what was received on the advance invoice at this rate (posted payments less posted refunds), at the time of the issue
  net                  bigint      NOT NULL CHECK (net >= 0),
  tax                  bigint      NOT NULL CHECK (tax >= 0),
  -- the share of each line of the final invoice: [{position, net, tax}], frozen with the issue
  allocation           jsonb       NOT NULL CHECK (jsonb_typeof(allocation) = 'array'),
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, final_document_id, advance_document_id, rate_bp),
  FOREIGN KEY (organization_id, final_document_id) REFERENCES document (organization_id, id),
  FOREIGN KEY (organization_id, advance_document_id) REFERENCES document (organization_id, id),
  CHECK (net + tax > 0)
);
CREATE INDEX document_deduction_by_advance ON document_deduction (organization_id, advance_document_id);
COMMENT ON TABLE document_deduction IS 'What a final invoice takes off, per advance invoice and tax rate: the posted payments less refunds of the advance invoice when the final invoice was issued (ADR-0023).';

ALTER TABLE document_deduction ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_deduction FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON document_deduction USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
CREATE TRIGGER document_deduction_truncate BEFORE TRUNCATE ON document_deduction FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();
GRANT SELECT, INSERT, DELETE ON document_deduction TO marie_app;

-- ---------------------------------------------------------------------------------------------------------------
-- the status of an invoice with deductions
-- ---------------------------------------------------------------------------------------------------------------

CREATE FUNCTION document_deducted(p_organization uuid, p_document uuid) RETURNS bigint
LANGUAGE sql STABLE AS
$$
  SELECT coalesce(sum(d.net + d.tax), 0)::bigint FROM document_deduction d WHERE d.organization_id = p_organization AND d.final_document_id = p_document
$$;

-- 0020 with the deductions: what a final invoice has taken off counts as paid.
CREATE OR REPLACE FUNCTION document_expected_status(p_organization uuid, p_document uuid) RETURNS text
LANGUAGE plpgsql STABLE AS
$$
DECLARE
  gross bigint;
  paid bigint;
  deducted bigint := document_deducted(p_organization, p_document);
BEGIN
  SELECT d.gross_total INTO gross FROM document d WHERE d.organization_id = p_organization AND d.id = p_document;
  SELECT coalesce(sum(p.amount), 0) INTO paid FROM document_payment p
    WHERE p.organization_id = p_organization AND p.document_id = p_document AND p.state = 'posted';
  RETURN CASE WHEN paid + deducted >= gross THEN 'paid' WHEN paid <= 0 THEN 'issued' ELSE 'partly_paid' END;
END
$$;

-- Writing or removing deductions moves the status of the final invoice the way a payment does.
CREATE FUNCTION document_deduction_refresh() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  doc_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.final_document_id ELSE NEW.final_document_id END;
  org_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.organization_id ELSE NEW.organization_id END;
  current_status text;
  expected text;
BEGIN
  SELECT status INTO current_status FROM document WHERE organization_id = org_id AND id = doc_id;
  IF current_status IN ('issued', 'partly_paid', 'paid') THEN
    expected := document_expected_status(org_id, doc_id);
    IF expected <> current_status THEN
      UPDATE document SET status = expected WHERE organization_id = org_id AND id = doc_id;
    END IF;
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER document_deduction_refresh AFTER INSERT OR DELETE ON document_deduction
  FOR EACH ROW EXECUTE FUNCTION document_deduction_refresh();

-- ---------------------------------------------------------------------------------------------------------------
-- kind and expected supply never change once the document has a number
-- ---------------------------------------------------------------------------------------------------------------

CREATE FUNCTION document_kind_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF OLD.number IS NOT NULL AND (OLD.kind, OLD.expected_supply) IS DISTINCT FROM (NEW.kind, NEW.expected_supply) THEN
    RAISE EXCEPTION 'marie:document_frozen: the kind of an invoice and what an advance invoice is expected to supply cannot change once it has a number' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER document_kind_guard BEFORE UPDATE ON document
  FOR EACH ROW EXECUTE FUNCTION document_kind_guard();

-- ---------------------------------------------------------------------------------------------------------------
-- the deductions are written at the issue of the final invoice, only then, and only removed while it is reopened
-- ---------------------------------------------------------------------------------------------------------------

CREATE FUNCTION document_deduction_guard() RETURNS trigger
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
      RAISE EXCEPTION 'marie:document_kept: the deductions of an issued final invoice are never removed; they are taken anew when a reopened final invoice is issued again' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;
  SELECT * INTO final_doc FROM document WHERE organization_id = NEW.organization_id AND id = NEW.final_document_id FOR UPDATE;
  IF NOT FOUND OR final_doc.type <> 'invoice' OR final_doc.kind <> 'final' OR final_doc.status <> 'issued' THEN
    RAISE EXCEPTION 'marie:document_transition: deductions are written when a final invoice is issued' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NOT EXISTS (SELECT FROM document_link l WHERE l.organization_id = NEW.organization_id AND l.from_document_id = NEW.final_document_id
                   AND l.to_document_id = NEW.advance_document_id AND l.relation = 'final_for') THEN
    RAISE EXCEPTION 'marie:document_transition: a deduction belongs to an advance invoice that the final invoice is linked to' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER document_deduction_guard BEFORE INSERT OR UPDATE OR DELETE ON document_deduction
  FOR EACH ROW EXECUTE FUNCTION document_deduction_guard();

-- ---------------------------------------------------------------------------------------------------------------
-- the link `final_for` and the status `settled`
-- ---------------------------------------------------------------------------------------------------------------

-- Is the advance invoice held by a final invoice that counts: issued, partly paid, paid or reopened (not cancelled)?
CREATE FUNCTION document_advance_held(p_organization uuid, p_advance uuid) RETURNS boolean
LANGUAGE sql STABLE AS
$$
  SELECT EXISTS (
    SELECT FROM document_link l JOIN document f ON f.organization_id = l.organization_id AND f.id = l.from_document_id
    WHERE l.organization_id = p_organization AND l.to_document_id = p_advance AND l.relation = 'final_for'
      AND f.status IN ('issued', 'partly_paid', 'paid', 'reopened'))
$$;

-- The advance invoice follows its link: the link settles it.
CREATE FUNCTION document_link_settled() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  UPDATE document SET status = 'settled' WHERE organization_id = NEW.organization_id AND id = NEW.to_document_id;
  RETURN NULL;
END
$$;
CREATE TRIGGER document_link_settled AFTER INSERT ON document_link
  FOR EACH ROW WHEN (NEW.relation = 'final_for') EXECUTE FUNCTION document_link_settled();

-- A link that goes (the final invoice is reopened and issued again) releases the advance invoice unless another final invoice holds it.
CREATE FUNCTION document_link_released() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF NOT document_advance_held(OLD.organization_id, OLD.to_document_id) THEN
    UPDATE document SET status = document_expected_status(OLD.organization_id, OLD.to_document_id)
      WHERE organization_id = OLD.organization_id AND id = OLD.to_document_id AND status = 'settled';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER document_link_released AFTER DELETE ON document_link
  FOR EACH ROW WHEN (OLD.relation = 'final_for') EXECUTE FUNCTION document_link_released();

-- Cancelling the final invoice releases its advance invoices; the links and the deductions stay as the history of the cancelled document.
CREATE FUNCTION document_final_cancelled() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  advance uuid;
BEGIN
  FOR advance IN SELECT l.to_document_id FROM document_link l WHERE l.organization_id = NEW.organization_id AND l.from_document_id = NEW.id AND l.relation = 'final_for' LOOP
    IF NOT document_advance_held(NEW.organization_id, advance) THEN
      UPDATE document SET status = document_expected_status(NEW.organization_id, advance)
        WHERE organization_id = NEW.organization_id AND id = advance AND status = 'settled';
    END IF;
  END LOOP;
  RETURN NULL;
END
$$;
CREATE TRIGGER document_final_cancelled AFTER UPDATE OF status ON document
  FOR EACH ROW WHEN (NEW.status = 'cancelled' AND OLD.status <> 'cancelled' AND NEW.kind = 'final') EXECUTE FUNCTION document_final_cancelled();

-- At the commit of an issue: the final invoice and its deductions fit together (see the header of this file). The check looks at the state at the commit.
CREATE FUNCTION document_final_consistent() RETURNS trigger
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
  FOR rate IN SELECT d.rate_bp, sum(d.net) AS net, sum(d.tax) AS tax FROM document_deduction d
              WHERE d.organization_id = NEW.organization_id AND d.final_document_id = NEW.id GROUP BY d.rate_bp LOOP
    IF NOT EXISTS (SELECT FROM document_line l WHERE l.organization_id = NEW.organization_id AND l.document_id = NEW.id AND l.tax_rate_bp = rate.rate_bp) THEN
      RAISE EXCEPTION 'marie:deduction_rate: an advance invoice was paid at the rate % basis points, which no line of the final invoice has', rate.rate_bp USING ERRCODE = 'check_violation';
    END IF;
    IF rate.net > (SELECT sum(l.net) FROM document_line l WHERE l.organization_id = NEW.organization_id AND l.document_id = NEW.id AND l.tax_rate_bp = rate.rate_bp)
       OR rate.tax > (SELECT sum(l.tax) FROM document_line l WHERE l.organization_id = NEW.organization_id AND l.document_id = NEW.id AND l.tax_rate_bp = rate.rate_bp) THEN
      RAISE EXCEPTION 'marie:deduction_exceeds: what was received at the rate % basis points is more than the lines of the final invoice at that rate', rate.rate_bp USING ERRCODE = 'check_violation';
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
  RETURN NULL;
END
$$;
CREATE FUNCTION document_deducted_from(p_organization uuid, p_final uuid, p_advance uuid) RETURNS bigint
LANGUAGE sql STABLE AS
$$
  SELECT coalesce(sum(d.net + d.tax), 0)::bigint FROM document_deduction d
  WHERE d.organization_id = p_organization AND d.final_document_id = p_final AND d.advance_document_id = p_advance
$$;
CREATE CONSTRAINT TRIGGER document_final_consistent AFTER UPDATE ON document DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.kind = 'final' AND NEW.status IN ('issued', 'partly_paid', 'paid') AND OLD.status IN ('draft', 'reopened'))
  EXECUTE FUNCTION document_final_consistent();

-- ---------------------------------------------------------------------------------------------------------------
-- guards replaced: the document, its links, its payments, its reopening
-- ---------------------------------------------------------------------------------------------------------------

-- The document guard of 0029 with: `imported_as` gone (the kind is frozen by document_kind_guard), the status `settled` (set and left through the link, never by
-- hand), a final invoice paid by its deductions can be cancelled and reopened, and a settled advance invoice can be neither.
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


-- The link guard of 0029 with `final_for`: the link of an issued final invoice to each advance invoice it settles. It is the second link that may be
-- deleted: while the final invoice is reopened (it is issued again with a list that may have changed).
-- A final invoice paid by its deductions (status paid, no payments) is cancelled like an unpaid one; a settled advance invoice is not cancelled.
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
    IF source_doc.type IS DISTINCT FROM 'estimate' OR source_doc.status NOT IN ('issued', 'accepted')
       OR target_doc.type IS DISTINCT FROM 'invoice' OR target_doc.status IS DISTINCT FROM 'draft' THEN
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


-- The payment guard of 0020 with the deductions: a final invoice takes payments up to its total less what it has taken off, and nothing is paid, refunded or
-- reversed on a settled advance invoice.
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
    IF doc.status = 'settled' THEN
      RAISE EXCEPTION 'marie:settled_by_final_invoice: a final invoice settles this advance invoice; nothing is paid or paid back on it any more' USING ERRCODE = 'integrity_constraint_violation';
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
  IF NEW.state IS DISTINCT FROM OLD.state AND EXISTS (
       SELECT FROM document d WHERE d.organization_id = NEW.organization_id AND d.id = NEW.document_id AND d.status = 'settled') THEN
    RAISE EXCEPTION 'marie:settled_by_final_invoice: a final invoice settles this advance invoice; its payments stay as they are' USING ERRCODE = 'integrity_constraint_violation';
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


-- The reopen guard of 0013 with two additions: a settled advance invoice is not reopened, and a final invoice that its deductions pay in full is.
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
  IF EXISTS (SELECT FROM document_payment p WHERE p.organization_id = NEW.organization_id AND p.document_id = NEW.document_id AND p.state <> 'reversed') THEN
    RAISE EXCEPTION 'marie:has_payments: payments are recorded on the invoice; reverse them first' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NOT (doc.status = 'issued' OR (doc.status = 'paid' AND doc.kind = 'final')) THEN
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
