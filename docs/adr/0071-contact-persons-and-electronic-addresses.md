# ADR-0071: A company has contact persons, and a contact has an address for e-invoices

- Status: accepted and built (2026-12-23, four slices).
- Decided by: the owner asked for persons that belong to a company, each
  with an e-mail address of their own, and for what e-invoices need of them
  (2026-12-23) and, after reading the proposal, for slice 1 to be built
  (the same day), which settles point 1 of "For the owner": entries, not
  linked contacts. The owner then asked for slice 2 without answering points
  2 and 3, so slice 2 prints "z. Hd." and "Ihre Referenz" by default as
  proposed, and slice 3 the same way: the address for e-invoices first, the
  person in copy. Point 4 is open.
- Changes: ADR-0022 (a person of the old system that belongs to an
  organization would no longer come in as a contact of its own, section 6).

## Context

A contact is a company or a person. It has one e-mail address and one
telephone number, and nothing links one contact to another
(`packages/db/migrations/0011_invoicing.sql`, table `contact`). A larger
customer has several people the business works with, who often have nothing
to do with each other: one orders, another receives the invoice. Today the
only way to hold them is the notes field, or contacts of their own that
repeat the company's address.

Three things follow from this in the e-invoice and in sending:

- The XML of an invoice never carries the buyer's electronic address
  (BT-49): the writer can write it (`packages/einvoice/src/cii.ts`), but the
  document snapshot of the buyer holds no e-mail address. The buyer reference
  (BT-10) is in the model and never set. The contacts of seller and buyer
  (BG-6, BG-9) are not written.
- `document.send` proposes the contact's one address. An invoice for a
  company with an accounts address and an estimate for one of its employees
  need two different addresses.
- The import from sevdesk meets persons below an organization (`parent`)
  and several e-mail addresses per contact. It brings the person in as a
  separate contact with the note `contact_person_of_organisation` and keeps
  one address; the others are dropped without a count
  (`packages/import-sevdesk/src/contacts.ts`).

### What the sources say

Read on 2026-12-23. The BMF letters were read from mirrors (the ministry's
site did not answer), by a subagent; the rule files and § 11 UStG were
checked by the main session. Nothing here was reviewed by a tax advisor.

| Statement | Source | Checked |
|---|---|---|
| Germany: since 2025-01-01 every business established in Germany must be able to receive an e-invoice. An e-mail inbox is enough; no separate inbox is required. | BMF letter of 2024-10-15, Rz 40 and 62 | subagent, mirror |
| Germany: where the e-invoice is mandatory, the recipient's consent is not needed. | same, Rz 14 | subagent, mirror |
| Germany: the obligation holds only when supplier and recipient are both established in Germany. A supplier in Austria is not under it; an electronic invoice to a German customer still needs the customer's consent. | same, Rz 13 and 16 | subagent, mirror |
| Austria: an electronic invoice counts as an invoice "sofern der Empfänger dieser Art der Rechnungsausstellung zustimmt". | § 11 Abs 2 UStG 1994, RIS | main session |
| XRechnung: the buyer reference (BT-10) is mandatory (BR-DE-15), and so is the seller contact (BG-6) with name or department, telephone and e-mail (BR-DE-2, -5, -6, -7). | KoSIT, `xrechnung-schematron`, `XRechnung-UBL-validation.sch` | main session |
| XRechnung 3.0.2: the electronic addresses of seller (BT-34) and buyer (BT-49) are mandatory, each with a scheme. | specification, read by the subagent | not found as a rule in the rule files of the repository's `master`: uncertain |
| `EM` (an e-mail address) is a valid scheme of an electronic address in EN 16931. | `EN16931-CII-codes.sch` of the ConnectingEurope repository | main session |
| XRechnung: the buyer contact (BG-9) is optional and is not meant to route the invoice inside the recipient; the buyer reference does that. | specification 3.0.2 | subagent |
| Factur-X / ZUGFeRD in the profile EN 16931 (what MARIE writes): BT-34 and BT-49 are optional; if present they need a scheme. | EN 16931 rule files | subagent; the FeRD specification itself was not read |
| Whether an e-invoice may go to any known address of the customer, such as an employee's. | no rule found either way | open |
| Directive (EU) 2025/516 (ViDA): from 2030-07-01 an e-invoice that follows the standard needs no consent; member states may drop consent for domestic rules earlier. | search summaries, the text did not load | unconfirmed |

So the point the owner remembered is this: German businesses must accept
e-invoices, and an e-mail inbox counts as the way in. It does not put MARIE's
users under the German rule, and it does not remove the consent a user in
Austria needs. What it does mean in practice: German customers ask for an
e-invoice, often name one address for it, and those who take XRechnung
refuse a file without an electronic address of the buyer and a buyer
reference.

