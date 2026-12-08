-- ADR-0041: a foreign-currency receipt of an import may be booked with the rate the old system used; its source is `import`.
-- The table fx_rate keeps its sources (ecb, manual): an imported rate is no rate of a day and is stored on the receipt only.
ALTER TABLE receipt DROP CONSTRAINT receipt_fx_vat_rate_source_check;
ALTER TABLE receipt ADD CONSTRAINT receipt_fx_vat_rate_source_check CHECK (fx_vat_rate_source IN ('ecb', 'manual', 'import'));
