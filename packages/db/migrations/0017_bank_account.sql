-- 0017 bank accounts (ADR-0020, section 1).
--
--   * bank_account: a bank account of the organization (a current account, a card or PayPal account). It books to one
--     asset account of the chart (the first one to the account with the system role `bank`, every further one to an
--     account of its own). The currency is the base currency of the organization for now. `start_date`: transactions
--     before it are out of scope for the statement import (a later slice). `csv_mapping`: how a CSV statement of this
--     account is read, saved after the first import (a later slice; no command writes it yet);
--   * document_payment.bank_account_id: the bank account a payment on an invoice went to; only for the role `bank`.
--     Without it the payment is booked on the account with the system role `bank`, as before.

CREATE TABLE bank_account (
  id                    uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id       uuid        NOT NULL REFERENCES organization (id),
  name                  text        NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  -- upper case, no spaces; the check digits are the application's business
  iban                  text        CHECK (iban ~ '^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$'),
  currency              char(3)     NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  ledger_account_id     uuid        NOT NULL,
  start_date            date        NOT NULL,
  csv_mapping           jsonb       CHECK (jsonb_typeof(csv_mapping) = 'object'),
  active                boolean     NOT NULL DEFAULT true,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  created_by_actor_id   text        NOT NULL DEFAULT app_actor_id(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  updated_by_actor_id   text        NOT NULL DEFAULT app_actor_id(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, iban),
  UNIQUE (organization_id, ledger_account_id),
  FOREIGN KEY (organization_id, ledger_account_id) REFERENCES account (organization_id, id)
);
COMMENT ON TABLE bank_account IS 'A bank account of the organization; books to one asset account of the chart (ADR-0020).';
COMMENT ON COLUMN bank_account.ledger_account_id IS 'The asset account the movements of this bank account are booked on; one bank account per ledger account.';
COMMENT ON COLUMN bank_account.start_date IS 'Transactions before this date are out of scope for the statement import.';
COMMENT ON COLUMN bank_account.csv_mapping IS 'How a CSV statement of this account is read; saved after the first import. No command writes it yet.';

ALTER TABLE bank_account ENABLE ROW LEVEL SECURITY;
ALTER TABLE bank_account FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON bank_account USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());

CREATE TRIGGER bank_account_truncate BEFORE TRUNCATE ON bank_account FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();

-- A bank account is kept for good (a deactivated one stays), and what it books to never changes. The row stamps who changed it last.
CREATE FUNCTION bank_account_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  ledger_kind text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'marie:bank_account_kept: a bank account is never deleted; deactivate it' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT kind INTO ledger_kind FROM account WHERE organization_id = NEW.organization_id AND id = NEW.ledger_account_id;
    IF ledger_kind IS DISTINCT FROM 'asset' THEN
      RAISE EXCEPTION 'marie:bank_account_invalid: a bank account books to an asset account' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
  ELSIF NEW.organization_id <> OLD.organization_id OR NEW.ledger_account_id <> OLD.ledger_account_id OR NEW.currency <> OLD.currency THEN
    RAISE EXCEPTION 'marie:bank_account_invalid: the organization, the ledger account and the currency of a bank account cannot change'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  NEW.updated_at := now();
  NEW.updated_by_actor_type := app_actor_type();
  NEW.updated_by_actor_id := app_actor_id();
  IF NEW.updated_by_actor_type IS NULL OR NEW.updated_by_actor_id IS NULL THEN
    RAISE EXCEPTION 'marie:actor_missing: changing a bank account needs app.actor_type and app.actor_id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER bank_account_guard BEFORE INSERT OR UPDATE OR DELETE ON bank_account
  FOR EACH ROW EXECUTE FUNCTION bank_account_guard();

GRANT SELECT, INSERT, UPDATE ON bank_account TO marie_app;

-- ---------------------------------------------------------------------------------------------------------------
-- the payment names its bank account
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE document_payment ADD COLUMN bank_account_id uuid;
ALTER TABLE document_payment
  ADD CONSTRAINT document_payment_bank_account_fk FOREIGN KEY (organization_id, bank_account_id) REFERENCES bank_account (organization_id, id);
ALTER TABLE document_payment
  ADD CONSTRAINT document_payment_bank_account_role CHECK (bank_account_id IS NULL OR role = 'bank');
COMMENT ON COLUMN document_payment.bank_account_id IS 'The bank account the money went to; only with role bank. Null: the account with the system role bank.';
