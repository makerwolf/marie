-- 0013 invoice revisions: reopening issued invoices under a policy (ADR-0019, docs/spikes/0026-invoice-reopen-notes.md).
--
-- This amends rule 1 of ADR-0010 for issued INVOICES only: an issued invoice may be reopened and issued again, and every
-- version is kept. What stays exactly as 0011 made it: numbers are gapless and never change, a cancellation document and
-- the cancelled invoice are final, nothing issued is deleted, tenants are isolated, payments block everything.
--
-- Rules enforced here, not only in application code:
--   * the invoice policy (strict | until_released | with_warning) is a history of changes, never rewritten; without a row
--     an organization has `until_released`;
--   * every issue (the first and each re-issue) writes a revision row: the frozen content of that version with its PDF.
--     Revisions are write-once. The only change a revision ever gets is that it is marked superseded, once, when the
--     next revision is issued; its files stay;
--   * a reopen is an episode (document_reopen) that the database itself checks against the policy: not `strict`; not
--     `until_released` when the revision has left MARIE (computed from the file access log); a reason when a released
--     version is replaced under `with_warning`; never with a payment (posted or draft), never for a cancellation, never
--     for a cancelled invoice. The policy, the left-MARIE state and the reason are recorded on the episode by the trigger
--     (the caller cannot claim them);
--   * the document row has a status `reopened`: it keeps its number and its last issued snapshot, its header and lines
--     are editable again, nothing else moves. It leaves that state in exactly two ways: re-issue (a new file, a new
--     revision; the number is not taken from the sequence again) or restoring the revision unchanged (the content
--     must equal the revision's). A reopened document cannot be deleted, paid or cancelled;
--   * the file access log says how a file was read: view (inside the application), download, export, send or agent.

ALTER TABLE document DROP CONSTRAINT document_status_check;
ALTER TABLE document ADD CONSTRAINT document_status_check
  CHECK (status IN ('draft', 'issued', 'partly_paid', 'paid', 'cancelled', 'reopened', 'accepted', 'declined', 'expired'));

-- ---------------------------------------------------------------------------------------------------------------
-- how a file was read
-- ---------------------------------------------------------------------------------------------------------------

-- Existing rows are views (the column default fills them without touching the append-only rows); a read by an agent
-- counts as having left MARIE whatever the kind says (the function below looks at the actor too).
ALTER TABLE file_access_log ADD COLUMN kind text NOT NULL DEFAULT 'view'
  CHECK (kind IN ('view', 'download', 'agent', 'export', 'send'));
CREATE INDEX file_access_log_by_file ON file_access_log (organization_id, file_id, id);

-- When a file first left MARIE: downloaded or exported by a person, fetched by an agent, or sent. A view inside the
-- application does not count. No row: it has not left.
CREATE FUNCTION document_file_left(p_organization uuid, p_file uuid) RETURNS TABLE (left_at timestamptz, left_kind text)
LANGUAGE sql STABLE AS
$$
  SELECT l.occurred_at, CASE WHEN l.actor_type = 'agent' THEN 'agent' ELSE l.kind END
  FROM file_access_log l
  WHERE l.organization_id = p_organization AND l.file_id = p_file
    AND (l.kind IN ('download', 'agent', 'export', 'send') OR l.actor_type = 'agent')
  ORDER BY l.id
  LIMIT 1
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- the policy
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE invoice_policy_change (
  id                    uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id       uuid        NOT NULL REFERENCES organization (id),
  policy                text        NOT NULL CHECK (policy IN ('strict', 'until_released', 'with_warning')),
  previous_policy       text        NOT NULL CHECK (previous_policy IN ('strict', 'until_released', 'with_warning')),
  changed_at            timestamptz NOT NULL DEFAULT now(),
  changed_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  changed_by_actor_id   text        NOT NULL DEFAULT app_actor_id(),
  UNIQUE (organization_id, id)
);

CREATE FUNCTION invoice_policy_current() RETURNS text
LANGUAGE sql STABLE AS
$$
  SELECT coalesce((SELECT policy FROM invoice_policy_change WHERE organization_id = app_current_org() ORDER BY id DESC LIMIT 1), 'until_released')
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- revisions and reopen episodes
-- ---------------------------------------------------------------------------------------------------------------

-- The lines of a document as a canonical JSON array (without ids), for comparing and for the revision.
CREATE FUNCTION document_lines_json(p_organization uuid, p_document uuid) RETURNS jsonb
LANGUAGE sql STABLE AS
$$
  SELECT coalesce(jsonb_agg(to_jsonb(l) - 'id' - 'organization_id' - 'document_id' ORDER BY l.position), '[]'::jsonb)
  FROM document_line l WHERE l.organization_id = p_organization AND l.document_id = p_document
$$;

CREATE TABLE document_revision (
  id                       uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id          uuid        NOT NULL REFERENCES organization (id),
  document_id              uuid        NOT NULL,
  revision                 integer     NOT NULL CHECK (revision >= 1),
  number                   text        NOT NULL,
  contact_id               uuid        NOT NULL,
  issue_date               date        NOT NULL,
  service_date_from        date        NOT NULL,
  service_date_to          date        NOT NULL,
  due_date                 date,
  currency                 char(3)     NOT NULL,
  language                 text        NOT NULL,
  price_mode               text        NOT NULL,
  header_text              text,
  footer_text              text,
  payment_terms            text,
  net_total                bigint      NOT NULL,
  tax_total                bigint      NOT NULL,
  gross_total              bigint      NOT NULL,
  totals                   jsonb       NOT NULL,
  lines                    jsonb       NOT NULL CHECK (jsonb_typeof(lines) = 'array'),
  organization_snapshot    jsonb       NOT NULL,
  contact_snapshot         jsonb       NOT NULL,
  tax_profile_snapshot     jsonb       NOT NULL,
  legal_notes              jsonb       NOT NULL,
  rendering                jsonb       NOT NULL,
  acknowledged_warnings    jsonb       NOT NULL,
  rendered_pdf_file_id     uuid        NOT NULL,
  -- the e-invoice data is inside the PDF today; a separate structured file would be named here
  structured_file_id       uuid,
  content_hash             char(64)    NOT NULL CHECK (content_hash ~ '^[0-9a-f]{64}$'),
  issued_at                timestamptz NOT NULL,
  issued_by_actor_type     text        NOT NULL,
  issued_by_actor_id       text        NOT NULL,
  -- set once, when the next revision is issued
  superseded_at            timestamptz,
  superseded_by_actor_type text,
  superseded_by_actor_id   text,
  superseded_by_revision   integer,
  supersede_reason         text,
  supersede_policy         text        CHECK (supersede_policy IN ('strict', 'until_released', 'with_warning')),
  left_marie               boolean,
  left_marie_at            timestamptz,
  left_marie_kind          text,
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, document_id, revision),
  FOREIGN KEY (organization_id, document_id) REFERENCES document (organization_id, id),
  FOREIGN KEY (organization_id, rendered_pdf_file_id) REFERENCES file (organization_id, id),
  FOREIGN KEY (organization_id, structured_file_id) REFERENCES file (organization_id, id),
  CONSTRAINT document_revision_superseded_fields CHECK (
    (superseded_at IS NULL AND superseded_by_actor_type IS NULL AND superseded_by_actor_id IS NULL AND superseded_by_revision IS NULL
       AND supersede_policy IS NULL AND left_marie IS NULL)
    OR
    (superseded_at IS NOT NULL AND superseded_by_actor_type IS NOT NULL AND superseded_by_actor_id IS NOT NULL AND superseded_by_revision IS NOT NULL
       AND supersede_policy IS NOT NULL AND left_marie IS NOT NULL)
  )
);
-- a file belongs to one revision
CREATE UNIQUE INDEX document_revision_pdf_file_once ON document_revision (organization_id, rendered_pdf_file_id);

