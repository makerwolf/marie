-- 0054 journal_line_purpose: what a line on the private account stands for when it comes from the tax account.
--
-- A payment to or a refund from the tax office that is split into parts (bank_transaction.book kind tax_office with parts, and
-- tax_account.transfer) books the income tax and its ancillary charges on the private account. `purpose` keeps which of the two a line is, so
-- that a later report can tell them apart. Null for every other line. The lines of a posted entry stay frozen (journal_line_guard of 0003); a
-- reversal copies the purpose with the mirrored line.
ALTER TABLE journal_line
  ADD COLUMN purpose text,
  ADD CONSTRAINT journal_line_purpose_known CHECK (purpose IS NULL OR purpose IN ('income_tax', 'income_tax_charges'));
