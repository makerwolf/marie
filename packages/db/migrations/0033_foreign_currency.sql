-- 0033 documents in a foreign currency (ADR-0026, slice 1: incoming receipts).
--
--   * journal_line: the ledger stays in the base currency; a category line made from a document in another currency
--     remembers what the line was on the document (original_amount, original_currency), signed as the tax base. Both or none.
--   * receipt: the booking snapshot of a foreign-currency receipt (the rate that converted the tax base, the day the rate
--     is of, where it came from, and the amount of the base currency that moved for the whole document). It is written in
--     the statement that links the receipt to its entry and cleared with the link: when the draft is discarded or the posted
--     entry reversed (journal_entry_receipt_discarded, journal_entry_receipt_posted, redefined below). While the receipt is
--     linked, the snapshot cannot change (receipt_fx_guard).
--   * fx_rate: rates per organization, currency and day. `ecb` rows are fetched from the reference rates of the European
--     Central Bank, `manual` rows are entered by a person. A rate is units of the currency for 1 unit of the base currency.

ALTER TABLE journal_line
  ADD COLUMN original_amount   bigint,
  ADD COLUMN original_currency char(3) CHECK (original_currency ~ '^[A-Z]{3}$'),
  ADD CONSTRAINT journal_line_original_all_or_none CHECK ((original_amount IS NULL) = (original_currency IS NULL)),
  ADD CONSTRAINT journal_line_original_not_zero CHECK (original_amount IS NULL OR original_amount <> 0);
COMMENT ON COLUMN journal_line.original_amount IS 'Signed minor units of original_currency: the line as it stood on a document in a foreign currency (ADR-0026). The amount of the line itself is in the currency of the ledger.';

ALTER TABLE receipt
  ADD COLUMN fx_vat_rate         numeric(20, 8) CHECK (fx_vat_rate > 0),
  ADD COLUMN fx_vat_rate_date    date,
  ADD COLUMN fx_vat_rate_source  text CHECK (fx_vat_rate_source IN ('ecb', 'manual')),
  ADD COLUMN fx_paid_base_amount bigint CHECK (fx_paid_base_amount > 0),
  ADD CONSTRAINT receipt_fx_all_or_none CHECK (
    (fx_vat_rate IS NULL AND fx_vat_rate_date IS NULL AND fx_vat_rate_source IS NULL AND fx_paid_base_amount IS NULL)
    OR (fx_vat_rate IS NOT NULL AND fx_vat_rate_date IS NOT NULL AND fx_vat_rate_source IS NOT NULL AND fx_paid_base_amount IS NOT NULL)
  ),
  ADD CONSTRAINT receipt_fx_needs_entry CHECK (fx_vat_rate IS NULL OR journal_entry_id IS NOT NULL);
COMMENT ON COLUMN receipt.fx_vat_rate IS 'Units of the receipt currency for 1 unit of the base currency, used for the tax base of the booking; set when the booking is linked, cleared with the link.';
COMMENT ON COLUMN receipt.fx_paid_base_amount IS 'Minor units of the base currency that moved for the whole document (the money side of the booking).';

-- The snapshot is part of the booking: it does not change while the receipt is linked to its entry.
CREATE FUNCTION receipt_fx_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF OLD.journal_entry_id IS NOT NULL AND NEW.journal_entry_id IS NOT DISTINCT FROM OLD.journal_entry_id
     AND (NEW.fx_vat_rate, NEW.fx_vat_rate_date, NEW.fx_vat_rate_source, NEW.fx_paid_base_amount)
         IS DISTINCT FROM (OLD.fx_vat_rate, OLD.fx_vat_rate_date, OLD.fx_vat_rate_source, OLD.fx_paid_base_amount) THEN
    RAISE EXCEPTION 'marie:receipt_frozen: the conversion of a booked receipt, or one with a booking draft, cannot be changed'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER receipt_fx_guard BEFORE UPDATE ON receipt
  FOR EACH ROW EXECUTE FUNCTION receipt_fx_guard();

-- The receipt follows its entry (0007); the snapshot goes with the link.
CREATE OR REPLACE FUNCTION journal_entry_receipt_posted() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF NEW.reverses_entry_id IS NOT NULL THEN
    UPDATE receipt SET status = 'ready', journal_entry_id = NULL,
        fx_vat_rate = NULL, fx_vat_rate_date = NULL, fx_vat_rate_source = NULL, fx_paid_base_amount = NULL
      WHERE organization_id = NEW.organization_id AND journal_entry_id = NEW.reverses_entry_id AND status = 'booked';
  ELSE
    UPDATE receipt SET status = 'booked'
      WHERE organization_id = NEW.organization_id AND journal_entry_id = NEW.id AND status = 'ready';
  END IF;
  RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION journal_entry_receipt_discarded() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  UPDATE receipt SET journal_entry_id = NULL,
      fx_vat_rate = NULL, fx_vat_rate_date = NULL, fx_vat_rate_source = NULL, fx_paid_base_amount = NULL
    WHERE organization_id = OLD.organization_id AND journal_entry_id = OLD.id AND status = 'ready';
  RETURN OLD;
END
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- rates
-- ---------------------------------------------------------------------------------------------------------------

CREATE TABLE fx_rate (
  id                    uuid           PRIMARY KEY DEFAULT uuidv7(),
  organization_id       uuid           NOT NULL REFERENCES organization (id),
  currency              char(3)        NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  rate_date             date           NOT NULL,
  source                text           NOT NULL CHECK (source IN ('ecb', 'manual')),
  -- units of `currency` for 1 unit of the base currency of the organization
  rate                  numeric(20, 8) NOT NULL CHECK (rate > 0),
  created_at            timestamptz    NOT NULL DEFAULT now(),
  created_by_actor_type text           NOT NULL DEFAULT app_actor_type(),
  created_by_actor_id   text           NOT NULL DEFAULT app_actor_id(),
  updated_at            timestamptz    NOT NULL DEFAULT now(),
  updated_by_actor_type text           NOT NULL DEFAULT app_actor_type(),
  updated_by_actor_id   text           NOT NULL DEFAULT app_actor_id(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, currency, rate_date, source)
);
COMMENT ON TABLE fx_rate IS 'Exchange rates per day (ADR-0026): fetched reference rates (ecb) and rates entered by hand (manual). A booking copies the rate it used and never follows a later change.';
COMMENT ON COLUMN fx_rate.rate IS 'Units of the currency for 1 unit of the base currency of the organization.';

ALTER TABLE fx_rate ENABLE ROW LEVEL SECURITY;
ALTER TABLE fx_rate FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON fx_rate USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
CREATE TRIGGER fx_rate_truncate BEFORE TRUNCATE ON fx_rate FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();

-- A rate is kept; only the number of a row can be corrected, and the row stamps who did it last.
CREATE FUNCTION fx_rate_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'marie:fx_rate_kept: a rate is never deleted' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.organization_id, NEW.currency, NEW.rate_date, NEW.source) IS DISTINCT FROM (OLD.organization_id, OLD.currency, OLD.rate_date, OLD.source) THEN
      RAISE EXCEPTION 'marie:fx_rate_kept: only the rate of a day can be corrected' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    NEW.updated_at := now();
    NEW.updated_by_actor_type := app_actor_type();
    NEW.updated_by_actor_id := app_actor_id();
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER fx_rate_guard BEFORE INSERT OR UPDATE OR DELETE ON fx_rate
  FOR EACH ROW EXECUTE FUNCTION fx_rate_guard();

GRANT SELECT, INSERT, UPDATE ON fx_rate TO marie_app;
