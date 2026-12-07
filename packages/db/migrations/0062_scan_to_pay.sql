-- 0062 a payment QR code on invoices, "Zahlen mit Code" (ADR-0039).
--
-- The organization profile has a switch (default off; the command refuses switching it on without an IBAN, `scan_to_pay_needs_iban`). A draft has its own
-- choice: null follows the profile, true or false is that choice. What the issue froze (whether the code was printed) lives in the `rendering` summary
-- of the document and its revisions, which is JSON and needs no column; snapshots from before this migration have no such value and render without the code.

ALTER TABLE organization_profile ADD COLUMN scan_to_pay boolean NOT NULL DEFAULT false;
ALTER TABLE organization_profile ADD CONSTRAINT organization_profile_scan_to_pay_iban CHECK (NOT scan_to_pay OR iban IS NOT NULL);

ALTER TABLE document ADD COLUMN scan_to_pay boolean;
