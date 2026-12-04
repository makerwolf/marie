-- 0049 bank fetch: what a fetch of bank transactions leaves behind (ADR-0032, sections 3, 4 and 6).
--
--   * bank_statement: the format `fetched`. A fetched statement owns the JSON the provider delivered (a file in the write-once store) and
--     has no balances (the bank's figure is compared apart, as a warning).
--   * bank_transaction: `entry_reference`, the provider's reference of an entry. Only a fetched statement carries it. It is part of what
--     a transaction never changes.
--   * bank_connection: what the last fetch did (`last_fetch_at`, `last_fetch_result`: a short code, never a text of the bank) and the
--     newest booking date fetched (`last_booking_date`): the next fetch asks from a few days before it. The guard of 0048 needs no change: these
--     columns are not among what a connection never changes, and an ended connection stays final.

ALTER TABLE bank_statement DROP CONSTRAINT bank_statement_format_check;
ALTER TABLE bank_statement
  ADD CONSTRAINT bank_statement_format_check CHECK (format IN ('camt.053.001.02', 'camt.053.001.08', 'csv', 'sevdesk', 'fetched'));
ALTER TABLE bank_statement
  ADD CONSTRAINT bank_statement_fetched_no_balances CHECK (format <> 'fetched' OR (opening_balance IS NULL AND closing_balance IS NULL));
COMMENT ON COLUMN bank_statement.warnings IS 'Array of {code, message}: statement_gap, nothing_new, covered_by_fetch, possible_duplicate, balance_differs.';

ALTER TABLE bank_transaction ADD COLUMN entry_reference text CHECK (entry_reference IS NULL OR length(entry_reference) BETWEEN 1 AND 500);
COMMENT ON COLUMN bank_transaction.entry_reference IS 'The provider''s reference of a fetched entry (ADR-0032); null for the transactions of a file.';
CREATE INDEX bank_transaction_by_reference ON bank_transaction (organization_id, bank_account_id, entry_reference) WHERE entry_reference IS NOT NULL;

-- As in 0023, with `entry_reference`: only a fetched statement adds it, and it never changes.
CREATE OR REPLACE FUNCTION bank_transaction_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  statement_status text;
  statement_format text;
  account_seam date;
BEGIN
  IF TG_OP = 'DELETE' THEN
    SELECT status INTO statement_status FROM bank_statement WHERE organization_id = OLD.organization_id AND id = OLD.statement_id;
    IF statement_status IS DISTINCT FROM 'discarded' THEN
      RAISE EXCEPTION 'marie:bank_transaction_kept: a bank transaction is deleted only together with its discarded statement'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT status, format INTO statement_status, statement_format FROM bank_statement WHERE organization_id = NEW.organization_id AND id = NEW.statement_id;
    IF statement_status IS DISTINCT FROM 'imported' THEN
      RAISE EXCEPTION 'marie:bank_transaction_invalid: a bank transaction is added by an imported statement' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.ignored_reason IS NOT NULL THEN
      RAISE EXCEPTION 'marie:bank_transaction_invalid: a bank transaction starts open' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.entry_reference IS NOT NULL AND statement_format IS DISTINCT FROM 'fetched' THEN
      RAISE EXCEPTION 'marie:bank_transaction_invalid: only a fetched statement adds an entry reference' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    SELECT seam_date INTO account_seam FROM bank_account WHERE organization_id = NEW.organization_id AND id = NEW.bank_account_id;
    IF statement_format = 'sevdesk' AND (account_seam IS NULL OR NEW.booking_date > account_seam) THEN
      RAISE EXCEPTION 'marie:bank_transaction_seam: a transaction of the old system needs a seam on its bank account and lies on or before it'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF statement_format <> 'sevdesk' AND account_seam IS NOT NULL AND NEW.booking_date <= account_seam THEN
      RAISE EXCEPTION 'marie:bank_transaction_seam: a transaction of a bank file lies after the seam of its bank account'
        USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.organization_id, NEW.bank_account_id, NEW.statement_id, NEW.dedupe_key, NEW.booking_date, NEW.value_date, NEW.amount,
      NEW.currency, NEW.counterparty_name, NEW.counterparty_iban, NEW.remittance, NEW.end_to_end_id, NEW.bank_reference, NEW.entry_reference, NEW.details::text,
      NEW.created_at, NEW.created_by_actor_type, NEW.created_by_actor_id)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.bank_account_id, OLD.statement_id, OLD.dedupe_key, OLD.booking_date, OLD.value_date, OLD.amount,
      OLD.currency, OLD.counterparty_name, OLD.counterparty_iban, OLD.remittance, OLD.end_to_end_id, OLD.bank_reference, OLD.entry_reference, OLD.details::text,
      OLD.created_at, OLD.created_by_actor_type, OLD.created_by_actor_id) THEN
    RAISE EXCEPTION 'marie:bank_transaction_immutable: a bank transaction cannot be changed; only ignoring it can' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;

ALTER TABLE bank_connection ADD COLUMN last_fetch_at timestamptz;
ALTER TABLE bank_connection ADD COLUMN last_fetch_result text CHECK (last_fetch_result IS NULL OR last_fetch_result ~ '^[a-z_]{1,50}$');
ALTER TABLE bank_connection ADD COLUMN last_booking_date date;
ALTER TABLE bank_connection
  ADD CONSTRAINT bank_connection_fetch_state CHECK ((last_fetch_at IS NULL) = (last_fetch_result IS NULL));
COMMENT ON COLUMN bank_connection.last_fetch_result IS 'A short code: fetched, nothing_new, or the reason a fetch failed. Never a text of the bank.';
COMMENT ON COLUMN bank_connection.last_booking_date IS 'The newest booking date fetched; the next fetch asks from a few days before it. Moves forward with a fetch and back when the newest fetched statement is discarded.';
