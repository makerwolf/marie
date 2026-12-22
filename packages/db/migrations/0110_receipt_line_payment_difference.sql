-- A receipt line that is not part of the document: the amount the payment differs from the document's gross total (positive: more was
-- paid, negative: less). It is booked like any other line, so the bank account moves gross total plus this line.
--
-- receipt_line.payment_difference  marks such a line. It carries no tax, no private share and no asset choice, and a receipt has at most one.
ALTER TABLE receipt_line
  ADD COLUMN payment_difference boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT receipt_line_payment_difference_plain CHECK (NOT payment_difference OR (tax = 0 AND private_share_bp = 0 AND asset_designation IS NULL));

CREATE UNIQUE INDEX receipt_line_one_payment_difference ON receipt_line (organization_id, receipt_id) WHERE payment_difference;
