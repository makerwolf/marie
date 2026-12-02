-- 0038 assets taken over (ADR-0028, slice 4; ADR-0027 section 4): an asset of the old system is entered with the remaining value on the
-- carry-over date. The columns carried_over_on and carried_over_value exist since 0035 (both set or both null).
--
-- Added here:
--   remaining_life_half_years  the remaining life the person typed (in half years), where MARIE's own derivation is not used; null = derived
--   import_candidate_key       the proposal of the import this asset was made from (asset.take_over_candidates); one living asset per key
--   receipt_line.imported_asset the old system marked the position as an asset (set by receipt.import, kept for the proposals)
--   asset_candidate_dismissal  a proposal the person dismissed (a low-value asset that was expensed at once)
-- A taken-over asset whose remaining value is 0 is a fully depreciated asset that is still used: it has no entry, is active and is listed.
-- The opening entry of the others is of source type 'opening' (not 'fixed_asset': that would count as a depreciation entry, 0036).

ALTER TABLE fixed_asset
  ADD COLUMN remaining_life_half_years integer CHECK (remaining_life_half_years BETWEEN 1 AND 400),
  ADD COLUMN import_candidate_key      text    CHECK (length(import_candidate_key) BETWEEN 1 AND 300),
  ADD CONSTRAINT fixed_asset_remaining_life_only_taken_over CHECK (remaining_life_half_years IS NULL OR carried_over_on IS NOT NULL),
  ADD CONSTRAINT fixed_asset_candidate_only_taken_over CHECK (import_candidate_key IS NULL OR carried_over_on IS NOT NULL),
  ADD CONSTRAINT fixed_asset_remaining_value_within_cost CHECK (carried_over_value IS NULL OR carried_over_value <= cost);

-- An asset has an entry, except a taken-over one without a remaining value (and a void one).
ALTER TABLE fixed_asset DROP CONSTRAINT fixed_asset_entry;
ALTER TABLE fixed_asset ADD CONSTRAINT fixed_asset_entry CHECK (state = 'void' OR journal_entry_id IS NOT NULL OR carried_over_value = 0);

CREATE UNIQUE INDEX fixed_asset_per_candidate ON fixed_asset (organization_id, import_candidate_key) WHERE state <> 'void' AND import_candidate_key IS NOT NULL;

ALTER TABLE receipt_line ADD COLUMN imported_asset boolean NOT NULL DEFAULT false;

CREATE TABLE asset_candidate_dismissal (
  organization_id       uuid        NOT NULL REFERENCES organization (id),
  candidate_key         text        NOT NULL CHECK (length(candidate_key) BETWEEN 1 AND 300),
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  created_by_actor_id   text        NOT NULL DEFAULT app_actor_id(),
  PRIMARY KEY (organization_id, candidate_key)
);
COMMENT ON TABLE asset_candidate_dismissal IS 'Proposals of the import for taken-over assets that a person dismissed (ADR-0028 slice 4). A row is removed again by the undo.';
ALTER TABLE asset_candidate_dismissal ENABLE ROW LEVEL SECURITY;
ALTER TABLE asset_candidate_dismissal FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON asset_candidate_dismissal USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
CREATE TRIGGER asset_candidate_dismissal_truncate BEFORE TRUNCATE ON asset_candidate_dismissal FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();
GRANT SELECT, INSERT, DELETE ON asset_candidate_dismissal TO marie_app;

-- The record stays write-once: the two new columns join the compared fields (the guard of 0037 otherwise unchanged). A voiding of an active
-- asset without an entry (a taken-over asset with the value 0) is the existing active -> void step.
CREATE OR REPLACE FUNCTION fixed_asset_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'marie:fixed_asset_kept: an asset of the register is never deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.state = 'void' THEN
      RAISE EXCEPTION 'marie:fixed_asset_transition: an asset starts as a draft or active' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.disposal_date IS NOT NULL THEN
      RAISE EXCEPTION 'marie:fixed_asset_transition: an asset starts without a disposal' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.organization_id, NEW.designation, NEW.asset_class, NEW.supplier_name, NEW.supplier_address, NEW.acquisition_date, NEW.in_service_date,
      NEW.cost, NEW.useful_life_years, NEW.method, NEW.receipt_id, NEW.receipt_line_position,
      NEW.carried_over_on, NEW.carried_over_value, NEW.remaining_life_half_years, NEW.import_candidate_key,
      NEW.created_at, NEW.created_by_actor_type, NEW.created_by_actor_id)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.designation, OLD.asset_class, OLD.supplier_name, OLD.supplier_address, OLD.acquisition_date, OLD.in_service_date,
      OLD.cost, OLD.useful_life_years, OLD.method, OLD.receipt_id, OLD.receipt_line_position,
      OLD.carried_over_on, OLD.carried_over_value, OLD.remaining_life_half_years, OLD.import_candidate_key,
      OLD.created_at, OLD.created_by_actor_type, OLD.created_by_actor_id) THEN
    RAISE EXCEPTION 'marie:fixed_asset_kept: the record of an asset cannot be changed; reverse the booking and book again'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.disposal_date, NEW.disposal_kind, NEW.disposal_proceeds, NEW.disposal_book_value, NEW.disposal_depreciation_entry_id, NEW.disposal_book_value_entry_id)
     IS DISTINCT FROM
     (OLD.disposal_date, OLD.disposal_kind, OLD.disposal_proceeds, OLD.disposal_book_value, OLD.disposal_depreciation_entry_id, OLD.disposal_book_value_entry_id) THEN
    IF OLD.disposal_date IS NULL THEN
      IF NEW.disposal_date IS NULL OR OLD.state <> 'active' OR NEW.state <> 'active' THEN
        RAISE EXCEPTION 'marie:fixed_asset_kept: only an active asset can be disposed of' USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    ELSIF NEW.disposal_date IS NOT NULL THEN
      RAISE EXCEPTION 'marie:fixed_asset_kept: a disposal is not changed; take it back and record it again' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    IF NOT ((OLD.state = 'draft' AND NEW.state IN ('active', 'void')) OR (OLD.state = 'active' AND NEW.state = 'void')) THEN
      RAISE EXCEPTION 'marie:fixed_asset_transition: a % asset cannot become %', OLD.state, NEW.state USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  ELSIF NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id THEN
    RAISE EXCEPTION 'marie:fixed_asset_transition: the entry of an asset changes only along with its state' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.journal_entry_id IS DISTINCT FROM OLD.journal_entry_id AND NOT (OLD.state = 'draft' AND NEW.state = 'void' AND NEW.journal_entry_id IS NULL) THEN
    RAISE EXCEPTION 'marie:fixed_asset_transition: the link to the entry is released only when the draft is discarded' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
