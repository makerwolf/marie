-- 0037 asset disposal (ADR-0028, slice 3): the disposal of an asset is recorded on its row, once, and taken back by the undo.
--
-- The columns for date, kind and proceeds exist since 0035 and are write-once there. Slice 3 sets them from null in one step (asset.dispose)
-- and clears them in one step (asset.undo_disposal); a disposal that stands is never changed in place. Added here: the book value at the
-- disposal and the two entries the disposal posted (the depreciation of the disposal year, absent when none was due; the entry on the
-- expense category of E 1a line 9210, absent when the book value was nil). The register shows them; the depreciation queries leave the
-- second one out (it is no depreciation) and the guard below keeps a person from reversing either of them with journal.reverse.
ALTER TABLE fixed_asset
  ADD COLUMN disposal_book_value            bigint CHECK (disposal_book_value >= 0),
  ADD COLUMN disposal_depreciation_entry_id uuid,
  ADD COLUMN disposal_book_value_entry_id   uuid,
  ADD FOREIGN KEY (organization_id, disposal_depreciation_entry_id) REFERENCES journal_entry (organization_id, id),
  ADD FOREIGN KEY (organization_id, disposal_book_value_entry_id) REFERENCES journal_entry (organization_id, id),
  ADD CONSTRAINT fixed_asset_disposal_book_value CHECK ((disposal_date IS NULL) = (disposal_book_value IS NULL)),
  ADD CONSTRAINT fixed_asset_disposal_entries CHECK (disposal_date IS NOT NULL OR (disposal_depreciation_entry_id IS NULL AND disposal_book_value_entry_id IS NULL));

-- The record stays write-once, the disposal fields move as a group: null -> set only while the asset is active, set -> null (the undo);
-- a set disposal is not changed to another one.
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
      NEW.carried_over_on, NEW.carried_over_value,
      NEW.created_at, NEW.created_by_actor_type, NEW.created_by_actor_id)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.designation, OLD.asset_class, OLD.supplier_name, OLD.supplier_address, OLD.acquisition_date, OLD.in_service_date,
      OLD.cost, OLD.useful_life_years, OLD.method, OLD.receipt_id, OLD.receipt_line_position,
      OLD.carried_over_on, OLD.carried_over_value,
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

-- Reversing an entry: (1) the cost entry of an asset whose depreciation is in force, or that is disposed of, stays (0036, extended);
-- (2) an entry the disposal of an asset posted is reversed only by asset.undo_disposal, which clears the disposal first.
CREATE OR REPLACE FUNCTION journal_entry_asset_posted() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF NEW.reverses_entry_id IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM fixed_asset a
       WHERE a.organization_id = NEW.organization_id AND a.disposal_date IS NOT NULL
         AND NEW.reverses_entry_id IN (a.disposal_depreciation_entry_id, a.disposal_book_value_entry_id)
    ) THEN
      RAISE EXCEPTION 'marie:asset_disposed: the entry belongs to the disposal of an asset; take the disposal back (asset.undo_disposal) instead'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF EXISTS (
      SELECT 1
        FROM fixed_asset a
        JOIN journal_entry d ON d.organization_id = a.organization_id AND d.source_type = 'fixed_asset' AND d.source_id = a.id
                            AND d.status = 'posted' AND d.reverses_entry_id IS NULL
       WHERE a.organization_id = NEW.organization_id AND a.journal_entry_id = NEW.reverses_entry_id AND a.state = 'active'
         AND NOT EXISTS (SELECT 1 FROM journal_entry r WHERE r.organization_id = d.organization_id AND r.reverses_entry_id = d.id AND r.status = 'posted')
    ) THEN
      RAISE EXCEPTION 'marie:asset_has_depreciation: the entry holds the cost of an asset whose depreciation is posted; reverse the depreciation first'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    UPDATE fixed_asset SET state = 'void'
      WHERE organization_id = NEW.organization_id AND journal_entry_id = NEW.reverses_entry_id AND state IN ('draft', 'active');
  ELSE
    UPDATE fixed_asset SET state = 'active'
      WHERE organization_id = NEW.organization_id AND journal_entry_id = NEW.id AND state = 'draft';
  END IF;
  RETURN NULL;
END
$$;
