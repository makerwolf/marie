-- 0114 the asset register of the old system (ADR-0028 slice 4): what it said about a proposal of asset.take_over_candidates.
--
-- `asset_candidate_detail`: at most one row per proposal key (`<source system>:<voucher id>:<position>`), written by the import and replaced by a later export.
-- It only prefills the form that takes an asset over: nothing is booked from it and the frozen receipt lines stay as they are.

CREATE TABLE asset_candidate_detail (
  organization_id       uuid        NOT NULL REFERENCES organization (id),
  candidate_key         text        NOT NULL CHECK (length(candidate_key) BETWEEN 1 AND 300),
  designation           text        CHECK (length(designation) BETWEEN 1 AND 200),
  asset_number          text        CHECK (length(asset_number) BETWEEN 1 AND 100),
  acquisition_date      date,
  cost                  bigint      CHECK (cost >= 0),
  useful_life_years     integer     CHECK (useful_life_years BETWEEN 0 AND 100),
  sale_date             date,
  remaining_value       bigint      CHECK (remaining_value >= 0),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  updated_by_actor_id   text        NOT NULL DEFAULT app_actor_id(),
  PRIMARY KEY (organization_id, candidate_key)
);
COMMENT ON TABLE asset_candidate_detail IS 'What the asset register of the old system said about a proposal of a taken-over asset (ADR-0028 slice 4). Prefills the form only.';

ALTER TABLE asset_candidate_detail ENABLE ROW LEVEL SECURITY;
ALTER TABLE asset_candidate_detail FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON asset_candidate_detail USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
CREATE TRIGGER asset_candidate_detail_truncate BEFORE TRUNCATE ON asset_candidate_detail FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();

GRANT SELECT, INSERT, UPDATE ON asset_candidate_detail TO marie_app;
