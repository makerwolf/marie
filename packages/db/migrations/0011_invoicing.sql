-- 0011 invoicing: the organization's own data, contacts, number sequences, issued documents and their payments
-- (DATA_MODEL 4 and 5, ADR-0009, ADR-0010, docs/spikes/0024-invoices-notes.md).
--
-- Rules enforced here, not only in application code:
--   * the organization profile is versioned: one current row per organization, older rows stay as history and
--     never change (an issued document carries its own snapshot anyway);
--   * a contact is archived, never deleted;
--   * a number is taken only through document_allocate_number(), which locks the sequence row until the end of the
--     transaction: concurrent issues queue up, a failed issue rolls the counter back, so there are no gaps and no
--     duplicates; the application role cannot touch the counter itself;
--   * a draft has no number and is edited freely; issuing (draft -> issued) must carry the number that was allocated in
--     this transaction, the snapshots and the stored PDF, and the lines must add up to the totals;
--   * an issued document, its lines and its snapshots never change again: only the status moves, and only as the
--     payments move (partly_paid / paid follow the POSTED payment entries, exactly like a receipt follows its entry) or
--     because an issued cancellation document is linked to it; an issued document is never deleted;
--   * a payment row remembers which part of which line it covers; it follows its journal entry (posting counts it,
--     discarding the draft removes it, a posted reversal retires it) and cannot exceed what is open on the invoice;
--   * a number is unique per organization and sequence.

-- ---------------------------------------------------------------------------------------------------------------
-- organization profile
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE organization_profile (
  id                        uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id           uuid        NOT NULL REFERENCES organization (id),
  valid_from                timestamptz NOT NULL DEFAULT now(),
  superseded_at             timestamptz,
  legal_name                text        NOT NULL CHECK (length(legal_name) BETWEEN 1 AND 200),
  address_line1             text        NOT NULL CHECK (length(address_line1) BETWEEN 1 AND 200),
  address_line2             text        CHECK (length(address_line2) BETWEEN 1 AND 200),
  postal_code               text        NOT NULL CHECK (length(postal_code) BETWEEN 1 AND 20),
  city                      text        NOT NULL CHECK (length(city) BETWEEN 1 AND 100),
  country                   char(2)     NOT NULL CHECK (country ~ '^[A-Z]{2}$'),
  vat_id                    text        CHECK (length(vat_id) BETWEEN 1 AND 30),
  tax_number                text        CHECK (length(tax_number) BETWEEN 1 AND 30),
  email                     text        CHECK (length(email) BETWEEN 1 AND 200),
  phone                     text        CHECK (length(phone) BETWEEN 1 AND 50),
  web                       text        CHECK (length(web) BETWEEN 1 AND 200),
  bank_account_holder       text        CHECK (length(bank_account_holder) BETWEEN 1 AND 200),
  iban                      text        CHECK (length(iban) BETWEEN 15 AND 34),
  bic                       text        CHECK (length(bic) BETWEEN 8 AND 11),
  company_register_number   text        CHECK (length(company_register_number) BETWEEN 1 AND 50),
  invoice_footer_text       text        CHECK (length(invoice_footer_text) BETWEEN 1 AND 500),
  default_payment_days      integer     CHECK (default_payment_days BETWEEN 0 AND 365),
  default_income_account_id uuid,
  created_by_actor_type     text        NOT NULL DEFAULT app_actor_type(),
  created_by_actor_id       text        NOT NULL DEFAULT app_actor_id(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, default_income_account_id) REFERENCES account (organization_id, id),
  CHECK (superseded_at IS NULL OR superseded_at >= valid_from)
);
CREATE UNIQUE INDEX organization_profile_one_current ON organization_profile (organization_id) WHERE superseded_at IS NULL;

