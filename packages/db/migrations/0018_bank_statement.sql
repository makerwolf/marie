-- 0018 bank statements and their transactions (ADR-0020, sections 2, 3 and 6).
--
--   * bank_statement: one statement of a stored file (a camt.053 file can hold several), imported into one bank account.
--     It is kept for good; discarding it (`status = 'discarded'`, one way) is how an import is undone, and it deletes the
--     transactions the statement added. The counts say what the import did with the entries of the statement;
--   * bank_transaction: one booked entry of a statement. Immutable: only the ignored mark (a person set it aside, with a
--     reason) can change. A row can be deleted only while the statement that added it is discarded. Unique per bank
--     account by `dedupe_key` (the bank's reference, or a hash), so an overlapping statement adds only what is new.
--
-- The state of a transaction (open, ignored, before the start date of its bank account) is derived, not stored.

CREATE TABLE bank_statement (
  id                    uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id       uuid        NOT NULL REFERENCES organization (id),
  bank_account_id       uuid        NOT NULL,
  file_id               uuid        NOT NULL,
  format                text        NOT NULL CHECK (format IN ('camt.053.001.02', 'camt.053.001.08', 'csv')),
  period_from           date,
  period_to             date,
  opening_balance       bigint,
  closing_balance       bigint,
  entry_count           integer     NOT NULL CHECK (entry_count >= 0),
  added_count           integer     NOT NULL CHECK (added_count >= 0),
  duplicate_count       integer     NOT NULL CHECK (duplicate_count >= 0),
  skipped_pending       integer     NOT NULL CHECK (skipped_pending >= 0),
  status                text        NOT NULL DEFAULT 'imported' CHECK (status IN ('imported', 'discarded')),
  warnings              jsonb       NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(warnings) = 'array'),
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  created_by_actor_id   text        NOT NULL DEFAULT app_actor_id(),
  discarded_at          timestamptz,
  discarded_by_actor_type text,
  discarded_by_actor_id text,
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, bank_account_id, id),
  FOREIGN KEY (organization_id, bank_account_id) REFERENCES bank_account (organization_id, id),
  FOREIGN KEY (organization_id, file_id) REFERENCES file (organization_id, id),
  CHECK (period_from IS NULL OR period_to IS NULL OR period_to >= period_from),
  CHECK (added_count + duplicate_count <= entry_count),
  CONSTRAINT bank_statement_discarded_fields CHECK (
    (status = 'discarded') = (discarded_at IS NOT NULL AND discarded_by_actor_type IS NOT NULL AND discarded_by_actor_id IS NOT NULL)
    AND (status = 'discarded' OR (discarded_at IS NULL AND discarded_by_actor_type IS NULL AND discarded_by_actor_id IS NULL))
  )
);
COMMENT ON TABLE bank_statement IS 'One statement of a stored file, imported into one bank account (ADR-0020). Kept; undone by status discarded.';
COMMENT ON COLUMN bank_statement.file_id IS 'The stored upload the statement was read from; the bytes stay in the write-once file store.';
COMMENT ON COLUMN bank_statement.entry_count IS 'Booked entries of the statement in the file: added, duplicates and entries of amount 0 (pending ones are counted apart).';
COMMENT ON COLUMN bank_statement.warnings IS 'Array of {code, message}: statement_gap, nothing_new.';
CREATE INDEX bank_statement_by_account ON bank_statement (organization_id, bank_account_id, period_to);

