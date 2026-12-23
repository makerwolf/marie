-- 0117 external references for contact persons (docs/adr/0071-contact-persons-and-electronic-addresses.md, slice 4).
--   * contact_person: the entry an import made of a person or of a further address, so that a second run adds nothing.
--   * contact_person_kept: a person of an organisation that stayed a contact of its own (target: that contact), so that no later run makes an entry of it.
ALTER TABLE external_reference DROP CONSTRAINT external_reference_target_type_check;
ALTER TABLE external_reference ADD CONSTRAINT external_reference_target_type_check
  CHECK (target_type IN ('account', 'receipt', 'journal_entry', 'bank_account', 'contact', 'document', 'item', 'receipt_series', 'archived_invoice', 'contact_person', 'contact_person_kept'));
