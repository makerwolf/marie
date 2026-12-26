-- 0122 a note on a booking, a receipt or a bank transaction (docs/adr/0075-notes-on-bookings-receipts-and-movements.md).
--
-- `record_note`: at most one note for a journal entry, a receipt or a bank transaction. It is no column of theirs: a posted entry and a booked receipt
-- are frozen by their guards, and a note is no part of the books; it may change at any time (also in a filed period or a closed year). A removed note
-- leaves its row with an empty text and the next version number. A note goes with its thing where MARIE deletes that (a discarded draft entry, the
-- transactions of a discarded statement).

CREATE TABLE record_note (
  id                    uuid        NOT NULL DEFAULT uuidv7() PRIMARY KEY,
  organization_id       uuid        NOT NULL REFERENCES organization (id),
  journal_entry_id      uuid,
  receipt_id            uuid,
  bank_transaction_id   uuid,
  body                  text        CHECK (body IS NULL OR char_length(body) BETWEEN 1 AND 2000),
  version               integer     NOT NULL CHECK (version >= 1),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  updated_by_actor_type text        NOT NULL DEFAULT app_actor_type(),
  updated_by_actor_id   text        NOT NULL DEFAULT app_actor_id(),
  CONSTRAINT record_note_one_target CHECK (num_nonnulls(journal_entry_id, receipt_id, bank_transaction_id) = 1),
  CONSTRAINT record_note_journal_entry_once UNIQUE (organization_id, journal_entry_id),
  CONSTRAINT record_note_receipt_once UNIQUE (organization_id, receipt_id),
  CONSTRAINT record_note_bank_transaction_once UNIQUE (organization_id, bank_transaction_id),
  CONSTRAINT record_note_journal_entry_fk FOREIGN KEY (organization_id, journal_entry_id) REFERENCES journal_entry (organization_id, id) ON DELETE CASCADE,
  CONSTRAINT record_note_receipt_fk FOREIGN KEY (organization_id, receipt_id) REFERENCES receipt (organization_id, id) ON DELETE CASCADE,
  CONSTRAINT record_note_bank_transaction_fk FOREIGN KEY (organization_id, bank_transaction_id) REFERENCES bank_transaction (organization_id, id) ON DELETE CASCADE
);

ALTER TABLE record_note ENABLE ROW LEVEL SECURITY;
ALTER TABLE record_note FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON record_note USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());

GRANT SELECT, INSERT, UPDATE ON record_note TO marie_app;
