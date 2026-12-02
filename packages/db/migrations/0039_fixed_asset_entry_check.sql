-- 0039 repairs the check `fixed_asset_entry` of 0038. Its third arm, `carried_over_value = 0`, is NULL for an asset that was not taken
-- over, and a CHECK passes on NULL: an active asset of a receipt without an entry was accepted. The arm now counts only when it is true.
ALTER TABLE fixed_asset DROP CONSTRAINT fixed_asset_entry;
ALTER TABLE fixed_asset ADD CONSTRAINT fixed_asset_entry CHECK (state = 'void' OR journal_entry_id IS NOT NULL OR COALESCE(carried_over_value = 0, false));