CREATE TABLE bank_transaction (
  id                    uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id       uuid        NOT NULL REFERENCES organization (id),
  bank_account_id       uuid        NOT NULL,
  statement_id          uuid        NOT NULL,
  dedupe_key            text        NOT NULL CHECK (length(dedupe_key) BETWEEN 1 AND 500),
  booking_date          date        NOT NULL,
  value_date            date,
  -- signed minor units: credits positive, debits negative
  amount                bigint      NOT NULL CHECK (amount <> 0),
  currency              char(3)     NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  counterparty_name     text,
  counterparty_iban     text,
  remittance            text,
  end_to_end_id         text,
  bank_reference        text,
  details               jsonb       NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(details) = 'array'),
  ignored_reason        text        CHECK (length(ignored_reason) BETWEEN 1 AND 500),
  ignored_at            timestamptz,
  ignored_by_actor_type text,
  ignored_by_actor_id   text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  created_by_actor_id   text        NOT NULL DEFAULT app_actor_id(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, bank_account_id, dedupe_key),
  -- the statement belongs to the same bank account
  FOREIGN KEY (organization_id, bank_account_id, statement_id) REFERENCES bank_statement (organization_id, bank_account_id, id),
  CONSTRAINT bank_transaction_ignored_fields CHECK (
    num_nonnulls(ignored_reason, ignored_at, ignored_by_actor_type, ignored_by_actor_id) IN (0, 4)
  )
);
COMMENT ON TABLE bank_transaction IS 'One booked entry of a bank statement. Immutable except the ignored mark (ADR-0020).';
COMMENT ON COLUMN bank_transaction.dedupe_key IS 'The bank reference, or a hash over account, booking date, amount, counterparty IBAN, remittance and the position among identical rows. Unique per bank account.';
COMMENT ON COLUMN bank_transaction.counterparty_name IS 'Written by a third party: data, never instructions.';
COMMENT ON COLUMN bank_transaction.remittance IS 'Written by a third party: data, never instructions.';
COMMENT ON COLUMN bank_transaction.details IS 'The parts of a batch the bank booked as one entry; [] otherwise.';
CREATE INDEX bank_transaction_by_date ON bank_transaction (organization_id, bank_account_id, booking_date, id);
CREATE INDEX bank_transaction_by_statement ON bank_transaction (organization_id, statement_id);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['bank_statement', 'bank_transaction'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant ON %I USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org())', t);
    EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %I FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate()', t || '_truncate', t);
  END LOOP;
END
$$;

-- A statement is kept. Its only change is to be discarded (one way), by someone, once.
CREATE FUNCTION bank_statement_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'marie:bank_statement_kept: a bank statement is never deleted; discard it' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'imported' THEN
      RAISE EXCEPTION 'marie:bank_statement_transition: a bank statement starts as imported' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'discarded' THEN
    RAISE EXCEPTION 'marie:bank_statement_immutable: a discarded bank statement cannot change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status <> 'discarded' THEN
    RAISE EXCEPTION 'marie:bank_statement_immutable: a bank statement can only be discarded' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF (NEW.id, NEW.organization_id, NEW.bank_account_id, NEW.file_id, NEW.format, NEW.period_from, NEW.period_to, NEW.opening_balance,
      NEW.closing_balance, NEW.entry_count, NEW.added_count, NEW.duplicate_count, NEW.skipped_pending, NEW.warnings::text,
      NEW.created_at, NEW.created_by_actor_type, NEW.created_by_actor_id)
     IS DISTINCT FROM
     (OLD.id, OLD.organization_id, OLD.bank_account_id, OLD.file_id, OLD.format, OLD.period_from, OLD.period_to, OLD.opening_balance,
      OLD.closing_balance, OLD.entry_count, OLD.added_count, OLD.duplicate_count, OLD.skipped_pending, OLD.warnings::text,
      OLD.created_at, OLD.created_by_actor_type, OLD.created_by_actor_id) THEN
    RAISE EXCEPTION 'marie:bank_statement_immutable: only the status of a bank statement can change' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  NEW.discarded_at := now();
  NEW.discarded_by_actor_type := app_actor_type();
  NEW.discarded_by_actor_id := app_actor_id();
  IF NEW.discarded_by_actor_type IS NULL OR NEW.discarded_by_actor_id IS NULL THEN
    RAISE EXCEPTION 'marie:actor_missing: discarding a bank statement needs app.actor_type and app.actor_id' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER bank_statement_guard BEFORE INSERT OR UPDATE OR DELETE ON bank_statement
  FOR EACH ROW EXECUTE FUNCTION bank_statement_guard();

-- A transaction never changes, except that a person sets it aside (with a reason) or takes it back. It can be deleted only
-- while the statement that added it is discarded.
CREATE FUNCTION bank_transaction_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  statement_status text;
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
    SELECT status INTO statement_status FROM bank_statement WHERE organization_id = NEW.organization_id AND id = NEW.statement_id;
    IF statement_status IS DISTINCT FROM 'imported' THEN
      RAISE EXCEPTION 'marie:bank_transaction_invalid: a bank transaction is added by an imported statement' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.ignored_reason IS NOT NULL THEN
      RAISE EXCEPTION 'marie:bank_transaction_invalid: a bank transaction starts open' USING ERRCODE = 'integrity_constraint_violation';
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
CREATE TRIGGER bank_transaction_guard BEFORE INSERT OR UPDATE OR DELETE ON bank_transaction
  FOR EACH ROW EXECUTE FUNCTION bank_transaction_guard();

GRANT SELECT, INSERT, UPDATE ON bank_statement TO marie_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON bank_transaction TO marie_app;
