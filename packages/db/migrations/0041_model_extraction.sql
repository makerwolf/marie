-- 0041 model extraction (ADR-0030): a local model reads the document of a receipt; the run and the values it proposed are kept.
--
-- A run of the method `model` has no syntax and no container, but a provider, a model, the version of the extractor, the time it took
-- and an outcome: `applied` (its values went into the receipt), `not_applied` (the receipt had been changed meanwhile and was left
-- alone) or `failed` (no values; the problem says why, by code, never by the text of an error of the provider). `result` is `{}` for
-- such a run: the values live in `extraction_field`, one row per proposed value, with the rule value (not a probability) the extractor
-- computed and the codes behind it. The rows are the material to calibrate later: what was proposed, with which signals, against what a
-- person booked. Both tables are written once and kept.
ALTER TABLE extraction_run DROP CONSTRAINT extraction_run_method_check;
ALTER TABLE extraction_run ADD CONSTRAINT extraction_run_method_check CHECK (method IN ('structured', 'model'));
ALTER TABLE extraction_run ALTER COLUMN syntax DROP NOT NULL;
ALTER TABLE extraction_run ALTER COLUMN container DROP NOT NULL;
ALTER TABLE extraction_run
  ADD COLUMN outcome          text    CHECK (outcome IN ('applied', 'not_applied', 'failed')),
  ADD COLUMN provider         text    CHECK (length(provider) BETWEEN 1 AND 50),
  ADD COLUMN model            text    CHECK (length(model) BETWEEN 1 AND 200),
  ADD COLUMN model_digest     text    CHECK (length(model_digest) BETWEEN 1 AND 200),
  ADD COLUMN pipeline_version text    CHECK (length(pipeline_version) BETWEEN 1 AND 100),
  ADD COLUMN duration_ms      integer CHECK (duration_ms >= 0);
ALTER TABLE extraction_run ADD CONSTRAINT extraction_run_shape CHECK (
  (method = 'structured' AND syntax IS NOT NULL AND container IS NOT NULL
    AND outcome IS NULL AND provider IS NULL AND model IS NULL AND model_digest IS NULL AND pipeline_version IS NULL AND duration_ms IS NULL)
  OR
  (method = 'model' AND syntax IS NULL AND specification IS NULL AND container IS NULL
    AND outcome IS NOT NULL AND provider IS NOT NULL AND model IS NOT NULL AND pipeline_version IS NOT NULL AND duration_ms IS NOT NULL)
);
COMMENT ON COLUMN extraction_run.outcome IS 'Model runs: applied (values went into the receipt), not_applied (receipt changed meanwhile, left alone) or failed (no values).';
COMMENT ON COLUMN extraction_run.pipeline_version IS 'Model runs: the version string of the extractor (prompt, schema, post-processing).';

CREATE TABLE extraction_field (
  id              uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid        NOT NULL REFERENCES organization (id),
  run_id          uuid        NOT NULL,
  name            text        NOT NULL CHECK (name IN (
    'kind', 'supplierName', 'supplierVatId', 'documentNumber', 'issueDate', 'servicePeriod', 'dueDate', 'currency',
    'netTotal', 'taxTotal', 'grossTotal', 'iban', 'paymentReference', 'lines')),
  value           jsonb       NOT NULL,
  confidence      double precision CHECK (confidence BETWEEN 0 AND 1),
  reasons         text[]      NOT NULL DEFAULT '{}'
    CHECK (array_to_string(reasons, ',') ~ '^([a-z][a-z0-9_]{0,39}(,[a-z][a-z0-9_]{0,39}){0,15})?$'),
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by_actor_type text  NOT NULL DEFAULT app_actor_type(),
  created_by_actor_id   text  NOT NULL DEFAULT app_actor_id(),
  UNIQUE (organization_id, run_id, name),
  FOREIGN KEY (organization_id, run_id) REFERENCES extraction_run (organization_id, id)
);
COMMENT ON TABLE extraction_field IS 'One value a model run proposed for a field of the receipt (ADR-0030): the value as proposed, the rule value (not a probability) and the codes behind it. Written once, kept; the value is document content and is not part of any command output.';
CREATE INDEX extraction_field_by_run ON extraction_field (organization_id, run_id);

ALTER TABLE extraction_field ENABLE ROW LEVEL SECURITY;
ALTER TABLE extraction_field FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON extraction_field USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
CREATE TRIGGER extraction_field_truncate BEFORE TRUNCATE ON extraction_field FOR EACH STATEMENT EXECUTE FUNCTION receipt_reject_truncate();

CREATE FUNCTION extraction_field_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'marie:extraction_field_kept: a proposed value is never changed or deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER extraction_field_guard BEFORE INSERT OR UPDATE OR DELETE ON extraction_field
  FOR EACH ROW EXECUTE FUNCTION extraction_field_guard();

GRANT SELECT, INSERT ON extraction_field TO marie_app;
