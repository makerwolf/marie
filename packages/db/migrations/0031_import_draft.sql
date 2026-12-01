-- 0031 import draft: what a person has chosen for an import before the run, and the decisions about documents that fall out
-- (ADR-0024, sections 1 and 5; docs/spikes/0017-import-sevdesk-notes.md, "Documents that fall out").
--
-- Rules enforced here, not only in application code:
--   * an organization has at most one draft per source system; it is a working copy, not a record: it may be changed and its decisions
--     replaced or taken back until a run starts (the run itself keeps what it needs in `import_run`, which is never changed);
--   * the draft names the export by a directory name only (never a path), and the manifest hash it was made for;
--   * `closed_through_chosen` tells "nobody has chosen yet" (false) from "no year is closed" (true with no year); a year implies chosen;
--   * the mappings are JSON objects whose shape the import module checks; `version` counts every change of the draft or of its decisions,
--     so a screen can tell that what it shows is out of date;
--   * a decision names one document of the source (kind and id), the reason code it fell out for and what the person chose; there is at
--     most one decision per document, and it dies with its draft's organization like every row (no cascade: drafts are not deleted).

CREATE TABLE import_draft (
  id                       uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id          uuid        NOT NULL REFERENCES organization (id),
  source_system            text        NOT NULL CHECK (source_system ~ '^[a-z][a-z0-9_]{0,39}$'),
  -- a directory name below the import folder, never a path
  export_name              text        CHECK (export_name ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$'),
  manifest_sha256          text        CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  cutover_date             date,
  closed_through_year      integer     CHECK (closed_through_year BETWEEN 2000 AND 2100),
  closed_through_chosen    boolean     NOT NULL DEFAULT false,
  assume_base_currency     boolean     NOT NULL DEFAULT false,
  bank_mapping             jsonb       CHECK (jsonb_typeof(bank_mapping) = 'object'),
  account_mapping          jsonb       CHECK (jsonb_typeof(account_mapping) = 'object'),
  invoice_mapping          jsonb       CHECK (jsonb_typeof(invoice_mapping) = 'object'),
  version                  integer     NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  updated_by_actor_type    text        NOT NULL DEFAULT app_actor_type(),
  updated_by_actor_id      text        NOT NULL DEFAULT app_actor_id(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, source_system),
  CONSTRAINT import_draft_year_is_chosen CHECK (closed_through_year IS NULL OR closed_through_chosen)
);

CREATE TABLE import_decision (
  id                       uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id          uuid        NOT NULL REFERENCES organization (id),
  draft_id                 uuid        NOT NULL,
  source_kind              text        NOT NULL CHECK (source_kind IN ('voucher', 'invoice')),
  source_id                text        NOT NULL CHECK (length(source_id) BETWEEN 1 AND 200),
  -- the reason code the document fell out for (a code, never a value of the source)
  reason                   text        NOT NULL CHECK (reason ~ '^[a-z][a-z0-9_]{0,79}$'),
  choice                   text        NOT NULL CHECK (choice IN ('leave_out', 'as_receipt_for_review')),
  decided_by_actor_type    text        NOT NULL DEFAULT app_actor_type(),
  decided_by_actor_id      text        NOT NULL DEFAULT app_actor_id(),
  decided_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  CONSTRAINT import_decision_document_key UNIQUE (organization_id, draft_id, source_kind, source_id),
  FOREIGN KEY (organization_id, draft_id) REFERENCES import_draft (organization_id, id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['import_draft', 'import_decision'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
  END LOOP;
END
$$;

-- A draft is never deleted (a new import starts from the same row); a decision can be taken back.
GRANT SELECT, INSERT, UPDATE ON import_draft TO marie_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON import_decision TO marie_app;