## Decision

### 1. Contact persons are entries of a contact, not contacts

A contact gets a list of contact persons, in a table of its own
(`contact_person`). An entry has:

- a name, or a department, or both (at least one): "Anna Berger", or
  "Buchhaltung" alone for a shared inbox;
- a function as free text ("Einkauf");
- an e-mail address and a telephone number, both optional;
- what it is used for by default: invoices, estimates (two switches);
- a note; and it can be archived.

The entry has no address, no VAT id, no payment terms and no role as
customer or supplier: those belong to the company. It does not appear in the
list of contacts; the search of that list finds the company by the name and
the address of its persons.

Any contact can have such entries, a supplier too, and a contact of kind
person as well (a sole proprietor with an assistant). A person who is a
customer in their own right stays an ordinary contact.

Commands: `contact_person.create`, `.update`, `.archive`, `.restore`,
`.delete` (only while no document names it), and `contact.get` returns the
list. Scopes as for contacts. The audit log holds ids and which fields
changed, not names or addresses.

### 2. A contact has an address for e-invoices and a buyer reference

Two new fields of the contact itself:

- `eInvoiceAddress` with `eInvoiceAddressScheme`: where the customer wants
  e-invoices. The scheme is `EM` (e-mail) unless the person chooses another
  of the EN 16931 list the country module offers (for example `0204`
  Leitweg-ID, `9914` Austrian VAT id, `0088` GLN). For `EM` it is also the
  first recipient when an invoice is sent.
- `buyerReference`: the reference the customer wants on every invoice
  (BT-10; a Leitweg-ID, a cost centre, a supplier number). It fills the
  field of a new invoice and can be changed there.

The existing `email` stays the general address of the contact.

### 3. A document names its contact person

