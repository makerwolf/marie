-- 0023 the seam of a bank account and the statement format of an old system (ADR-0022, section 5).
--
--   * bank_account.seam_date: the day up to and including which the transactions of a bank account come from an old
--     system (statement format `sevdesk`); bank files (camt.053, CSV) count after it. Null: no old system's
--     transactions on the account. The guard refuses a change that would put a stored transaction of a statement that is
--     not discarded on the wrong side (an old system's transaction after the seam, a file transaction on or before it),
--     and refuses removing the seam while a statement of the old system that is not discarded exists;
--   * bank_statement: the format `sevdesk`, `source_account_ref` (the id of the check account of the old system whose rows
--     the statement reads; set with the statement, never changed; only for `sevdesk`), and the counters
--     `skipped_before_seam` and `skipped_after_seam`, which exist exactly when the other counts do (backfilled with 0 for
--     statements imported before this migration, which skipped nothing for a seam);
--   * bank_transaction: the guard refuses a new transaction on the wrong side of the seam (an old system's transaction needs
--     a seam and must not lie after it; a bank file's transaction must lie after it, if there is a seam).

-- ---------------------------------------------------------------------------------------------------------------
-- bank_account
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE bank_account ADD COLUMN seam_date date;
COMMENT ON COLUMN bank_account.seam_date IS 'Transactions of an old system (statement format sevdesk) lie on or before this day, bank files after it. Null: none from an old system (ADR-0022).';

-- As in 0017, with the seam rule on an update.
CREATE OR REPLACE FUNCTION bank_account_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  ledger_kind text;
  wrong_side bigint;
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
  ELSIF NEW.seam_date IS DISTINCT FROM OLD.seam_date THEN
    IF NEW.seam_date IS NULL THEN
      SELECT count(*) INTO wrong_side FROM bank_statement
       WHERE organization_id = NEW.organization_id AND bank_account_id = NEW.id AND format = 'sevdesk' AND status <> 'discarded';
      IF wrong_side > 0 THEN
        RAISE EXCEPTION 'marie:seam_in_use: the seam cannot be removed while a statement of the old system that is not discarded exists'
          USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    ELSE
      SELECT count(*) INTO wrong_side
        FROM bank_transaction t JOIN bank_statement s ON s.organization_id = t.organization_id AND s.id = t.statement_id
       WHERE t.organization_id = NEW.organization_id AND t.bank_account_id = NEW.id AND s.status <> 'discarded'
         AND ((s.format = 'sevdesk' AND t.booking_date > NEW.seam_date) OR (s.format <> 'sevdesk' AND t.booking_date <= NEW.seam_date));
      IF wrong_side > 0 THEN
        RAISE EXCEPTION 'marie:seam_in_use: % stored transaction(s) would lie on the wrong side of the seam %', wrong_side, NEW.seam_date
          USING ERRCODE = 'integrity_constraint_violation';
      END IF;
    END IF;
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

-- ---------------------------------------------------------------------------------------------------------------
-- bank_statement
-- ---------------------------------------------------------------------------------------------------------------

ALTER TABLE bank_statement DROP CONSTRAINT bank_statement_format_check;
ALTER TABLE bank_statement
  ADD CONSTRAINT bank_statement_format_check CHECK (format IN ('camt.053.001.02', 'camt.053.001.08', 'csv', 'sevdesk'));
ALTER TABLE bank_statement ADD COLUMN source_account_ref text CHECK (source_account_ref ~ '^[A-Za-z0-9._-]{1,100}$');
ALTER TABLE bank_statement ADD CONSTRAINT bank_statement_source_ref CHECK ((format = 'sevdesk') = (source_account_ref IS NOT NULL));
ALTER TABLE bank_statement ADD COLUMN skipped_before_seam integer CHECK (skipped_before_seam >= 0);
ALTER TABLE bank_statement ADD COLUMN skipped_after_seam integer CHECK (skipped_after_seam >= 0);
COMMENT ON COLUMN bank_statement.source_account_ref IS 'Format sevdesk: the id of the check account of the old system whose rows this statement reads.';
COMMENT ON COLUMN bank_statement.skipped_before_seam IS 'Entries of a bank file dated on or before the seam of the bank account (not stored).';
COMMENT ON COLUMN bank_statement.skipped_after_seam IS 'Rows of an old system dated after the seam of the bank account (not stored).';

-- The statements imported before this migration skipped nothing for a seam. The guard allows no change of an imported
-- statement and the owner is bound by row-level security, so both are off for this one backfill (as 0003 and 0013 did).
ALTER TABLE bank_statement DISABLE TRIGGER bank_statement_guard;
ALTER TABLE bank_statement NO FORCE ROW LEVEL SECURITY;
UPDATE bank_statement SET skipped_before_seam = 0, skipped_after_seam = 0 WHERE entry_count IS NOT NULL;
ALTER TABLE bank_statement FORCE ROW LEVEL SECURITY;
ALTER TABLE bank_statement ENABLE TRIGGER bank_statement_guard;

ALTER TABLE bank_statement DROP CONSTRAINT bank_statement_counts;
ALTER TABLE bank_statement ADD CONSTRAINT bank_statement_counts CHECK (
  num_nonnulls(entry_count, added_count, duplicate_count, skipped_pending, skipped_before_seam, skipped_after_seam) IN (0, 6)
  AND (status <> 'imported' OR entry_count IS NOT NULL)
  AND (status <> 'uploaded' OR entry_count IS NULL)
);
-- an old system's statement skips only after the seam, a bank file's only before it
ALTER TABLE bank_statement
  ADD CONSTRAINT bank_statement_seam_side CHECK (
    (format <> 'sevdesk' OR skipped_before_seam IS NULL OR skipped_before_seam = 0)
    AND (format = 'sevdesk' OR skipped_after_seam IS NULL OR skipped_after_seam = 0)
  );

-- As in 0018, with the new columns: `source_account_ref` is part of what never changes, the seam counters are part of what
-- the import found.
CREATE OR REPLACE FUNCTION bank_statement_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'marie:bank_statement_kept: a bank statement is never deleted; discard it' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'uploaded' THEN
      RAISE EXCEPTION 'marie:bank_statement_transition: a bank statement starts as uploaded' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'discarded' THEN
    RAISE EXCEPTION 'marie:bank_statement_immutable: a discarded bank statement cannot change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status = OLD.status OR (OLD.status = 'imported' AND NEW.status <> 'discarded') THEN
    RAISE EXCEPTION 'marie:bank_statement_immutable: a bank statement can only move on (uploaded, imported, discarded)' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.id, NEW.organization_id, NEW.bank_account_id, NEW.file_id, NEW.format, NEW.source_account_ref, NEW.created_at, NEW.created_by_actor_type, NEW.created_by_actor_id)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.bank_account_id, OLD.file_id, OLD.format, OLD.source_account_ref, OLD.created_at, OLD.created_by_actor_type, OLD.created_by_actor_id) THEN
    RAISE EXCEPTION 'marie:bank_statement_immutable: only the status and what the import found can change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status = 'discarded' THEN
    -- what the import found stays as it was
    IF (NEW.period_from, NEW.period_to, NEW.opening_balance, NEW.closing_balance, NEW.entry_count, NEW.added_count, NEW.duplicate_count,
        NEW.skipped_pending, NEW.skipped_before_seam, NEW.skipped_after_seam, NEW.warnings::text)
       IS DISTINCT FROM
       (OLD.period_from, OLD.period_to, OLD.opening_balance, OLD.closing_balance, OLD.entry_count, OLD.added_count, OLD.duplicate_count,
        OLD.skipped_pending, OLD.skipped_before_seam, OLD.skipped_after_seam, OLD.warnings::text) THEN
      RAISE EXCEPTION 'marie:bank_statement_immutable: only the status of a bank statement can change when it is discarded' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    NEW.discarded_at := now();
    NEW.discarded_by_actor_type := app_actor_type();
    NEW.discarded_by_actor_id := app_actor_id();
    IF NEW.discarded_by_actor_type IS NULL OR NEW.discarded_by_actor_id IS NULL THEN
      RAISE EXCEPTION 'marie:actor_missing: discarding a bank statement needs app.actor_type and app.actor_id' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- bank_transaction
-- ---------------------------------------------------------------------------------------------------------------

-- As in 0018 (the insert branch gains the seam rule; the rest is as it was).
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
      NEW.currency, NEW.counterparty_name, NEW.counterparty_iban, NEW.remittance, NEW.end_to_end_id, NEW.bank_reference, NEW.details::text,
      NEW.created_at, NEW.created_by_actor_type, NEW.created_by_actor_id)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.bank_account_id, OLD.statement_id, OLD.dedupe_key, OLD.booking_date, OLD.value_date, OLD.amount,
      OLD.currency, OLD.counterparty_name, OLD.counterparty_iban, OLD.remittance, OLD.end_to_end_id, OLD.bank_reference, OLD.details::text,
      OLD.created_at, OLD.created_by_actor_type, OLD.created_by_actor_id) THEN
    RAISE EXCEPTION 'marie:bank_transaction_immutable: a bank transaction cannot be changed; only ignoring it can' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
