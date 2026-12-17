-- 0100 Acquisition cost of a vehicle (ADR-0038, section 8, "As built (2026-12-18)").
--
-- The cost limits of a vehicle with 0 g CO2/km (UStR Rz 1985) go by its acquisition cost, gross. The person may state it; null: not stated.
-- Cents of the base currency, a positive whole number. Nothing is booked from it.

ALTER TABLE vehicle ADD COLUMN acquisition_cost_gross bigint CHECK (acquisition_cost_gross IS NULL OR acquisition_cost_gross > 0);
COMMENT ON COLUMN vehicle.acquisition_cost_gross IS 'Acquisition cost including VAT in cents of the base currency; null: not stated. The country module decides what its limits mean.';
