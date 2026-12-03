-- 0012 contact: an explicit "business" flag
--
-- Until now the invoice rules took "business" from the kind of the contact (a company is, a person is not). A sole
-- proprietor is a person and a business at once, so the flag is stored: the tax-code resolver and the invoice
-- validation read it. Existing rows get the value the old rule gave them.

ALTER TABLE contact ADD COLUMN is_business boolean;
ALTER TABLE contact NO FORCE ROW LEVEL SECURITY;
UPDATE contact SET is_business = (kind = 'company');
ALTER TABLE contact FORCE ROW LEVEL SECURITY;
ALTER TABLE contact ALTER COLUMN is_business SET NOT NULL;
