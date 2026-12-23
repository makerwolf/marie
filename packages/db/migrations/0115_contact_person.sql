-- 0115 contact persons of a contact, and the contact's address for e-invoices (docs/adr/0071-contact-persons-and-electronic-addresses.md, slice 1).
--
--   * contact_person: an entry of a contact, not a contact of its own: a name or a department (at least one), a function, an e-mail address and a
--     telephone number, what it is used for by default, a note. It can be archived, and deleted (no document names a person yet).
--   * contact: where the customer wants e-invoices (address and scheme together or neither; the list of schemes is in the code) and the reference
--     the customer wants on every invoice (BT-10).

ALTER TABLE contact ADD COLUMN e_invoice_address text CHECK (length(e_invoice_address) BETWEEN 1 AND 200);
ALTER TABLE contact ADD COLUMN e_invoice_address_scheme text CHECK (length(e_invoice_address_scheme) BETWEEN 1 AND 10);
ALTER TABLE contact ADD COLUMN buyer_reference text CHECK (length(buyer_reference) BETWEEN 1 AND 200);
ALTER TABLE contact ADD CONSTRAINT contact_e_invoice_address_pair CHECK ((e_invoice_address IS NULL) = (e_invoice_address_scheme IS NULL));

CREATE TABLE contact_person (
  id              uuid        PRIMARY KEY DEFAULT uuidv7(),
  organization_id uuid        NOT NULL REFERENCES organization (id),
  contact_id      uuid        NOT NULL,
  name            text        CHECK (length(name) BETWEEN 1 AND 200),
  department      text        CHECK (length(department) BETWEEN 1 AND 200),
  function        text        CHECK (length(function) BETWEEN 1 AND 200),
  email           text        CHECK (length(email) BETWEEN 1 AND 200),
  phone           text        CHECK (length(phone) BETWEEN 1 AND 50),
  for_invoices    boolean     NOT NULL DEFAULT false,
  for_estimates   boolean     NOT NULL DEFAULT false,
  notes           text        CHECK (length(notes) BETWEEN 1 AND 2000),
  archived_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  CHECK (name IS NOT NULL OR department IS NOT NULL),
  FOREIGN KEY (organization_id, contact_id) REFERENCES contact (organization_id, id)
);
COMMENT ON TABLE contact_person IS 'Contact persons of a contact (ADR-0071): a person or a department with its own address; not a contact of its own.';
CREATE INDEX contact_person_by_contact ON contact_person (organization_id, contact_id);

ALTER TABLE contact_person ENABLE ROW LEVEL SECURITY;
ALTER TABLE contact_person FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON contact_person USING (organization_id = app_current_org()) WITH CHECK (organization_id = app_current_org());
CREATE TRIGGER contact_person_truncate BEFORE TRUNCATE ON contact_person FOR EACH STATEMENT EXECUTE FUNCTION invoicing_reject_truncate();

GRANT SELECT, INSERT, UPDATE, DELETE ON contact_person TO marie_app;
