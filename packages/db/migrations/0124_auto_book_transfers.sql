-- 0124 auto_book_transfers: clear transfers between own bank accounts are booked by themselves when the organization says so (ADR-0076).
-- A switch of its own beside auto_book_clear; no row and every existing row: off.

ALTER TABLE bank_setting ADD COLUMN auto_book_transfers boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN bank_setting.auto_book_transfers IS 'Clear transfers between own bank accounts are booked and posted after an import or a fetch (ADR-0076).';
