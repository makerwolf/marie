-- 0092 extraction_field: two more fields a model run can propose, per line (ADR-0057 sections 3 and 5).
--
--   * lineCategories: the category assigned to a proposed line from what the document says was bought (value: per line position the account id).
--   * lineTaxCodes: the tax code proposed with such a category (value: per line position the code and where it came from).
--   Neither value is document content (ids and keys of the organization's own books); the subject that led to a category is not stored.

ALTER TABLE extraction_field DROP CONSTRAINT extraction_field_name_check;
ALTER TABLE extraction_field ADD CONSTRAINT extraction_field_name_check CHECK (name IN (
  'kind', 'supplierName', 'supplierVatId', 'documentNumber', 'issueDate', 'servicePeriod', 'dueDate', 'currency',
  'netTotal', 'taxTotal', 'grossTotal', 'iban', 'paymentReference', 'lines', 'lineCategories', 'lineTaxCodes'));
