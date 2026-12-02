-- 0040 extraction runs (DATA_MODEL 6, ADR-0013, ADR-0029): what a reader found in the file of a receipt.
--
-- One row per run. Rows are written once and kept: never changed, never deleted. `result` is the whole parsed document (the
-- items and addresses of the e-invoice are document content: no command output carries it); `problems` is the list of what the
-- reader doubted, `[{code, message}]`. Only the method `structured` exists so far: no provider, no model.
CREATE TABLE extraction_run (
  id              uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid        NOT NULL REFERENCES organization (id),
  receipt_id      uuid        NOT NULL,
  file_id         uuid        NOT NULL,
  method          text        NOT NULL CHECK (method IN ('structured')),
  syntax          text        NOT NULL CHECK (syntax IN ('cii', 'ubl', 'ebinterface')),
  specification   text        CHECK (length(specification) BETWEEN 1 AND 300),
  container       text        NOT NULL CHECK (container IN ('xml', 'pdf')),
  result          jsonb       NOT NULL CHECK (jsonb_typeof(result) = 'object'),
  problems        jsonb       NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(problems) = 'array'),
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by_actor_type text  NOT NULL DEFAULT app_actor_type(),
  created_by_actor_id   text  NOT NULL DEFAULT app_actor_id(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, receipt_id) REFERENCES receipt (organization_id, id),
  FOREIGN KEY (organization_id, file_id) REFERENCES file (organization_id, id)
);
COMMENT ON TABLE extraction_run IS 'What a reader found in the file of a receipt (ADR-0029): written once, kept; the result is document content and is not part of any command output.';
CREATE INDEX extraction_run_by_receipt ON extraction_run (organization_id, receipt_id, id);

ALTER TABLE extraction_run ENABLE ROW LEVEL SECURITY;
ALTER TABLE extraction_run FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON extraction_run USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
CREATE TRIGGER extraction_run_truncate BEFORE TRUNCATE ON extraction_run FOR EACH STATEMENT EXECUTE FUNCTION receipt_reject_truncate();

CREATE FUNCTION extraction_run_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'marie:extraction_run_kept: an extraction run is never changed or deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER extraction_run_guard BEFORE INSERT OR UPDATE OR DELETE ON extraction_run
  FOR EACH ROW EXECUTE FUNCTION extraction_run_guard();

GRANT SELECT, INSERT ON extraction_run TO marie_app;
