-- 0123 a note on an invoice and on an invoice of the archive (docs/adr/0075-notes-on-bookings-receipts-and-movements.md, amendment 2026-12-26).
--
-- `record_note` gets two more targets, with the rules of 0122: `document_id` (invoices and cancellation documents, in every state) and
-- `archived_invoice_id`. A discarded draft takes its note along; an archived invoice is never deleted.

ALTER TABLE record_note
  ADD COLUMN document_id uuid,
  ADD COLUMN archived_invoice_id uuid,
  DROP CONSTRAINT record_note_one_target,
  ADD CONSTRAINT record_note_one_target CHECK (num_nonnulls(journal_entry_id, receipt_id, bank_transaction_id, document_id, archived_invoice_id) = 1),
  ADD CONSTRAINT record_note_document_once UNIQUE (organization_id, document_id),
  ADD CONSTRAINT record_note_archived_invoice_once UNIQUE (organization_id, archived_invoice_id),
  ADD CONSTRAINT record_note_document_fk FOREIGN KEY (organization_id, document_id) REFERENCES document (organization_id, id) ON DELETE CASCADE,
  ADD CONSTRAINT record_note_archived_invoice_fk FOREIGN KEY (organization_id, archived_invoice_id) REFERENCES archived_invoice (organization_id, id);
