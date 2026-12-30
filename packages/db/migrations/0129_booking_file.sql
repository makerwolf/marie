-- 0129 Booking files for a tax advisor's program (ADR-0080): the chart of accounts the advisor's office uploaded, the assignment of the organization's accounts
-- to its numbers, and the downloads that were made.
--
-- One chart per organization. The uploaded file is not kept, only numbers and names. An assignment has no foreign key to the chart on purpose: a new upload
-- replaces the chart, and an assignment whose number is gone shows as open instead of vanishing. Nothing here is part of the books.

CREATE TABLE advisor_chart (
  organization_id        uuid        PRIMARY KEY REFERENCES organization (id),
  program                text        NOT NULL CHECK (program ~ '^[a-z][a-z0-9_]{0,30}$'),
  file_name              text        CHECK (file_name IS NULL OR char_length(file_name) BETWEEN 1 AND 255),
  uploaded_at            timestamptz NOT NULL DEFAULT now(),
  uploaded_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  uploaded_by_actor_id   text        NOT NULL DEFAULT app_actor_id()
);
COMMENT ON TABLE advisor_chart IS 'The chart of accounts of the tax advisor''s office, as uploaded (ADR-0080). Replaced as a whole by the next upload.';

CREATE TABLE advisor_chart_account (
  organization_id uuid    NOT NULL REFERENCES advisor_chart (organization_id) ON DELETE CASCADE,
  number          integer NOT NULL CHECK (number BETWEEN 1 AND 999999999),
  name            text    NOT NULL CHECK (btrim(name) <> '' AND char_length(name) <= 200),
  PRIMARY KEY (organization_id, number)
);
COMMENT ON TABLE advisor_chart_account IS 'The accounts of the uploaded chart: number and name.';

CREATE TABLE advisor_account_assignment (
  id                    uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id       uuid        NOT NULL REFERENCES organization (id),
  account_id            uuid        NOT NULL,
  -- null: for the account in general; otherwise only for lines with this tax code, which goes first
  tax_code              text        CHECK (tax_code IS NULL OR char_length(tax_code) BETWEEN 1 AND 100),
  number                integer     NOT NULL CHECK (number BETWEEN 1 AND 999999999),
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  created_by_actor_id   text        NOT NULL DEFAULT app_actor_id(),
  FOREIGN KEY (organization_id, account_id) REFERENCES account (organization_id, id),
  UNIQUE NULLS NOT DISTINCT (organization_id, account_id, tax_code)
);
COMMENT ON TABLE advisor_account_assignment IS 'Which number of the advisor''s chart stands for an account of the organization, in general or for one tax code (ADR-0080).';

CREATE TABLE booking_file_run (
  id                    uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id       uuid        NOT NULL REFERENCES organization (id),
  period_from           date        NOT NULL,
  period_to             date        NOT NULL,
  with_assets           boolean     NOT NULL,
  -- the highest entry number of the journal when the file was made: an entry dated in the period with a higher number was not in it
  last_entry_number     bigint      NOT NULL CHECK (last_entry_number >= 0),
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  created_by_actor_id   text        NOT NULL DEFAULT app_actor_id(),
  CHECK (period_to >= period_from)
);
CREATE INDEX booking_file_run_organization ON booking_file_run (organization_id, created_at DESC);
COMMENT ON TABLE booking_file_run IS 'A downloaded booking file: its period and how far the journal went (ADR-0080). Tells which entries an earlier file already held.';

ALTER TABLE advisor_chart ENABLE ROW LEVEL SECURITY;
ALTER TABLE advisor_chart FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON advisor_chart USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
CREATE TRIGGER advisor_chart_truncate BEFORE TRUNCATE ON advisor_chart FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();
GRANT SELECT, INSERT, UPDATE, DELETE ON advisor_chart TO marie_app;

ALTER TABLE advisor_chart_account ENABLE ROW LEVEL SECURITY;
ALTER TABLE advisor_chart_account FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON advisor_chart_account USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
CREATE TRIGGER advisor_chart_account_truncate BEFORE TRUNCATE ON advisor_chart_account FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();
GRANT SELECT, INSERT, DELETE ON advisor_chart_account TO marie_app;

ALTER TABLE advisor_account_assignment ENABLE ROW LEVEL SECURITY;
ALTER TABLE advisor_account_assignment FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON advisor_account_assignment USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
CREATE TRIGGER advisor_account_assignment_truncate BEFORE TRUNCATE ON advisor_account_assignment FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();
GRANT SELECT, INSERT, DELETE ON advisor_account_assignment TO marie_app;

ALTER TABLE booking_file_run ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking_file_run FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON booking_file_run USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
CREATE TRIGGER booking_file_run_truncate BEFORE TRUNCATE ON booking_file_run FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();
GRANT SELECT, INSERT ON booking_file_run TO marie_app;
