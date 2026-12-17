-- 0098 extraction runs by rules (ADR-0060 slice 2): the rules that read the text layer of a PDF store a run like a model does.
--
-- A run of the method `rules` has no syntax, no container, no provider, no model and no digest; its `pipeline_version` is the version of the rules
-- (`text-rules-N`), and outcome and duration are given as for a model run. Its values live in `extraction_field`, as for a model. The run is never
-- `failed` in practice (a reading that found nothing stores no run), but the shape allows the same three outcomes as for a model.
ALTER TABLE extraction_run DROP CONSTRAINT extraction_run_method_check;
ALTER TABLE extraction_run ADD CONSTRAINT extraction_run_method_check CHECK (method IN ('structured', 'model', 'rules'));
ALTER TABLE extraction_run DROP CONSTRAINT extraction_run_shape;
ALTER TABLE extraction_run ADD CONSTRAINT extraction_run_shape CHECK (
  (method = 'structured' AND syntax IS NOT NULL AND container IS NOT NULL
    AND outcome IS NULL AND provider IS NULL AND model IS NULL AND model_digest IS NULL AND pipeline_version IS NULL AND duration_ms IS NULL)
  OR
  (method = 'model' AND syntax IS NULL AND specification IS NULL AND container IS NULL
    AND outcome IS NOT NULL AND provider IS NOT NULL AND model IS NOT NULL AND pipeline_version IS NOT NULL AND duration_ms IS NOT NULL)
  OR
  (method = 'rules' AND syntax IS NULL AND specification IS NULL AND container IS NULL
    AND outcome IS NOT NULL AND provider IS NULL AND model IS NULL AND model_digest IS NULL AND pipeline_version IS NOT NULL AND duration_ms IS NOT NULL)
);
COMMENT ON COLUMN extraction_run.pipeline_version IS 'Model runs: the version string of the extractor (prompt, schema, post-processing). Rules runs: the version of the rules.';
