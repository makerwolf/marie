-- 0126 asset returned: an asset can leave the business because its purchase was undone (ADR-0028, disposal kind `returned`).
--
-- Only the list of kinds grows. The guards of 0037 and 0044 (write-once, entries of the disposal, the undo) hold for it as for a sale.

ALTER TABLE fixed_asset DROP CONSTRAINT fixed_asset_disposal_kind_check;
ALTER TABLE fixed_asset ADD CONSTRAINT fixed_asset_disposal_kind_check CHECK (disposal_kind IN ('sold', 'scrapped', 'returned', 'withdrawn'));
