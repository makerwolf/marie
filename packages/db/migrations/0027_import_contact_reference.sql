-- 0027 an external reference can point at a contact (the import of the contacts of an old system).
--
-- Contacts of an import are ordinary contacts: a person edits, archives and uses them. The reference remembers which record of the
-- source a contact came from (source kind `contact`, the customer number as the source number) so that a second run finds it and
-- changes nothing. `source_fingerprint` is a SHA-256 of the fields the import read from the source record; a later run with a newer
-- export compares it to count the source rows that changed (it never overwrites a contact). Nothing else about external references
-- changes (written once, never changed or deleted, one reference per source record and one per record of MARIE).

ALTER TABLE external_reference DROP CONSTRAINT external_reference_target_type_check;
ALTER TABLE external_reference ADD CONSTRAINT external_reference_target_type_check
  CHECK (target_type IN ('account', 'receipt', 'journal_entry', 'bank_account', 'contact'));

ALTER TABLE external_reference
  ADD COLUMN source_fingerprint text CHECK (source_fingerprint ~ '^[0-9a-f]{64}$');