A draft of an invoice or an estimate takes `contactPersonId` (optional, one
of the contact's entries) and `buyerReference` (optional). At the issue the
snapshot of the buyer freezes the person's name, department, e-mail address
and telephone number, the contact's e-invoice address with its scheme, and
the buyer reference. A later change of the person changes no issued
document.

Printed: a line "z. Hd. Anna Berger" in the address block below the company
name, and the buyer reference in the information block ("Ihre Referenz").
Both are switches of the layout, on by default; an issued document keeps
its frozen layout and does not change.

### 4. What the e-invoice carries

| Field | From |
|---|---|
| BT-49 buyer electronic address | the contact's e-invoice address; else the contact's `email` with `EM`; never the person's address |
| BT-10 buyer reference | the document |
| BG-9 buyer contact (BT-56, -57, -58) | the document's contact person |
| BG-6 seller contact (BT-41, -42, -43) | the organization profile: a new field "Ansprechperson für Rechnungen" (else the organization's name), its telephone and e-mail |

BT-49 does not take the person's address because that field says where the
buyer receives invoices as a business, and a person leaves; the person is in
BG-9, where the standard puts it.

`invoice.validate` gains warnings, no refusals: a business customer in
Germany without an e-invoice address, without a buyer reference. They are
warnings because the file MARIE writes (Factur-X, EN 16931) is valid without
them; they say what a recipient who takes XRechnung will miss.

Writing XRechnung as a format of its own is not part of this decision. With
these fields its mandatory content is at hand.

### 5. Sending

`document.send_defaults` proposes:

- an invoice: to the e-invoice address (scheme `EM`); else to the persons
  marked "invoices"; else to the document's person; else to the contact's
  `email`. The document's person stands in copy when it is not the
  recipient already.
- an estimate: to the document's person; else to the persons marked
  "estimates"; else to the contact's `email`.

The send dialog offers all addresses of the contact and its persons as
choices, with name and function, and still takes a typed address. The
consent to electronic invoices stays one per contact: the company agrees,
not each employee.

### 6. The import from the old system

- A person with `parent` whose organization comes in becomes a contact
  person of that organization. A person whose organization is missing, or
  who is named as the recipient of a document of an open year, stays a
  contact as today, with the note it has today.
- Further e-mail addresses and telephone numbers of a contact become
  entries without a name, labelled with the kind the old system gives them
  ("Rechnungsadresse", "Arbeit"); the address the old system marks for
  invoices becomes the e-invoice address. Which kinds a real export holds is
  not known.
- For an installation that imported before: a catch-up as for titles
  ("Ansprechpersonen nachholen"), which adds the entries and leaves the
  separate contacts of earlier runs in place, each named in a list with the
  choice to archive it. A contact that a document, a receipt or a series
  names is never archived by the catch-up.

### 7. Screens

- Contact page: a section "Ansprechpersonen" (add, edit, archive), and the
  two new fields under "E-Rechnung" beside the consent.
- Invoice and estimate editor: a choice "Ansprechperson" below the customer
  (with "Neue Ansprechperson" in place), and "Ihre Referenz" for invoices.
- Send dialog: as in section 5.
- Company data: "Ansprechperson für Rechnungen".
- Handbook: the pages of contacts, invoices, estimates and sending.

### 8. Slices

1. Model, commands, the section on the contact page, the two fields of the
   contact.
2. Documents: draft, snapshot, print, XML (sections 3 and 4), validation
   warnings, the validator run of `@marie/einvoice`.
3. Sending (section 5).
4. Import and catch-up (section 6).

## Alternatives

- A link between contacts (`parentId`), as the old system has it. A person
  would carry address, VAT id, roles and payment terms that mean nothing,
  would stand in the contact list and in every customer choice, and a
  document could be addressed to the person instead of the company by
  mistake. Refused.
- Several e-mail addresses on the contact, without persons. It gives the
  addresses and loses who is behind them; the line "z. Hd." and BG-9 need a
  name.
- A free text "z. Hd." on the document only. No address for sending, typed
  again on every document.
- BT-49 from the document's contact person. See section 4.

## For the owner

1. Entries of a company (section 1) or linked contacts: the proposal is
   entries.
2. Who receives an invoice by default (section 5): the address for
   e-invoices first and the person in copy, or the person first.
3. "z. Hd." and "Ihre Referenz" printed by default (section 3).
4. Whether XRechnung as an output format should follow (a decision of its
   own).

## Open

- Whether an e-invoice sent to an employee's address counts as received by
  the business: no rule found; a question for the tax advisor only if a
  customer disputes it.
- BT-49 as a mandatory field of XRechnung was read in the specification and
  not found as a rule in the rule files; to be settled with the KoSIT
  validator when XRechnung is written.
- Contact persons are personal data. A person no document names can be
  deleted; one that an issued document names stays in that document's
  snapshot for as long as the document is kept. How that sits with a request
  for erasure was not checked at a source.
- The consent in Austria once the directive of 2025 is transposed.

## As built (2026-12-23, slice 1)

Migration 0115: the table `contact_person` and the columns
`e_invoice_address`, `e_invoice_address_scheme` and `buyer_reference` of
`contact`. Commands `contact_person.create | update | archive | restore |
delete | list`; `contact.get` returns the persons that are not archived;
the search of `contact.list` finds a contact by name, department or e-mail
address of such a person. On the contact page a section
"Ansprechpersonen", in the form the group "E-Rechnung" with the address,
its kind and "Referenz des Kunden". Schemes offered: `EM`, `0204`, `9914`,
`9930`, `0088` (`E_INVOICE_ADDRESS_SCHEMES` in
`packages/invoicing/src/schemas.ts`).

Limits:

- Nothing uses the new data yet: no document names a person, the XML, the
  print and `document.send_defaults` are as before (slices 2 and 3), and
  the import brings no persons (slice 4).
- `contact_person.delete` is free while no document can name a person;
  slice 2 must add the refusal.
- `contact.update` takes the whole contact, so a caller that leaves the
  three new fields out clears them, as with every other field. An agent
  connected before sees the fields only after it reads the tool list again.
- An address of scheme `EM` is checked as an e-mail address the way the
  mail sending checks one (a domain with an umlaut is refused); an address
  of another scheme is not checked at all (no Leitweg-ID or GLN check
  digit). The e-mail address of a person is not checked.
- The audit log of the person commands holds ids and the names of changed
  fields. The audit log of `contact.create` and `contact.update` holds what
  it held before, with the new fields in it.
- The list of schemes is MARIE's choice, not the country module's
  (section 2 says otherwise).
- Seen in e2e screenshots (German, light: the page on a desktop and at
  phone width, the dialog), not in dark mode or English, not on a real
  phone or with a screen reader. The sentences were not read by the owner.

## As built (2026-12-23, slice 2)

Migration 0116: `contact_person_id` and `buyer_reference` on `document` and
`document_revision` (the document guard and the revision trigger of 0074
and 0059 with the two columns added), `invoice_contact_name` on
`organization_profile`. Drafts of invoices of every kind and of estimates
take `contactPersonId`, invoice drafts `buyerReference`
(`invoice.draft_create` without the field takes the contact's). At the
issue the buyer snapshot freezes the person and the electronic address (the
contact's address for e-invoices, else its e-mail address with `EM`). The
address block prints "z. Hd." / "Attn.", the information block "Ihre
Referenz" / "Your reference", each behind a switch of the layout that is on
where the key is missing. The XML carries BT-49, BT-10, BG-9 and, once the
seller snapshot holds "Ansprechperson für Rechnungen" (documents issued
from now on), BG-6. `contact_person.delete` is refused with
`contact_person_in_use`. The validators accept all 37 sample invoices, two
of them with a person and with a department.

Limits:

- The two warnings for a business customer in Germany
  (`buyer_electronic_address_missing`, `buyer_reference_missing`) are
  advisory: they do not hold the issue back and need no acknowledgement.
  That Germany is the country where XRechnung may be asked for is a
  function of `@marie/einvoice` (`mayDemandXRechnung`), not of a country
  module.
- BT-49 is now written for every new invoice whose contact has an e-mail
  address, also without an address for e-invoices (section 4). An invoice
  issued before has none, also when it is reopened and its contact was not
  touched: the snapshot is taken again at the next issue.
- An archived person cannot be newly chosen (`contact_person_archived`); a
  copy, a conversion of an estimate and a final invoice drop an archived
  person. A conversion takes the contact's reference, since an estimate
  holds none.
- The delete is refused also when only an earlier revision of a document
  names the person.
- Changing the customer in the editor clears the person, and replaces a
  reference that still equals the previous customer's.
- A person with a name and a department prints the name only; BT-56 takes
  the name, else the department.
- The reader of received e-invoices was not tried with the new contact
  blocks (it parsed BG-6 and BG-9 before). The buyer reference of an
  estimate does not exist. `document.send_defaults` is as before (slice 3).
- No e2e of an estimate with a person; no component test of the two layout
  switches and of the company field; seen in e2e screenshots (German,
  light), not on a phone, in dark mode or in English; the PDF was looked at
  in a preview picture only. The sentences were not read by the owner.

## As built (2026-12-23, slice 3)

No migration. `document.send.defaults` returns `to`, `cc`, `toSource` and
`choices` by the rules of section 5
(`packages/invoicing/src/mail-recipients.ts`); the send dialog starts with
the proposal, says in a sentence where it came from, and offers every
other address of the contact and its persons with a button for "An" and
one for "Kopie".

Limits:

- Contact and persons are read as they are on the day of sending. A
  person that is archived or has no address is never proposed, the
  document's person included, and the address a person had at the issue is
  not used in its place (the person may have left). The snapshot's address
  is so far used by the XML only.
- An address for e-invoices of another scheme than `EM` gives no
  recipient; the next rule applies.
- At most ten proposed recipients (the limit of `document.send`); the
  rest stand among the choices.
- `document.send` applies no defaults by itself: an agent passes `to` and
  `cc`.
- The proposed addresses are not checked for their form (the e-mail
  address of a person is not validated when stored); the dialog refuses a
  wrong one when sending.
- Cancellation documents follow the rule of invoices. No e2e of an
  estimate; seen in e2e screenshots (German, light, desktop and phone
  width), not with a screen reader, on a real phone or in English; no mail
  was sent through a real mail server. The sentences were not read by the
  owner.

## As built (2026-12-23, slice 4)

Migration 0117: an external reference may point to a `contact_person` (the
entry an import made) and to a `contact_person_kept` (a person of an
organization that stayed a contact, so that no later run makes an entry of
it). The plan turns a person with `parent` into a contact person of its
organization unless an invoice, an estimate or an archived invoice names
it or the organization does not come in; further e-mail addresses and
telephone numbers become entries without a name, labelled with the name
the key table of the export gives their kind ("Weitere Adresse" without
one); an e-mail address of a kind whose name or code says invoice becomes
the address for e-invoices; `buyerReference` of the old contact is taken.
The report counts all of it. Catch-up on the step "Import starten":
`import_draft.contact_persons` and `import_draft.add_contact_persons`
(over `import.contact_details_missing` and `import.add_contact_details`),
with the list of persons that earlier runs made contacts of their own and
"Archivieren" for those no document names.

Limits:

- `communicationWayKeys.json`, the `key` of a communication way and
  `buyerReference` of a contact are known from the public API description
  of the old system only; no real export was read for them, and the
  catch-up never ran with one. An export fetched before may lack the key
  table (then every further address is "Weitere Adresse" and none is the
  address for e-invoices) until it is fetched again.
- The kind for invoices and fax are recognised by words in the key's name
  or code ("rechnung", "invoic", "fax"), in German and English only.
- The old system has no function or department of a person: an entry of a
  person has a name, an e-mail address and a telephone number. The further
  addresses of a person that becomes an entry are left out (counted).
- A later ordinary run adds missing entries too, but sets the address for
  e-invoices and the reference only through the catch-up, and only where
  the contact has none.
- An entry made by hand with the name of the person counts as that person.
- "Named" means invoices, estimates and the archive of invoices; a receipt
  and a series hold no contact. The catch-up archives nothing, and
  archiving a contact from its list asks no question.
- The list command needs `contacts:read`, since it returns names.
- No e2e of the catch-up and no screenshot of its block; the sentences were
  not read by the owner.
