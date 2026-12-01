-- 0036 asset depreciation (ADR-0028, slice 2): the cost entry of an asset cannot be reversed while a depreciation entry of that asset
-- is in force.
--
-- A depreciation entry is a posted entry with source_type 'fixed_asset' and source_id = the asset, not a reversal itself, that no posted
-- reversal points at. Reversing the cost entry (journal.reverse, the receipt booking taken back, a bank match undone) would void the asset
-- while its depreciation still stood on the books; the depreciation is reversed first. The check sits in the trigger that already
-- follows the entry (0035), so every path that reverses is covered the same way.
CREATE OR REPLACE FUNCTION journal_entry_asset_posted() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF NEW.reverses_entry_id IS NOT NULL THEN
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

-- Finding the depreciation of an asset (the register, the overview, the guard above).
CREATE INDEX journal_entry_by_fixed_asset ON journal_entry (organization_id, source_id) WHERE source_type = 'fixed_asset';
