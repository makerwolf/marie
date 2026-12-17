-- 0099 two trigger fixes of the review of 2026-12-17.
--
--   * M-12: the check of the image files of a layout version accepted a JSON `null` as the file id (`{"seal": null}`): the selected value
--     was NULL, which `IF missing IS NOT NULL` read as "nothing missing". It now looks at the key, requires a string that is a uuid and
--     compares as uuid (so the index on (organization_id, id) can be used). Rows stored before are not touched (the trigger runs on insert).
--   * M-14: `bank_match_guard` (last defined in 0044) now refuses an opening entry (source_type 'opening'), as the command
--     `bank_transaction.match` does (`entry_not_linkable`). Links stored before stay (the guard runs on insert only).

CREATE OR REPLACE FUNCTION document_layout_version_extra_files_check() RETURNS trigger
LANGUAGE plpgsql AS
$$
DECLARE
  missing text;
BEGIN
  SELECT entry.key INTO missing
  FROM jsonb_each(NEW.extra_image_file_ids) AS entry
  WHERE NOT CASE
          WHEN jsonb_typeof(entry.value) <> 'string' THEN false
          WHEN (entry.value #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN false
          ELSE EXISTS (SELECT 1 FROM file WHERE file.organization_id = NEW.organization_id AND file.id = (entry.value #>> '{}')::uuid)
        END
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'marie:layout_file_unknown: the image of "%" is not a file of the organization', missing USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION bank_match_guard() RETURNS trigger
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
  IF entry.source_type = 'opening' THEN
    RAISE EXCEPTION 'marie:bank_match_entry_not_counting: an opening entry cannot be linked to a bank transaction' USING ERRCODE = 'integrity_constraint_violation';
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
    WHERE l.organization_id = NEW.organization_id AND l.entry_id = NEW.journal_entry_id
      AND l.account_id = ledger_account AND l.currency = tx.currency;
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
