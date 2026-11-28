-- 0019 bank matching (ADR-0020, sections 3 and 4).
--
--   * bank_match: a link between a bank transaction and a journal entry, with the amount it covers (signed like the
--     transaction: credits positive, never 0). One link per (transaction, entry). A link is immutable. It is deleted
--     only by `bank_transaction.unmatch`, or together with its entry when that entry is a draft that is discarded.
--     The state of a transaction (open, drafted, matched) is derived from the links that COUNT, never stored.
--   * A link counts while its entry is a draft, or posted and not reversed. A reversed entry is recognised the way
--     document_payment.state becomes `reversed`: a POSTED entry whose reverses_entry_id is the entry (0011, 0003). The
--     link to a reversed entry stays as history and does not count; it also keeps the statement from being discarded.
--   * Guards, in the database, at insert (the rows involved are locked first, so concurrent links queue up):
--       - the sign of the link is the sign of the transaction;
--       - the counted links of a transaction never exceed its amount (same sign, so |sum| <= |amount|);
--       - per entry and bank account, the links never exceed what the entry moves on that bank account's ledger
--         account, in the same direction (positive = money in, like a positive transaction);
--       - the entry counts and is no reversal; the transaction is not ignored.
--   * A transaction cannot be set aside (ignored) while a link counts.

CREATE TABLE bank_match (
  id                    uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id       uuid        NOT NULL REFERENCES organization (id),
  transaction_id        uuid        NOT NULL,
  journal_entry_id      uuid        NOT NULL,
  -- signed minor units, like the transaction: the part of the transaction this entry covers
  amount                bigint      NOT NULL CHECK (amount <> 0),
  created_at            timestamptz NOT NULL DEFAULT now(),
  created_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  created_by_actor_id   text        NOT NULL DEFAULT app_actor_id(),
  UNIQUE (organization_id, id),
  CONSTRAINT bank_match_unique UNIQUE (organization_id, transaction_id, journal_entry_id),
  FOREIGN KEY (organization_id, transaction_id) REFERENCES bank_transaction (organization_id, id),
  FOREIGN KEY (organization_id, journal_entry_id) REFERENCES journal_entry (organization_id, id)
);
COMMENT ON TABLE bank_match IS 'Links a bank transaction to a journal entry with the amount it covers (ADR-0020). Immutable; deleted by unmatch or with its discarded draft.';
COMMENT ON COLUMN bank_match.amount IS 'Signed like the transaction; the counted links of a transaction never exceed it, the links of an entry never exceed what it moves on the bank account.';
CREATE INDEX bank_match_by_entry ON bank_match (organization_id, journal_entry_id);
CREATE INDEX bank_match_by_transaction ON bank_match (organization_id, transaction_id);

ALTER TABLE bank_match ENABLE ROW LEVEL SECURITY;
ALTER TABLE bank_match FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON bank_match USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
CREATE TRIGGER bank_match_truncate BEFORE TRUNCATE ON bank_match FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();

-- Whether links to this entry count: the entry is a draft, or it is posted and no posted entry reverses it.
CREATE FUNCTION bank_match_entry_counts(org uuid, entry uuid) RETURNS boolean
LANGUAGE sql STABLE AS
$$
  SELECT EXISTS (
    SELECT FROM journal_entry e
    WHERE e.organization_id = org AND e.id = entry
      AND (e.status = 'draft'
           OR NOT EXISTS (SELECT FROM journal_entry r WHERE r.organization_id = org AND r.reverses_entry_id = e.id AND r.status = 'posted'))
  )
$$;

-- What the counted links of a transaction add up to (signed like the transaction).
CREATE FUNCTION bank_transaction_covered(org uuid, tx uuid) RETURNS bigint
LANGUAGE sql STABLE AS
$$
  SELECT coalesce(sum(m.amount), 0)::bigint FROM bank_match m
  WHERE m.organization_id = org AND m.transaction_id = tx AND bank_match_entry_counts(org, m.journal_entry_id)
$$;

-- Whether a counted link of the transaction points at an entry that is still a draft.
CREATE FUNCTION bank_transaction_has_draft(org uuid, tx uuid) RETURNS boolean
LANGUAGE sql STABLE AS
$$
  SELECT EXISTS (
    SELECT FROM bank_match m JOIN journal_entry e ON e.organization_id = m.organization_id AND e.id = m.journal_entry_id
    WHERE m.organization_id = org AND m.transaction_id = tx AND e.status = 'draft'
  )
$$;

