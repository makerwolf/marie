-- ADR-0051 slice 3 (private shares): the private part of a receipt line, applied when the receipt is booked.
--
-- receipt_line.private_share_bp  the share of the line that is private, in basis points (0 = all business, 10000 = all private)
-- receipt_line.private_share_note  how the share was found ("geschätzt"), free text, optional
-- journal_line.purpose gets the value 'private_share': the debit line on the private account that holds the private part of a receipt line.
ALTER TABLE receipt_line
  ADD COLUMN private_share_bp integer NOT NULL DEFAULT 0 CONSTRAINT receipt_line_private_share_range CHECK (private_share_bp BETWEEN 0 AND 10000),
  ADD COLUMN private_share_note text CONSTRAINT receipt_line_private_share_note_length CHECK (private_share_note IS NULL OR length(private_share_note) BETWEEN 1 AND 200),
  ADD CONSTRAINT receipt_line_private_share_note_needs_share CHECK (private_share_note IS NULL OR private_share_bp > 0);

ALTER TABLE journal_line DROP CONSTRAINT journal_line_purpose_known;
ALTER TABLE journal_line
  ADD CONSTRAINT journal_line_purpose_known CHECK (purpose IS NULL OR purpose IN ('income_tax', 'income_tax_charges', 'private_share'));