-- ---------------------------------------------------------------------------------------------------------------
-- contacts
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE contact (
  id                        uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id           uuid        NOT NULL REFERENCES organization (id),
  kind                      text        NOT NULL CHECK (kind IN ('company', 'person')),
  name                      text        NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  address_line1             text        CHECK (length(address_line1) BETWEEN 1 AND 200),
  address_line2             text        CHECK (length(address_line2) BETWEEN 1 AND 200),
  postal_code               text        CHECK (length(postal_code) BETWEEN 1 AND 20),
  city                      text        CHECK (length(city) BETWEEN 1 AND 100),
  country                   char(2)     CHECK (country ~ '^[A-Z]{2}$'),
  email                     text        CHECK (length(email) BETWEEN 1 AND 200),
  phone                     text        CHECK (length(phone) BETWEEN 1 AND 50),
  vat_id                    text        CHECK (length(vat_id) BETWEEN 1 AND 30),
  is_customer               boolean     NOT NULL DEFAULT true,
  is_supplier               boolean     NOT NULL DEFAULT false,
  default_payment_days      integer     CHECK (default_payment_days BETWEEN 0 AND 365),
  default_language          text        CHECK (default_language IN ('de-AT', 'en')),
  -- the recipient agreed to receive electronic invoices (REQUIREMENTS_AT 6.7); the date is when
  e_invoice_consent         boolean     NOT NULL DEFAULT false,
  e_invoice_consent_date    date,
  notes                     text        CHECK (length(notes) BETWEEN 1 AND 2000),
  archived_at               timestamptz,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  CHECK (e_invoice_consent_date IS NULL OR e_invoice_consent)
);
CREATE INDEX contact_by_name ON contact (organization_id, lower(name), id);

-- ---------------------------------------------------------------------------------------------------------------
-- number sequences
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE number_sequence (
  id              uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid        NOT NULL REFERENCES organization (id),
  scope           text        NOT NULL CHECK (scope IN ('estimate', 'invoice', 'deposit_invoice', 'final_invoice', 'credit_note', 'cancellation')),
  -- literal characters, {YYYY}, {YY} and exactly one {seq:N}
  pattern         text        NOT NULL CHECK (length(pattern) BETWEEN 3 AND 60 AND pattern ~ '\{seq:[1-9]\}'),
  next_value      bigint      NOT NULL DEFAULT 1 CHECK (next_value >= 1),
  reset           text        NOT NULL CHECK (reset IN ('never', 'yearly')),
  -- the year of the last number given out (for the yearly restart)
  last_year       integer,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, scope)
);

-- Formats a number the way packages/invoicing/src/numbering.ts does.
CREATE FUNCTION number_format(p_pattern text, p_value bigint, p_year integer) RETURNS text
LANGUAGE plpgsql IMMUTABLE AS
$$
DECLARE
  result text := p_pattern;
  width integer;
BEGIN
  result := replace(result, '{YYYY}', lpad(p_year::text, 4, '0'));
  result := replace(result, '{YY}', lpad((p_year % 100)::text, 2, '0'));
  width := substring(result FROM '\{seq:([1-9])\}')::integer;
  RETURN replace(result, '{seq:' || width::text || '}', lpad(p_value::text, width, '0'));
END
$$;