CREATE TABLE document_reopen (
  id                    uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id       uuid        NOT NULL REFERENCES organization (id),
  document_id           uuid        NOT NULL,
  -- the revision that was reopened
  revision              integer     NOT NULL,
  reopened_at           timestamptz NOT NULL DEFAULT now(),
  reopened_by_actor_type text       NOT NULL DEFAULT app_actor_type(),
  reopened_by_actor_id  text        NOT NULL DEFAULT app_actor_id(),
  reason                text        CHECK (length(reason) BETWEEN 1 AND 500),
  -- filled by the trigger from the policy in force and the access log
  policy                text        NOT NULL CHECK (policy IN ('strict', 'until_released', 'with_warning')),
  left_marie            boolean     NOT NULL,
  left_marie_at         timestamptz,
  left_marie_kind       text,
  state                 text        NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'cancelled', 'reissued')),
  closed_at             timestamptz,
  closed_by_actor_type  text,
  closed_by_actor_id    text,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, document_id, revision) REFERENCES document_revision (organization_id, document_id, revision),
  CHECK ((state = 'open') = (closed_at IS NULL))
);
-- a document is reopened once at a time
CREATE UNIQUE INDEX document_reopen_one_open ON document_reopen (organization_id, document_id) WHERE state = 'open';

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['invoice_policy_change', 'document_revision', 'document_reopen'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
  END LOOP;
END
$$;

-- Existing issued documents get revision 1: the content they were issued with. (RLS is switched off for the owner just
-- for this backfill, as 0003 did.)
ALTER TABLE document NO FORCE ROW LEVEL SECURITY;
ALTER TABLE document_line NO FORCE ROW LEVEL SECURITY;
ALTER TABLE document_revision NO FORCE ROW LEVEL SECURITY;
INSERT INTO document_revision (organization_id, document_id, revision, number, contact_id, issue_date, service_date_from, service_date_to, due_date, currency, language,
    price_mode, header_text, footer_text, payment_terms, net_total, tax_total, gross_total, totals, lines, organization_snapshot, contact_snapshot, tax_profile_snapshot,
    legal_notes, rendering, acknowledged_warnings, rendered_pdf_file_id, content_hash, issued_at, issued_by_actor_type, issued_by_actor_id)
  SELECT d.organization_id, d.id, 1, d.number, d.contact_id, d.issue_date, d.service_date_from, d.service_date_to, d.due_date, d.currency, d.language,
    d.price_mode, d.header_text, d.footer_text, d.payment_terms, d.net_total, d.tax_total, d.gross_total, d.totals, document_lines_json(d.organization_id, d.id),
    d.organization_snapshot, d.contact_snapshot, d.tax_profile_snapshot, d.legal_notes, d.rendering, d.acknowledged_warnings, d.rendered_pdf_file_id, d.content_hash,
    d.issued_at, d.issued_by_actor_type, d.issued_by_actor_id
  FROM document d WHERE d.status <> 'draft';
ALTER TABLE document FORCE ROW LEVEL SECURITY;
ALTER TABLE document_line FORCE ROW LEVEL SECURITY;
ALTER TABLE document_revision FORCE ROW LEVEL SECURITY;

-- ---------------------------------------------------------------------------------------------------------------
-- guards
-- ---------------------------------------------------------------------------------------------------------------

CREATE TRIGGER invoice_policy_change_truncate BEFORE TRUNCATE ON invoice_policy_change FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();
CREATE TRIGGER document_revision_truncate BEFORE TRUNCATE ON document_revision FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();
CREATE TRIGGER document_reopen_truncate BEFORE TRUNCATE ON document_reopen FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();

CREATE FUNCTION invoice_policy_change_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'marie:document_kept: the history of the invoice policy is never changed or deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.previous_policy <> invoice_policy_current() OR NEW.policy = NEW.previous_policy THEN
    RAISE EXCEPTION 'marie:document_transition: a policy change records the policy in force and a different new one' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER invoice_policy_change_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice_policy_change
  FOR EACH ROW EXECUTE FUNCTION invoice_policy_change_guard();

-- Revisions: written only by the issue trigger below; the one change they ever get is the supersession mark, once.
CREATE FUNCTION document_revision_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'marie:document_kept: revisions of a document are never deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    RETURN NEW;
  END IF;
  IF OLD.superseded_at IS NOT NULL OR NEW.superseded_at IS NULL
     OR (to_jsonb(NEW) - 'superseded_at' - 'superseded_by_actor_type' - 'superseded_by_actor_id' - 'superseded_by_revision' - 'supersede_reason'
         - 'supersede_policy' - 'left_marie' - 'left_marie_at' - 'left_marie_kind')
        IS DISTINCT FROM
        (to_jsonb(OLD) - 'superseded_at' - 'superseded_by_actor_type' - 'superseded_by_actor_id' - 'superseded_by_revision' - 'supersede_reason'
         - 'supersede_policy' - 'left_marie' - 'left_marie_at' - 'left_marie_kind') THEN
    RAISE EXCEPTION 'marie:document_frozen: a revision cannot be changed; it is only marked superseded, once' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER document_revision_guard BEFORE INSERT OR UPDATE OR DELETE ON document_revision
  FOR EACH ROW EXECUTE FUNCTION document_revision_guard();

-- A reopen episode: the database decides whether the policy allows it and records what it found.
CREATE FUNCTION document_reopen_guard() RETURNS trigger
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
  IF EXISTS (SELECT FROM document_payment p WHERE p.organization_id = NEW.organization_id AND p.document_id = NEW.document_id AND p.state <> 'reversed') THEN
    RAISE EXCEPTION 'marie:has_payments: payments are recorded on the invoice; reverse them first' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF doc.status <> 'issued' THEN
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
CREATE TRIGGER document_reopen_guard BEFORE INSERT OR UPDATE OR DELETE ON document_reopen
  FOR EACH ROW EXECUTE FUNCTION document_reopen_guard();

-- Lines may be written while the document is a draft or reopened.
CREATE OR REPLACE FUNCTION document_line_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  parent document%ROWTYPE;
  parent_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.document_id ELSE NEW.document_id END;
  org_id uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.organization_id ELSE NEW.organization_id END;
BEGIN
  SELECT * INTO parent FROM document WHERE organization_id = org_id AND id = parent_id FOR SHARE;
  IF FOUND AND parent.status NOT IN ('draft', 'reopened') THEN
    RAISE EXCEPTION 'marie:document_frozen: the lines of an issued document cannot be changed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;

-- The document guard of 0011 with the two new transitions: issued -> reopened, and reopened -> issued (re-issue with a new
-- file and a new revision, or restoring the revision unchanged).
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
    SELECT * INTO seq FROM number_sequence WHERE organization_id = NEW.organization_id AND id = NEW.number_sequence_id;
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

-- Every issue writes a revision; a re-issue also marks the revision it replaces and closes the episode; restoring closes
-- the episode without a new revision. Definer functions: the application role may not write revisions or close episodes.
CREATE FUNCTION document_issued_revision() RETURNS trigger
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
  SELECT coalesce(max(revision), 0) + 1 INTO next_revision FROM document_revision WHERE organization_id = NEW.organization_id AND document_id = NEW.id;
  INSERT INTO document_revision (organization_id, document_id, revision, number, contact_id, issue_date, service_date_from, service_date_to, due_date, currency, language,
      price_mode, header_text, footer_text, payment_terms, net_total, tax_total, gross_total, totals, lines, organization_snapshot, contact_snapshot, tax_profile_snapshot,
      legal_notes, rendering, acknowledged_warnings, rendered_pdf_file_id, content_hash, issued_at, issued_by_actor_type, issued_by_actor_id)
    VALUES (NEW.organization_id, NEW.id, next_revision, NEW.number, NEW.contact_id, NEW.issue_date, NEW.service_date_from, NEW.service_date_to, NEW.due_date, NEW.currency, NEW.language,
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
CREATE TRIGGER document_issued_revision AFTER UPDATE ON document
  FOR EACH ROW WHEN (OLD.status IN ('draft', 'reopened') AND NEW.status = 'issued')
  EXECUTE FUNCTION document_issued_revision();

GRANT SELECT ON document_revision TO marie_app;
GRANT SELECT, INSERT ON document_reopen, invoice_policy_change TO marie_app;