CREATE FUNCTION bank_match_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  tx bank_transaction%ROWTYPE;
  entry journal_entry%ROWTYPE;
  ledger_account uuid;
  covered bigint;
  moved bigint;
  linked bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'marie:bank_match_immutable: a link between a bank transaction and an entry cannot be changed; remove it (unmatch) and link again'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;

  -- INSERT. The transaction first, then the entry: links of one transaction (and of one entry) queue up.
  SELECT * INTO tx FROM bank_transaction WHERE organization_id = NEW.organization_id AND id = NEW.transaction_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'marie:bank_match_invalid: there is no such bank transaction' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT * INTO entry FROM journal_entry WHERE organization_id = NEW.organization_id AND id = NEW.journal_entry_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'marie:bank_match_invalid: there is no such journal entry' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF tx.ignored_reason IS NOT NULL THEN
    RAISE EXCEPTION 'marie:bank_match_ignored: an ignored bank transaction cannot be linked' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF entry.reverses_entry_id IS NOT NULL THEN
    RAISE EXCEPTION 'marie:bank_match_entry_not_counting: a reversal entry cannot be linked to a bank transaction' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NOT bank_match_entry_counts(NEW.organization_id, NEW.journal_entry_id) THEN
    RAISE EXCEPTION 'marie:bank_match_entry_not_counting: the entry is reversed' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF sign(NEW.amount) <> sign(tx.amount) THEN
    RAISE EXCEPTION 'marie:bank_match_sign: the link (%) must have the direction of the transaction (%)', NEW.amount, tx.amount USING ERRCODE = 'check_violation';
  END IF;

  covered := bank_transaction_covered(NEW.organization_id, NEW.transaction_id);
  IF abs(covered + NEW.amount) > abs(tx.amount) THEN
    RAISE EXCEPTION 'marie:bank_match_over_transaction: the links would cover % of a transaction of %', covered + NEW.amount, tx.amount USING ERRCODE = 'check_violation';
  END IF;

  SELECT ledger_account_id INTO ledger_account FROM bank_account WHERE organization_id = NEW.organization_id AND id = tx.bank_account_id;
  SELECT coalesce(sum(l.amount), 0) INTO moved FROM journal_line l
    WHERE l.organization_id = NEW.organization_id AND l.entry_id = NEW.journal_entry_id AND l.account_id = ledger_account;
  IF moved = 0 OR sign(moved) <> sign(NEW.amount) THEN
    RAISE EXCEPTION 'marie:bank_match_over_entry: the entry moves % on the ledger account of this bank account, not in the direction of the link (%)', moved, NEW.amount USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(sum(m.amount), 0) INTO linked FROM bank_match m JOIN bank_transaction t ON t.organization_id = m.organization_id AND t.id = m.transaction_id
    WHERE m.organization_id = NEW.organization_id AND m.journal_entry_id = NEW.journal_entry_id AND t.bank_account_id = tx.bank_account_id;
  IF abs(linked + NEW.amount) > abs(moved) THEN
    RAISE EXCEPTION 'marie:bank_match_over_entry: the links would cover % of the % the entry moves on this bank account', linked + NEW.amount, moved USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER bank_match_guard BEFORE INSERT OR UPDATE OR DELETE ON bank_match
  FOR EACH ROW EXECUTE FUNCTION bank_match_guard();

-- Discarding a draft entry takes its links with it (the way it takes its document payment); a posted entry is never deleted.
CREATE FUNCTION journal_entry_bank_match_discarded() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  DELETE FROM bank_match WHERE organization_id = OLD.organization_id AND journal_entry_id = OLD.id;
  RETURN OLD;
END
$$;
CREATE TRIGGER journal_entry_bank_match_discarded BEFORE DELETE ON journal_entry
  FOR EACH ROW WHEN (OLD.status = 'draft')
  EXECUTE FUNCTION journal_entry_bank_match_discarded();

-- A transaction that is covered by counted links is not set aside: unmatch it first.
CREATE FUNCTION bank_transaction_ignore_guard() RETURNS trigger
LANGUAGE plpgsql AS
$$
BEGIN
  IF bank_transaction_covered(NEW.organization_id, NEW.id) <> 0 THEN
    RAISE EXCEPTION 'marie:bank_transaction_linked: a bank transaction with links to entries cannot be ignored; remove the links first'
      USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER bank_transaction_ignore_guard BEFORE UPDATE ON bank_transaction
  FOR EACH ROW WHEN (OLD.ignored_reason IS NULL AND NEW.ignored_reason IS NOT NULL)
  EXECUTE FUNCTION bank_transaction_ignore_guard();

GRANT SELECT, INSERT, DELETE ON bank_match TO marie_app;