-- The one way a counter moves. Definer functions: the application role has no UPDATE on number_sequence.
CREATE FUNCTION number_sequence_ensure(p_scope text, p_pattern text, p_reset text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS
$$
BEGIN
  IF app_current_org() IS NULL THEN
    RAISE EXCEPTION 'marie:no_organization: app.organization_id is not set' USING ERRCODE = 'insufficient_privilege';
  END IF;
  INSERT INTO number_sequence (organization_id, scope, pattern, reset) VALUES (app_current_org(), p_scope, p_pattern, p_reset)
    ON CONFLICT (organization_id, scope) DO NOTHING;
END
$$;

CREATE FUNCTION number_sequence_set(p_scope text, p_pattern text, p_reset text, p_next bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS
$$
DECLARE
  seq number_sequence%ROWTYPE;
  highest bigint;
BEGIN
  IF app_current_org() IS NULL THEN
    RAISE EXCEPTION 'marie:no_organization: app.organization_id is not set' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO seq FROM number_sequence WHERE organization_id = app_current_org() AND scope = p_scope FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'marie:number_sequence_invalid: the sequence does not exist' USING ERRCODE = 'check_violation';
  END IF;
  -- Numbers are never reused: the next value must lie above every value already issued in the series (in the current year, for a yearly restart).
  SELECT max(d.sequence_value) INTO highest FROM document d
    WHERE d.organization_id = seq.organization_id AND d.number_sequence_id = seq.id
      AND (p_reset = 'never' OR d.sequence_year = seq.last_year);
  IF highest IS NOT NULL AND p_next <= highest THEN
    RAISE EXCEPTION 'marie:number_sequence_invalid: the next value must be above the last number issued (%)', highest USING ERRCODE = 'check_violation';
  END IF;
  UPDATE number_sequence SET pattern = p_pattern, reset = p_reset, next_value = p_next WHERE id = seq.id;
END
$$;

CREATE FUNCTION document_allocate_number(p_scope text, p_issue_date date)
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
  UPDATE number_sequence SET next_value = taken + 1, last_year = issue_year WHERE id = seq.id;
  RETURN QUERY SELECT seq.id, taken, issue_year, number_format(seq.pattern, taken, issue_year);
END
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- documents
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE document (
  id                       uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id          uuid        NOT NULL REFERENCES organization (id),
  type                     text        NOT NULL CHECK (type IN ('estimate', 'invoice', 'deposit_invoice', 'final_invoice', 'credit_note', 'cancellation')),
  status                   text        NOT NULL DEFAULT 'draft'
                           CHECK (status IN ('draft', 'issued', 'partly_paid', 'paid', 'cancelled', 'accepted', 'declined', 'expired')),
  number                   text        CHECK (length(number) BETWEEN 1 AND 60),
  number_sequence_id       uuid,
  sequence_value           bigint,
  sequence_year            integer,
  contact_id               uuid        NOT NULL,
  issue_date               date        NOT NULL,
  service_date_from        date        NOT NULL,
  service_date_to          date        NOT NULL,
  due_date                 date,
  currency                 char(3)     NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  language                 text        NOT NULL CHECK (language IN ('de-AT', 'en')),
  price_mode               text        NOT NULL CHECK (price_mode IN ('net', 'gross')),
  header_text              text        CHECK (length(header_text) BETWEEN 1 AND 2000),
  footer_text              text        CHECK (length(footer_text) BETWEEN 1 AND 2000),
  payment_terms            text        CHECK (length(payment_terms) BETWEEN 1 AND 500),
  net_total                bigint      NOT NULL,
  tax_total                bigint      NOT NULL,
  gross_total              bigint      NOT NULL CHECK (gross_total = net_total + tax_total),
  totals                   jsonb       NOT NULL CHECK (jsonb_typeof(totals) = 'object'),
  -- frozen at issue
  organization_snapshot    jsonb       CHECK (jsonb_typeof(organization_snapshot) = 'object'),
  contact_snapshot         jsonb       CHECK (jsonb_typeof(contact_snapshot) = 'object'),
  tax_profile_snapshot     jsonb       CHECK (jsonb_typeof(tax_profile_snapshot) = 'object'),
  legal_notes              jsonb       CHECK (jsonb_typeof(legal_notes) = 'array'),
  rendering                jsonb       CHECK (jsonb_typeof(rendering) = 'object'),
  acknowledged_warnings    jsonb       CHECK (jsonb_typeof(acknowledged_warnings) = 'array'),
  rendered_pdf_file_id     uuid,
  content_hash             char(64)    CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  issued_at                timestamptz,
  issued_by_actor_type     text,
  issued_by_actor_id       text,
  created_at               timestamptz NOT NULL DEFAULT now(),
  created_by_actor_type    text        NOT NULL DEFAULT app_actor_type(),
  created_by_actor_id      text        NOT NULL DEFAULT app_actor_id(),
  UNIQUE (organization_id, id),
  -- a number is unique per organization and sequence
  CONSTRAINT document_number_unique UNIQUE (organization_id, number_sequence_id, number),
  FOREIGN KEY (organization_id, contact_id) REFERENCES contact (organization_id, id),
  FOREIGN KEY (organization_id, number_sequence_id) REFERENCES number_sequence (organization_id, id),
  FOREIGN KEY (organization_id, rendered_pdf_file_id) REFERENCES file (organization_id, id),
  CHECK (service_date_to >= service_date_from),
  CONSTRAINT document_issue_fields CHECK (
    (status = 'draft'
       AND number IS NULL AND number_sequence_id IS NULL AND sequence_value IS NULL AND sequence_year IS NULL
       AND organization_snapshot IS NULL AND contact_snapshot IS NULL AND tax_profile_snapshot IS NULL AND legal_notes IS NULL
       AND rendering IS NULL AND acknowledged_warnings IS NULL AND rendered_pdf_file_id IS NULL AND content_hash IS NULL
       AND issued_at IS NULL AND issued_by_actor_type IS NULL AND issued_by_actor_id IS NULL)
    OR
    (status <> 'draft'
       AND number IS NOT NULL AND number_sequence_id IS NOT NULL AND sequence_value IS NOT NULL AND sequence_year IS NOT NULL
       AND organization_snapshot IS NOT NULL AND contact_snapshot IS NOT NULL AND tax_profile_snapshot IS NOT NULL AND legal_notes IS NOT NULL
       AND rendering IS NOT NULL AND acknowledged_warnings IS NOT NULL AND rendered_pdf_file_id IS NOT NULL AND content_hash IS NOT NULL
       AND issued_at IS NOT NULL AND issued_by_actor_type IS NOT NULL AND issued_by_actor_id IS NOT NULL)
  )
);
CREATE INDEX document_by_status ON document (organization_id, status, id);
CREATE INDEX document_by_contact ON document (organization_id, contact_id, id);
CREATE INDEX document_by_issue_date ON document (organization_id, issue_date, id);
-- a file belongs to one document
CREATE UNIQUE INDEX document_pdf_file_once ON document (organization_id, rendered_pdf_file_id) WHERE rendered_pdf_file_id IS NOT NULL;

CREATE TABLE document_line (
  id               uuid    PRIMARY KEY DEFAULT uuidv7(),
  organization_id  uuid    NOT NULL REFERENCES organization (id),
  document_id      uuid    NOT NULL,
  position         integer NOT NULL CHECK (position >= 1),
  description      text    NOT NULL CHECK (length(description) BETWEEN 1 AND 2000),
  -- thousandths; negative on a cancellation document, which mirrors the lines of the invoice
  quantity_milli   bigint  NOT NULL CHECK (quantity_milli <> 0),
  unit             text    NOT NULL CHECK (unit IN ('piece', 'hour', 'day', 'month', 'flat', 'km', 'set')),
  unit_price       bigint  NOT NULL CHECK (unit_price >= 0),
  discount_bp      integer CHECK (discount_bp BETWEEN 1 AND 10000),
  discount_amount  bigint,
  account_id       uuid    NOT NULL,
  tax_code         text    NOT NULL CHECK (length(tax_code) BETWEEN 1 AND 100),
  tax_rate_bp      integer NOT NULL CHECK (tax_rate_bp BETWEEN 0 AND 100000),
  unit_price_net   bigint  NOT NULL,
  discount_net     bigint  NOT NULL,
  net              bigint  NOT NULL,
  tax              bigint  NOT NULL,
  gross            bigint  NOT NULL CHECK (gross = net + tax),
  UNIQUE (organization_id, document_id, position),
  FOREIGN KEY (organization_id, document_id) REFERENCES document (organization_id, id),
  FOREIGN KEY (organization_id, account_id) REFERENCES account (organization_id, id),
  CHECK (discount_bp IS NULL OR discount_amount IS NULL)
);

CREATE TABLE document_link (
  id                  uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id     uuid        NOT NULL REFERENCES organization (id),
  from_document_id    uuid        NOT NULL,
  to_document_id      uuid        NOT NULL,
  relation            text        NOT NULL CHECK (relation IN ('converted_to', 'corrects', 'cancels', 'deposit_for', 'final_for')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, from_document_id, to_document_id, relation),
  FOREIGN KEY (organization_id, from_document_id) REFERENCES document (organization_id, id),
  FOREIGN KEY (organization_id, to_document_id) REFERENCES document (organization_id, id),
  CHECK (from_document_id <> to_document_id)
);
-- an invoice is cancelled once, a cancellation document cancels one invoice
CREATE UNIQUE INDEX document_link_cancelled_once ON document_link (organization_id, to_document_id) WHERE relation = 'cancels';
CREATE UNIQUE INDEX document_link_cancels_one ON document_link (organization_id, from_document_id) WHERE relation = 'cancels';

CREATE TABLE document_payment (
  id                uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id   uuid        NOT NULL REFERENCES organization (id),
  document_id       uuid        NOT NULL,
  journal_entry_id  uuid        NOT NULL,
  payment_date      date        NOT NULL,
  amount            bigint      NOT NULL CHECK (amount > 0),
  role              text        NOT NULL CHECK (role IN ('bank', 'cash')),
  -- follows the entry: draft while the entry is a draft, posted once it is posted, reversed after its reversal is posted
  state             text        NOT NULL DEFAULT 'draft' CHECK (state IN ('draft', 'posted', 'reversed')),
  -- what the payment takes of each line: [{position, net, tax, gross}]
  allocation        jsonb       NOT NULL CHECK (jsonb_typeof(allocation) = 'array'),
  created_at        timestamptz NOT NULL DEFAULT now(),
  created_by_actor_type text    NOT NULL DEFAULT app_actor_type(),
  created_by_actor_id   text    NOT NULL DEFAULT app_actor_id(),
  UNIQUE (organization_id, id),
  -- an entry belongs to at most one payment
  UNIQUE (organization_id, journal_entry_id),
  FOREIGN KEY (organization_id, document_id) REFERENCES document (organization_id, id),
  FOREIGN KEY (organization_id, journal_entry_id) REFERENCES journal_entry (organization_id, id)
);
CREATE INDEX document_payment_by_document ON document_payment (organization_id, document_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['organization_profile', 'contact', 'number_sequence', 'document', 'document_line', 'document_link', 'document_payment'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
  END LOOP;
END
$$;

-- journal_line.document_id has been a plain column since 0003. NOT VALID: rows that exist now are not checked (the only
-- way to write a document id before this migration was journal.draft.create with an id of the caller's choice), every
-- new or changed row is. Same organization through the composite key.
ALTER TABLE journal_line
  ADD CONSTRAINT journal_line_document_fk FOREIGN KEY (organization_id, document_id) REFERENCES document (organization_id, id) NOT VALID;
CREATE INDEX journal_line_by_document ON journal_line (organization_id, document_id) WHERE document_id IS NOT NULL;

-- The file access log now also names issued documents: exactly one of receipt and document.
ALTER TABLE file_access_log ALTER COLUMN receipt_id DROP NOT NULL;
ALTER TABLE file_access_log ADD COLUMN document_id uuid;
ALTER TABLE file_access_log
  ADD CONSTRAINT file_access_log_document_fk FOREIGN KEY (organization_id, document_id) REFERENCES document (organization_id, id);
ALTER TABLE file_access_log
  ADD CONSTRAINT file_access_log_one_owner CHECK (num_nonnulls(receipt_id, document_id) = 1);

-- ---------------------------------------------------------------------------------------------------------------
-- guards
-- ---------------------------------------------------------------------------------------------------------------

CREATE FUNCTION invoicing_reject_truncate() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  RAISE EXCEPTION 'marie:document_kept: % cannot be truncated', TG_TABLE_NAME USING ERRCODE = 'integrity_constraint_violation';
END
$$;
CREATE TRIGGER organization_profile_truncate BEFORE TRUNCATE ON organization_profile FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();
CREATE TRIGGER contact_truncate BEFORE TRUNCATE ON contact FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();
CREATE TRIGGER number_sequence_truncate BEFORE TRUNCATE ON number_sequence FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();
CREATE TRIGGER document_truncate BEFORE TRUNCATE ON document FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();
CREATE TRIGGER document_line_truncate BEFORE TRUNCATE ON document_line FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();
CREATE TRIGGER document_link_truncate BEFORE TRUNCATE ON document_link FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();
CREATE TRIGGER document_payment_truncate BEFORE TRUNCATE ON document_payment FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();

-- Profile versions never change; only the end of validity is set, once, when a newer one replaces it.
CREATE FUNCTION organization_profile_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'marie:document_kept: profile versions are never deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF OLD.superseded_at IS NOT NULL
     OR (to_jsonb(NEW) - 'superseded_at') IS DISTINCT FROM (to_jsonb(OLD) - 'superseded_at')
     OR NEW.superseded_at IS NULL THEN
    RAISE EXCEPTION 'marie:document_frozen: a profile version cannot be changed; set a new one'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER organization_profile_guard BEFORE UPDATE OR DELETE ON organization_profile
  FOR EACH ROW EXECUTE FUNCTION organization_profile_guard();

-- The status a document must have, given its posted payments. NULL for statuses payments do not decide.
CREATE FUNCTION document_expected_status(p_organization uuid, p_document uuid) RETURNS text
LANGUAGE plpgsql STABLE AS
$$
DECLARE
  gross bigint;
  paid bigint;
BEGIN
  SELECT d.gross_total INTO gross FROM document d WHERE d.organization_id = p_organization AND d.id = p_document;
  SELECT coalesce(sum(p.amount), 0) INTO paid FROM document_payment p
    WHERE p.organization_id = p_organization AND p.document_id = p_document AND p.state = 'posted';
  RETURN CASE WHEN paid = 0 THEN 'issued' WHEN paid >= gross THEN 'paid' ELSE 'partly_paid' END;
END
$$;

CREATE FUNCTION document_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  seq number_sequence%ROWTYPE;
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
  IF (NEW.id, NEW.organization_id, NEW.type, NEW.created_at, NEW.created_by_actor_type, NEW.created_by_actor_id)
     IS DISTINCT FROM (OLD.id, OLD.organization_id, OLD.type, OLD.created_at, OLD.created_by_actor_type, OLD.created_by_actor_id) THEN
    RAISE EXCEPTION 'marie:document_frozen: id, organization, type and origin of a document cannot change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  IF OLD.status = 'draft' THEN
    IF NEW.status = 'draft' THEN
      RETURN NEW;
    END IF;
    IF NEW.status <> 'issued' THEN
      RAISE EXCEPTION 'marie:document_transition: a draft can only be issued' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.type NOT IN ('invoice', 'cancellation') THEN
      RAISE EXCEPTION 'marie:document_transition: this document type cannot be issued yet' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    -- the number must be the one allocated in this transaction: the sequence row is locked by document_allocate_number
    SELECT * INTO seq FROM number_sequence WHERE organization_id = NEW.organization_id AND id = NEW.number_sequence_id FOR SHARE;
    IF NOT FOUND OR seq.scope <> NEW.type OR seq.last_year IS DISTINCT FROM NEW.sequence_year
       OR NEW.sequence_value <> seq.next_value - 1
       OR NEW.number IS DISTINCT FROM number_format(seq.pattern, NEW.sequence_value, NEW.sequence_year)
       OR NEW.sequence_year <> extract(year FROM NEW.issue_date)::integer THEN
      RAISE EXCEPTION 'marie:number_conflict: the number of an issued document must be the one just taken from its sequence'
        USING ERRCODE = 'integrity_constraint_violation';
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
CREATE TRIGGER document_guard BEFORE INSERT OR UPDATE OR DELETE ON document
  FOR EACH ROW EXECUTE FUNCTION document_guard();

-- Lines only while the document is a draft. The document row is locked FOR SHARE, so a line cannot slip in while the
-- document is being issued in another transaction.
CREATE FUNCTION document_line_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  parent document%ROWTYPE;
  parent_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.document_id ELSE NEW.document_id END;
  org_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.organization_id ELSE NEW.organization_id END;
BEGIN
  SELECT * INTO parent FROM document WHERE organization_id = org_id AND id = parent_id FOR SHARE;
  IF FOUND AND parent.status <> 'draft' THEN
    RAISE EXCEPTION 'marie:document_frozen: the lines of an issued document cannot be changed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
CREATE TRIGGER document_line_guard BEFORE INSERT OR UPDATE OR DELETE ON document_line
  FOR EACH ROW EXECUTE FUNCTION document_line_guard();

-- Links: written once. A cancellation link is only made between an issued cancellation and an issued, unpaid invoice,
-- and makes the invoice `cancelled` in the same statement.
CREATE FUNCTION document_link_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  source_doc document%ROWTYPE;
  target_doc document%ROWTYPE;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'marie:document_kept: links between documents are never changed or deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.relation <> 'cancels' THEN
    RAISE EXCEPTION 'marie:document_transition: only cancellation links are supported yet' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT * INTO source_doc FROM document WHERE organization_id = NEW.organization_id AND id = NEW.from_document_id;
  SELECT * INTO target_doc FROM document WHERE organization_id = NEW.organization_id AND id = NEW.to_document_id FOR UPDATE;
  IF source_doc.type IS DISTINCT FROM 'cancellation' OR source_doc.status IS DISTINCT FROM 'issued'
     OR target_doc.type IS DISTINCT FROM 'invoice' OR target_doc.status IS DISTINCT FROM 'issued' THEN
    RAISE EXCEPTION 'marie:document_transition: a cancellation document (issued) cancels an invoice that is issued and unpaid'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF EXISTS (SELECT FROM document_payment p WHERE p.organization_id = NEW.organization_id AND p.document_id = NEW.to_document_id AND p.state <> 'reversed') THEN
    RAISE EXCEPTION 'marie:has_payments: payments are recorded on the invoice; reverse them first' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER document_link_guard BEFORE INSERT OR UPDATE OR DELETE ON document_link
  FOR EACH ROW EXECUTE FUNCTION document_link_guard();

CREATE FUNCTION document_link_cancelled() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  UPDATE document SET status = 'cancelled' WHERE organization_id = NEW.organization_id AND id = NEW.to_document_id;
  RETURN NULL;
END
$$;
CREATE TRIGGER document_link_cancelled AFTER INSERT ON document_link
  FOR EACH ROW WHEN (NEW.relation = 'cancels') EXECUTE FUNCTION document_link_cancelled();

-- Payments.
CREATE FUNCTION document_payment_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  doc document%ROWTYPE;
  entry journal_entry%ROWTYPE;
  reserved bigint;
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
    -- serialises concurrent payments on one invoice
    SELECT * INTO doc FROM document WHERE organization_id = NEW.organization_id AND id = NEW.document_id FOR UPDATE;
    IF NOT FOUND OR doc.type <> 'invoice' OR doc.status NOT IN ('issued', 'partly_paid') THEN
      RAISE EXCEPTION 'marie:document_transition: a payment is recorded on an issued, unpaid or partly paid invoice' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    SELECT * INTO entry FROM journal_entry WHERE organization_id = NEW.organization_id AND id = NEW.journal_entry_id;
    IF NOT FOUND OR entry.status <> 'draft' OR entry.source_type <> 'document' OR entry.source_id IS DISTINCT FROM NEW.document_id THEN
      RAISE EXCEPTION 'marie:document_transition: a payment points at a draft entry that was made from its invoice' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    SELECT coalesce(sum(p.amount), 0) INTO reserved FROM document_payment p
      WHERE p.organization_id = NEW.organization_id AND p.document_id = NEW.document_id AND p.state <> 'reversed';
    IF reserved + NEW.amount > doc.gross_total THEN
      RAISE EXCEPTION 'marie:overpayment: the payments would exceed the total of the invoice (% of %)', reserved + NEW.amount, doc.gross_total
        USING ERRCODE = 'check_violation';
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
  ELSIF NEW.state IS DISTINCT FROM OLD.state THEN
    RAISE EXCEPTION 'marie:document_transition: a % payment cannot become %', OLD.state, NEW.state USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER document_payment_guard BEFORE INSERT OR UPDATE OR DELETE ON document_payment
  FOR EACH ROW EXECUTE FUNCTION document_payment_guard();

-- The invoice follows its payments: partly_paid and paid are derived from the POSTED ones.
CREATE FUNCTION document_payment_refresh() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  doc_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.document_id ELSE NEW.document_id END;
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
CREATE TRIGGER document_payment_refresh AFTER INSERT OR UPDATE OR DELETE ON document_payment
  FOR EACH ROW EXECUTE FUNCTION document_payment_refresh();

-- The payment follows its entry: posting counts it, a posted reversal retires it. Discarding a draft removes it.
CREATE FUNCTION journal_entry_document_posted() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF NEW.reverses_entry_id IS NOT NULL THEN
    UPDATE document_payment SET state = 'reversed'
      WHERE organization_id = NEW.organization_id AND journal_entry_id = NEW.reverses_entry_id AND state = 'posted';
  ELSE
    UPDATE document_payment SET state = 'posted'
      WHERE organization_id = NEW.organization_id AND journal_entry_id = NEW.id AND state = 'draft';
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER journal_entry_document_posted AFTER UPDATE ON journal_entry
  FOR EACH ROW WHEN (OLD.status = 'draft' AND NEW.status = 'posted')
  EXECUTE FUNCTION journal_entry_document_posted();

CREATE FUNCTION journal_entry_document_discarded() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  DELETE FROM document_payment WHERE organization_id = OLD.organization_id AND journal_entry_id = OLD.id AND state = 'draft';
  RETURN OLD;
END
$$;
CREATE TRIGGER journal_entry_document_discarded BEFORE DELETE ON journal_entry
  FOR EACH ROW WHEN (OLD.status = 'draft')
  EXECUTE FUNCTION journal_entry_document_discarded();

GRANT SELECT, INSERT, UPDATE ON organization_profile, contact TO marie_app;
GRANT SELECT ON number_sequence TO marie_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON document, document_line, document_payment TO marie_app;
GRANT SELECT, INSERT ON document_link TO marie_app;
