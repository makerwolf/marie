-- 0111 documents of closed imported years can be found (docs/adr/0067-documents-of-closed-years-can-be-found.md).
--
-- `archived_invoice`: an issued invoice of the old system that is no document of MARIE. It is a record to look up, not a document: no status, no
-- number series, no payments of its own. `archived_invoice_entry`: the journal entries of its payments. Both are append-only: what the old
-- system said is written once (a later run only adds missing entry links). Where it came from is in `external_reference`.

CREATE TABLE archived_invoice (
  id              uuid        NOT NULL DEFAULT uuidv7() PRIMARY KEY,
  organization_id uuid        NOT NULL REFERENCES organization (id),
  number          text        CHECK (number IS NULL OR char_length(number) BETWEEN 1 AND 100),
  -- the type of the old system, as it said it (RE, AR, TR, ER, SR, ...)
  source_type     text        NOT NULL CHECK (char_length(source_type) BETWEEN 1 AND 20),
  contact_id      uuid,
  customer_name   text        CHECK (customer_name IS NULL OR char_length(customer_name) BETWEEN 1 AND 300),
  buyer_address   text        CHECK (buyer_address IS NULL OR char_length(buyer_address) BETWEEN 1 AND 1000),
  issue_date      date        NOT NULL,
  service_from    date,
  service_to      date,
  due_date        date,
  currency        char(3)     CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$'),
  net_total       bigint,
  tax_total       bigint,
  gross_total     bigint,
  header_text     text        CHECK (header_text IS NULL OR char_length(header_text) BETWEEN 1 AND 2000),
  footer_text     text        CHECK (footer_text IS NULL OR char_length(footer_text) BETWEEN 1 AND 2000),
  -- array of {description, net, tax, rateBp}; net, tax and rateBp may be null
  lines           jsonb       NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(lines) = 'array'),
  file_id         uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by_actor_type text  NOT NULL DEFAULT app_actor_type(),
  created_by_actor_id   text  NOT NULL DEFAULT app_actor_id(),
  UNIQUE (organization_id, id),
  CONSTRAINT archived_invoice_contact_fk FOREIGN KEY (organization_id, contact_id) REFERENCES contact (organization_id, id),
  CONSTRAINT archived_invoice_file_fk FOREIGN KEY (organization_id, file_id) REFERENCES file (organization_id, id)
);
CREATE INDEX archived_invoice_by_date ON archived_invoice (organization_id, issue_date DESC, id DESC);
CREATE INDEX archived_invoice_by_file ON archived_invoice (organization_id, file_id) WHERE file_id IS NOT NULL;

CREATE TABLE archived_invoice_entry (
  organization_id     uuid        NOT NULL REFERENCES organization (id),
  archived_invoice_id uuid        NOT NULL,
  journal_entry_id    uuid        NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, archived_invoice_id, journal_entry_id),
  CONSTRAINT archived_invoice_entry_invoice_fk FOREIGN KEY (organization_id, archived_invoice_id) REFERENCES archived_invoice (organization_id, id),
  CONSTRAINT archived_invoice_entry_journal_fk FOREIGN KEY (organization_id, journal_entry_id) REFERENCES journal_entry (organization_id, id)
);
CREATE INDEX archived_invoice_entry_by_entry ON archived_invoice_entry (organization_id, journal_entry_id);

CREATE FUNCTION archived_invoice_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  RAISE EXCEPTION 'marie:import_kept: the invoice archive is never changed or deleted' USING ERRCODE = 'integrity_constraint_violation';
END
$$;
CREATE TRIGGER archived_invoice_guard BEFORE UPDATE OR DELETE ON archived_invoice FOR EACH ROW EXECUTE FUNCTION archived_invoice_guard();
CREATE TRIGGER archived_invoice_entry_guard BEFORE UPDATE OR DELETE ON archived_invoice_entry FOR EACH ROW EXECUTE FUNCTION archived_invoice_guard();
CREATE TRIGGER archived_invoice_truncate BEFORE TRUNCATE ON archived_invoice FOR EACH STATEMENT EXECUTE FUNCTION import_reject_truncate();
CREATE TRIGGER archived_invoice_entry_truncate BEFORE TRUNCATE ON archived_invoice_entry FOR EACH STATEMENT EXECUTE FUNCTION import_reject_truncate();

ALTER TABLE archived_invoice ENABLE ROW LEVEL SECURITY;
ALTER TABLE archived_invoice FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON archived_invoice USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
ALTER TABLE archived_invoice_entry ENABLE ROW LEVEL SECURITY;
ALTER TABLE archived_invoice_entry FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON archived_invoice_entry USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());

GRANT SELECT, INSERT ON archived_invoice TO marie_app;
GRANT SELECT, INSERT ON archived_invoice_entry TO marie_app;

-- An archived invoice is the target of an external reference.
ALTER TABLE external_reference DROP CONSTRAINT external_reference_target_type_check;
ALTER TABLE external_reference ADD CONSTRAINT external_reference_target_type_check
  CHECK (target_type IN ('account', 'receipt', 'journal_entry', 'bank_account', 'contact', 'document', 'item', 'receipt_series', 'archived_invoice'));

-- The file access log: an archived invoice owns its file too (exactly one owner of the five, except for the kind import_context).
ALTER TABLE file_access_log ADD COLUMN archived_invoice_id uuid;
ALTER TABLE file_access_log
  ADD CONSTRAINT file_access_log_archived_invoice_fk FOREIGN KEY (organization_id, archived_invoice_id) REFERENCES archived_invoice (organization_id, id);
ALTER TABLE file_access_log DROP CONSTRAINT file_access_log_one_owner;
ALTER TABLE file_access_log
  ADD CONSTRAINT file_access_log_one_owner CHECK (
    CASE WHEN kind = 'import_context'
      THEN file_id IS NULL AND num_nonnulls(receipt_id, document_id, bank_statement_id, receipt_series_id, archived_invoice_id) = 0
      ELSE file_id IS NOT NULL AND num_nonnulls(receipt_id, document_id, bank_statement_id, receipt_series_id, archived_invoice_id) = 1
    END
  );
