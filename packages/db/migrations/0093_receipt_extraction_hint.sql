-- 0093 receipt.extraction_hint: what the person says a document is ("Tankrechnung Firmenauto"), for the assigning step of the model reading (ADR-0057).
--
--   * One line, at most 200 characters, never empty (no hint is null). It is stored so that a second reading uses it again.
--   * It is not a line text and not part of any booking: the guard of booked receipts does not need to know it.

ALTER TABLE receipt ADD COLUMN extraction_hint text CHECK (extraction_hint IS NULL OR (char_length(extraction_hint) BETWEEN 1 AND 200));
