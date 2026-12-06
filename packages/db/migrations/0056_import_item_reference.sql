-- 0056 an external reference can point at an item (the import of the parts of an old system, ADR-0036 slice 3).
--
-- Items of an import are ordinary items: a person edits, archives and uses them. The reference remembers which record of the source
-- an item came from (source kind `part`), so that a second run finds it and changes nothing. Nothing else about external
-- references changes.

ALTER TABLE external_reference DROP CONSTRAINT external_reference_target_type_check;
ALTER TABLE external_reference ADD CONSTRAINT external_reference_target_type_check
  CHECK (target_type IN ('account', 'receipt', 'journal_entry', 'bank_account', 'contact', 'document', 'item'));
