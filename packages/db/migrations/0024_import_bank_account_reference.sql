-- 0024 an external reference can point at a bank account (ADR-0022, section 5, import side).
--
-- The import of an old system's bank transactions maps each of its payment accounts to a bank account of MARIE. The
-- mapping is remembered the way the other imported records are: an external reference (source kind `bank_account`) whose
-- target is the bank account. Nothing else about external references changes (written once, never changed or deleted,
-- one reference per source record and one per record of MARIE).

ALTER TABLE external_reference DROP CONSTRAINT external_reference_target_type_check;
ALTER TABLE external_reference ADD CONSTRAINT external_reference_target_type_check
  CHECK (target_type IN ('account', 'receipt', 'journal_entry', 'bank_account'));
