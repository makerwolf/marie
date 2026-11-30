# Spike 0024: Outgoing invoices, server side

- Date: 2026-11-26
- Question: can MARIE issue legally complete outgoing invoices (draft, check, number, PDF with e-invoice data, cancel),
  and book the income under cash-basis accounting when the money arrives, with the invoice linked to the books, without any
  screen yet?
- **Result: yes.** Commands, database rules, the Austrian rules and the page layout are in place and tested. The screens
  come next and are built against the commands described in section 7.

Everything legal below was read at RIS (<https://www.ris.bka.gv.at>, consolidated law, "tagesaktuelle Fassung") on
**2026-11-26**. Nothing is reviewed by a tax advisor (`reviewedByTaxAdvisor: false` on every rule).

## 1. What was built

| Part | Where |
|---|---|
| Country interface: `tax.resolve`, `invoiceRules.{validate, requiredNotes, simplified, numbering, defaultIncomeAccount}`, `identifiers.validate`, `invoiceTexts.labels`, three conformance fixture kinds | `packages/country-api` |
| Austrian rules, resolver, notes, identifiers, texts (de-AT, en), fixtures | `packages/country-at/src/invoicing*.ts` |
| Country-neutral domain: totals, numbering, snapshots, repository ports, in-memory repositories, commands | `packages/invoicing` (new, guarded by `scripts/check-boundaries.mjs` like `ledger` and `receipts`) |
| PostgreSQL: migration `0011_invoicing.sql`, repositories, file locator | `packages/db` |
| Page layout (DIN 5008 form B), EN 16931 additions (line allowance, service period, preceding invoice) | `packages/einvoice` |
| Shared apportioning (`takePayment`, `apportion`), moved out of the sevdesk importer | `packages/core` |
| Reading a file of any owner (`readFileContent`, `FILE_LOCATOR`), file access log for documents | `packages/files`, `packages/db` |
| Registration, preview endpoint, download of issued PDFs | `packages/server` |
| Small fixes: port in use, consent page | `packages/server`, `packages/auth-server` |

`@marie/einvoice` stays free of persistence and country knowledge: it gets a `PrintableInvoice` (all words and address lines
already resolved) and an optional EN 16931 `Invoice`. The composition root hands the real renderer to the invoicing commands
(`InvoiceRenderer` port), tests hand a failing one.

## 2. State machine

```
            invoice.draft.create / update
                     |
                  [draft]  --discard (row deleted, it had no number)
                     |
                invoice.issue   (irreversible; legal check, number, snapshots, PDF, file)
                     |
                 [issued] --------------------------------- invoice.cancel (no payment on it) --> [cancelled]
                     | journal.post of a payment entry                                           (+ cancellation document, status issued)
               [partly_paid]   <--- journal.reverse / journal.draft.discard of a payment: back
                     |
                  [paid]
```

- `partly_paid` and `paid` are **derived from posted payment entries and kept in sync by the database**, the way a receipt's
  `booked` state follows its entry (0007): posting the entry marks the payment row `posted` (counted); discarding the draft
  deletes the payment row; a posted reversal marks it `reversed`. A trigger on `document` refuses any status that does not
  match the posted payments, so the status cannot be set by hand, by the application role or by anyone else.
- `overdue` is **not stored**: `invoice.get` and `invoice.list` derive it from the due date and today for `issued` and
  `partly_paid`.
- Frozen at the moment of issue, by trigger: the row, its lines and all snapshots. Only `status` moves afterwards. Issued
  documents are never deleted, truncated or edited (tested with raw SQL as the application role and as superuser).
- A cancellation document is created as a draft, issued with its own number, linked by `document_link` (`cancels`) and the
  database then sets the invoice to `cancelled` in the same statement. The link can only be made between an issued
  cancellation and an issued, **unpaid** invoice.

## 3. Numbering

- `number_sequence` rows per organization and scope (`invoice`, `cancellation`; the schema also allows the other document
  types). Pattern `{YYYY}-{seq:4}` style: literals, `{YYYY}`, `{YY}`, exactly one `{seq:N}`; reset `never` or `yearly`.
  A yearly restart needs the year in the pattern (otherwise numbers would repeat). Allowed characters and length come from
  the country module (`numbering()`).
- **Gapless**: the application role cannot update the counter. `document_allocate_number()` (a definer function) locks the
  sequence row (`FOR UPDATE`) and moves the counter; the lock is held until the transaction ends, so concurrent issues queue
  and a rollback (failed render, any error) gives the number back. A trigger on `document` accepts the issue only with the
  number that was just taken (value, year, formatted text). Tested: 16 concurrent issues, 4 of them failing, give 12 numbers
  without gap or repeat; a failed render leaves the counter where it was.
- Defaults, created with the first document of the kind: invoices `{YYYY}-{seq:4}` yearly (`2026-0001`), cancellations
  `ST-{YYYY}-{seq:4}` yearly (`ST-2026-0001`). `number_sequence.set` (scope `invoices:issue`, risk `irreversible`) changes
  pattern, restart rule and next value (to continue the numbers of an earlier system); the next value must lie above every
  value already issued (in the current year for a yearly restart).
- The issue date decides the year. An issue date in an earlier year than the last number's year is refused (yearly series).
- **Cancellation: a separate series.** REQUIREMENTS_AT 6.4 and UStR Rz 1548 to 1552 (not re-read here, see "Unverified") say
  that several number ranges are fine when each number identifies one invoice. A separate series keeps the invoice series free
  of storno numbers and every series consecutive; the cancellation names the original's number and date. Whether gaps are
  allowed at all stays Q-40 (the design avoids them rather than answering it).

## 4. How the amounts are computed

One function, `computeDocumentAmounts` (`packages/invoicing/src/totals.ts`), integers only, rounding half away from zero:

1. Quantities are thousandths (1.5 hours is 1500, up to 3 decimal places); prices are minor units per unit.
2. A **gross** price is converted to a net unit price first: `round(gross x 10000 / (10000 + rate))`. With gross prices the
   document total can therefore differ by a few cents from `quantity x entered price`; the net unit price is what the
   e-invoice carries.
3. `base = round(quantity x net unit price / 1000)`; discount = `round(base x basis points / 10000)` or an absolute amount
   (converted to net like a gross price); `net = base - discount`.
4. Tax is computed **per tax code and rate on the sum of the line nets** (EN 16931 BR-CO-17), not per line.
5. To book and to pay line by line, a group's tax is spread over its lines in proportion to their nets (largest remainder,
   ties to the earlier line): every line has `net + tax = gross`, the lines of a group add up to the group's tax, the lines add
   up to the document.
6. Payments: a payment takes its share of every line **from what is still open of it** in proportion (`takePayment`, the
   algorithm of the sevdesk importer, now in `@marie/core`): remainder by largest fraction, ties to the earlier position, the
   tax of a line part is the open tax in the same proportion, the last payment takes exactly what is open. So the payments'
   lines add up to the invoice exactly, per line and per tax code.

Worked example (net prices):

| Line | Quantity | Unit price | Discount | Net | Rate |
|---|---|---|---|---|---|
| 1 | 1.5 | 120.00 | 10 % | 180.00 - 18.00 = **162.00** | 20 % |
| 2 | 3 | 33.33 | | **99.99** | 20 % |
| 3 | 1 | 50.00 | | **50.00** | 10 % |

20 % group: net 261.99, tax `round(261.99 x 0.2) = round(52.398) = 52.40`, spread 32.40 / 20.00 over lines 1 and 2 (the
unrounded shares are 32.402 and 19.998; largest remainder gives the extra cent to line 2). 10 % group: 5.00. Document: net
311.99, tax 57.40, gross 369.39. Paying 200.00 first takes about 54 % of the open gross of each line (largest remainder
for the odd cents); paying the remaining 169.39 takes exactly what is left of every line, so the two payments together equal the
lines to the cent. This example is a unit test, and 300 random documents (both price modes, 0 to 9 lines, discounts, all Austrian
rates, random splits into payments) are checked for: lines add up to rate sums and document; the e-invoice computed by
`@marie/einvoice` from the same lines gives the same line nets, tax per rate and total; the payment parts add up to every
line and to the tax per code. The posting policy then books each payment per (income account, tax code); a difference of
more than one minor unit between the allocated tax and `rate x net` of a booking line comes back as a warning of the
posting policy, never as an error.

## 5. The legal contents encoded

Each rule is in `packages/country-at/src/invoicing.ts` with a `SourceRef` whose citation holds the decisive German sentence;
`checkedOn` is 2026-11-26. URLs are `https://www.ris.bka.gv.at/NormDokument.wxe?Abfrage=Bundesnormen&Gesetzesnummer=10004873&Paragraf=<n>`
for the UStG (BAO: `Gesetzesnummer=10003940`). Severity: error blocks issuing, warning needs the user's acknowledgement.

| Rule in MARIE | Provision | Decisive sentence (German, as read) |
|---|---|---|
| `seller.address` error: name and address of the supplier | § 11 Abs 1 Z 3 lit a (Paragraf=11) | "den Namen und die Anschrift des liefernden oder leistenden Unternehmers" |
| `buyer.address` error (full invoice only): name and address of the recipient | § 11 Abs 1 Z 3 lit b | "den Namen und die Anschrift des Abnehmers der Lieferung oder des Empfängers der sonstigen Leistung" |
| `buyer.vatId` warning above 10 000 Euro to a business without VAT ID on record | § 11 Abs 1 Z 3 lit b | "Bei Rechnungen, deren Gesamtbetrag 10 000 Euro übersteigt, ist weiters die dem Leistungsempfänger vom Finanzamt erteilte Umsatzsteuer-Identifikationsnummer anzugeben" (warning only: MARIE cannot know whether the recipient has one) |
| `lines[i].description` error | § 11 Abs 1 Z 3 lit c | "die Menge und die handelsübliche Bezeichnung der gelieferten Gegenstände oder die Art und den Umfang der sonstigen Leistung" |
| `service` error: day or period of the supply | § 11 Abs 1 Z 3 lit d | "den Tag der Lieferung oder der sonstigen Leistung oder den Zeitraum, über den sich die sonstige Leistung erstreckt" |
| Net amount per rate, rate, exemption note (notes, totals per rate) | § 11 Abs 1 Z 3 lit e; Abs 5 | "das Entgelt für die Lieferung oder sonstige Leistung (§ 4) und den anzuwendenden Steuersatz, im Falle einer Steuerbefreiung einen Hinweis, dass für diese Lieferung oder sonstige Leistung eine Steuerbefreiung gilt"; Abs 5: "sind die Entgelte und Steuerbeträge nach Steuersätzen zu trennen" |
| `issueDate` error | § 11 Abs 1 Z 3 lit g | "das Ausstellungsdatum" |
| Numbering constraints (unique, consecutive within a series, several series allowed) | § 11 Abs 1 Z 3 lit h | "eine fortlaufende Nummer mit einer oder mehreren Zahlenreihen, die zur Identifizierung der Rechnung einmalig vergeben wird" |
| `seller.vatId`: error for a business recipient, warning otherwise, under standard taxation with taxable lines | § 11 Abs 1 Z 3 lit i | "soweit der Unternehmer im Inland Lieferungen oder sonstige Leistungen erbringt, für die das Recht auf Vorsteuerabzug besteht, die dem Unternehmer vom Finanzamt erteilte Umsatzsteuer-Identifikationsnummer" |
| `issueDate` warning: issued more than six months after the supply | § 11 Abs 1 Z 1 | "Der Unternehmer hat seiner Verpflichtung zur Rechnungsausstellung innerhalb von sechs Monaten nach Ausführung des Umsatzes nachzukommen." |
| `issueDate` warning for an EU service where the recipient owes the tax: by the 15th of the following month | § 11 Abs 1 Z 2 | "spätestens am fünfzehnten Tag des Kalendermonates, der auf den Kalendermonat folgt, in dem die sonstige Leistung ausgeführt worden ist" |
| `buyer.vatId` error and recipient-liability note for the EU-service code; no tax shown | § 11 Abs 1a | "hat er in den Rechnungen die Umsatzsteuer-Identifikationsnummer des Leistungsempfängers anzugeben und auf die Steuerschuldnerschaft des Leistungsempfängers hinzuweisen. Die Vorschrift über den gesonderten Steuerausweis in einer Rechnung ist nicht anzuwenden." and "Dies gilt auch, wenn der Unternehmer Lieferungen oder sonstige Leistungen im übrigen Gemeinschaftsgebiet ausführt, für die eine Verpflichtung zur Rechnungsausstellung nach Abs. 1 besteht." |
| Simplified invoice: total up to 400 Euro (gross) or small business; never when the recipient is liable in another member state | § 11 Abs 6 | "Bei Rechnungen, deren Gesamtbetrag 400 Euro nicht übersteigt oder die von einem Unternehmer ausgestellt werden, der die Steuerbefreiung in § 6 Abs. 1 Z 27 in Anspruch nimmt, genügen neben dem Ausstellungsdatum folgende Angaben"; "ist eine vereinfachte Rechnungsausstellung ausgeschlossen" |
| `lines[i].tax` error: a small business shows no tax | § 11 Abs 12 | "so schuldet er diesen Betrag auf Grund der Rechnung, ausgenommen er berichtigt die Rechnung" |
| Resolver: small-business scheme gives the exemption code and note | § 6 Abs 1 Z 27 (Paragraf=6) | "die Umsätze der Kleinunternehmer" |
| Resolver: service to a business with VAT ID in another EU state gives `AT:vat.out_of_scope.eu_b2b_service` | § 3a Abs 6 (Paragraf=3a) | "wird vorbehaltlich der Abs. 8 bis 16 und Art. 3a an dem Ort ausgeführt, von dem aus der Empfänger sein Unternehmen betreibt" |
| Resolver: domestic supply, 20 % default, other rates as alternatives | § 10 Abs 1 (Paragraf=10) | "Die Steuer beträgt für jeden steuerpflichtigen Umsatz 20% der Bemessungsgrundlage" |
| `retention.retainUntil('issued_invoice')`: seven years, to the end of the calendar year | § 11 Abs 2 (copy of the invoice, "sieben Jahre aufzubewahren"); § 132 Abs 1 BAO (Paragraf=132) | "Diese Fristen laufen ... vom Schluß des Kalenderjahres" |

EU member states (27) come from <https://european-union.europa.eu/principles-countries-history/eu-countries_en> (both
pages, read 2026-11-26).

**Notes printed on invoices** (a text MARIE proposes; the law prescribes none; `wordingNeedsReview: true`, kept per locale in
the module):

- `AT:invoice_note.small_business`: de-AT "Umsatzsteuerfrei aufgrund der Kleinunternehmerregelung." / en "Exempt from VAT
  under the small-business scheme."
- `AT:invoice_note.recipient_liable`: de-AT "Steuerschuldnerschaft des Leistungsempfängers (Reverse Charge). USt-IdNr. des
  Leistungsempfängers: <ID>" / en "Reverse charge: the recipient is liable for the VAT. Recipient's VAT ID: <ID>".

**EN 16931 categories** (Q-13 stays open): `S` on the five rate codes (the code list's "standard rate"; used for every rate
above zero); `E` on `AT:vat.exempt.small_business` and `AE` on `AT:vat.out_of_scope.eu_b2b_service`, each marked in the
module as "validated technically (spike 0001), tax classification to be confirmed (Q-13)". The reverse-charge purchase code,
the intra-community acquisition and the non-deductible input code have no category. An invoice whose lines use a code without
a category, or whose seller has neither VAT ID nor tax number (BR-CO-26), is issued as a plain PDF/A-3 without the XML;
`embeddedXml: false` and `xmlSkippedReason` say why, and `invoice.validate` shows it before issuing.

## 6. Unverified (not encoded as a rule)

- **Format of the Austrian UID and of the Steuernummer.** No official source was opened (the BMF PDF on UID numbers could not
  be read; USP and WKO pages name "ATU" plus eight digits). `identifiers.validate` checks syntax only, `formatVerified` is
  always `false`, MARIE shows a hint and never refuses. **No check digit** is verified: no official algorithm was found. The
  tax number is accepted if it looks like 3 to 30 plain characters.
- **VIES / ZM**: no online check. Periods and deadlines of the Zusammenfassende Meldung (Q-12) are not encoded.
- **Rates 13 %, 10 %, 4.9 %, 19 %**: offered as alternatives from the existing tax-code data (REQUIREMENTS_AT 3.1); this
  session re-read § 10 Abs 1, 1a, 2 and 3 only in part (Abs 1: 20 %; Abs 1a: 4.9 %; Abs 2: 10 %; Abs 3: 13 %); Abs 4 (19 %
  in Jungholz and Mittelberg) was not read again.
- **Gaps in the number series, and separate series per document type** (UStR Rz 1548 to 1552): the guidelines were not
  opened; REQUIREMENTS_AT 13 and Q-40 are the source. Not encoded as a rule.
- **Content of a cancellation document**: REQUIREMENTS_AT 6.5 and UStR Rz 1533 (a correction names the original invoice); the
  guidelines were not opened and § 11 has no rule on the form. MARIE names number and date of the original and mirrors its
  lines as a product decision, not as a legal rule. How a cancellation is written as EN 16931 (here: credit note 381 with
  positive amounts and the preceding invoice) is not confirmed (Q-13 in spirit).
- **Customers outside the EU, private customers abroad, goods across borders**: no rule, no suggestion (the resolver says
  "No verified rule for this case"; the user picks a code by hand and acknowledges a warning).
- **Whether a company or a person is a business** is taken from the contact's kind (company or person); a sole proprietor
  entered as a person counts as a private customer. A better flag per contact is an open point.
- **§ 11 Abs 2, electronic invoices need the recipient's consent**: the consent flag and date are stored on the contact, but
  issuing is not blocked without it (the PDF is also a paper-style invoice).
- **Tax point of cancellation** and anything about advance payments (§ 11 Abs 1 Z 4) are not handled.

## 7. API description for the frontend

All commands go through `POST /api/commands/<name>` (body: the input as JSON; answer: the output, or an error with
`reason` and `code`). The catalog and the typed client are generated (`pnpm web:generate`). Business refusals are HTTP 422
with `error.reason = "domain_error"` and the codes below; missing scope is 403; malformed input is 400.

### Scopes and risk

| Scope | Commands | Risk |
|---|---|---|
| `contacts:read` | `contact.get`, `contact.list` | read |
| `contacts:write` | `contact.create`, `contact.update`, `contact.archive` | draft |
| `invoices:read` | `organization_profile.get`, `number_sequence.list`, `invoice.get`, `invoice.list`, `invoice.validate`, `invoice.preview` | read |
| `invoices:write` | `organization_profile.set`, `invoice.draft.create`, `invoice.draft.update`, `invoice.draft.discard` | draft |
| `invoices:issue` | `invoice.issue`, `invoice.cancel`, `number_sequence.set` | irreversible (an agent always waits for a human) |
| `ledger:write` | `invoice.record_payment` (a draft entry, like `booking.record_income`) | draft |
| `files:read` | `invoice.get_file` | read |

Owners and members hold all of them; the read-only accountant holds `contacts:read`, `invoices:read` and `files:read`.

### Commands

- `organization_profile.get {includeHistory?}` returns `{current | null, history, missing[]}`; `organization_profile.set {legalName,
  addressLine1, addressLine2?, postalCode, city, country, vatId?, taxNumber?, email?, phone?, web?, bankAccountHolder?, iban?, bic?,
  companyRegisterNumber?, invoiceFooterText?, defaultPaymentDays?, defaultIncomeAccountId?}` returns `{profile, hints[]}`
  (identifier format hints). It writes a new version; the old one stays as history.
- `contact.create` / `contact.update {id, ...}` take `{kind: company|person, name, addressLine1?, addressLine2?, postalCode?,
  city?, country?, email?, phone?, vatId?, isCustomer, isSupplier, defaultPaymentDays?, defaultLanguage? (de-AT|en),
  eInvoiceConsent, eInvoiceConsentDate?, notes?}` and return `{contact, hints[]}`; `contact.archive {id, archived?}`;
  `contact.get {id}` returns `{contact, inUse}`; `contact.list {search?, isCustomer?, isSupplier?, includeArchived?, limit, after?}`
  returns `{contacts, next}` (search in name or VAT ID; page with `after = {name, id}` of the last row).
- `invoice.draft.create {contactId, issueDate?, serviceFrom?, serviceTo?, dueDate?, paymentDays?, language?, priceMode?
  (net|gross), headerText?, footerText?, paymentTerms?, lines[]}`; a line is `{description, quantity ("1.5", up to 3
  decimals), unit (piece|hour|day|month|flat|km|set), unitPrice (minor units), discountBp? | discountAmount?, accountId?,
  taxCodeKey?}`. Defaults: issue date today, service period = issue date, due date from `paymentDays`, the contact's or the
  organization's term, language from the contact, tax code from the resolver for this customer and supply date, income
  account = the organization's default or the module's account for services. Output: the document (below).
- `invoice.draft.update {id, <any header field>, lines?}` (lines replace the earlier ones; everything is recomputed),
  `invoice.draft.discard {id}`.
- `invoice.get {id}` returns `{document, issues[], numberToBe}`; issues are only computed for drafts.
- `invoice.list {status? (draft|issued|partly_paid|paid|cancelled|overdue), type?, contactId?, from?, to?, limit, afterId?}`
  returns `{documents[], nextAfterId}`, newest first, each row with totals, `paidAmount`, `openAmount`, `overdue`.
- `invoice.validate {id}` returns `{issues[], canIssue, requiredNotes[], simplified, numberToBe, embeddedXml,
  xmlSkippedReason}`. An issue is `{id, severity, path, messageKey, message{de-AT,en}, source{citation,url,checkedOn,
  reviewedByTaxAdvisor} | null}`; `id` is `messageKey@path`. A `source` of `null` is a technical check of MARIE.
- `invoice.issue {id, acknowledgedWarnings[]}` returns the issued document. Errors: `validation_failed` (message lists the
  errors), `warnings_not_acknowledged` (message lists the ids still to acknowledge), `render_failed`, `profile_missing`,
  `number_sequence_invalid`, `number_conflict`, `frozen`.
- `invoice.cancel {id, reason?, issueDate?, acknowledgedWarnings[]}` returns `{cancellation, original}`. Errors:
  `has_payments` (message explains the order: `journal.reverse` for posted entries or `journal.draft.discard` for drafts, then
  cancel), `already_cancelled`, `wrong_status`.
- `invoice.import_issued {runId?, sourceSystem, sourceKind, sourceId, number, contactId | null, buyerAddress | null, issueDate, serviceFrom,
  serviceTo, dueDate | null, currency, language?, headerText | null, footerText | null, lines[], totals, relatesTo, pdfBase64?,
  importedAs?: "advance_invoice"}` (scope `import:write`) returns `{id, created, number, status, fileStored, fileShared,
  retentionBasis, retentionExpired}`; `importedAs` is returned on the document as `importedAs: "advance_invoice" | null`.
- `invoice.import_cancellation {runId?, sourceSystem, sourceKind, sourceId, invoiceId, number (max 100), issueDate, language? (default
  de-AT), headerText? | null, footerText? | null, relatesTo? (default issueDate), pdfBase64?}` (scope `import:write`, risk
  `irreversible`) returns `{cancellation, original, created}` (two documents, as `invoice.cancel` does). Errors: `not_imported`,
  `has_payments`, `already_cancelled`, `wrong_status`, `invalid_input` (dated before the invoice, or not a PDF), `number_conflict`,
  `not_found`, `nothing_to_cancel`.
- `invoice.record_payment {id, paymentDate, amount (gross minor units), account: bank|cash}` returns `{document, payment,
  entry (draft), warnings[]}`. Then `journal.post {id: entry.id}`. Errors: `overpayment`, `wrong_status`, `period_filed`
  (message names the submitted period and says to start a correction with `vat_return.start_correction`), plus the posting
  policy's codes (`no_tax_profile`, `outside_knowledge`, ...).
- `invoice.get_file {id}` (base64, logged) and the HTTP download below.
- `number_sequence.list`, `number_sequence.set {scope: invoice|cancellation, pattern, reset, nextValue}`.

### The document

`{id, type, status, overdue, number | null, contactId, contactName, issueDate, serviceFrom, serviceTo, dueDate, currency,
language, priceMode, headerText, footerText, paymentTerms, totals{net, tax, gross, byRate[{taxCodeKey, rateBp, net, tax}]},
paidAmount, openAmount, lines[{position, description, quantity, quantityMilli, unit, unitPrice, discountBp, discountAmount,
accountId, taxCodeKey, rateBp, unitPriceNet, discountNet, net, tax, gross}], organizationSnapshot, contactSnapshot,
taxProfileSnapshot{scheme, vatBasis}, legalNotes[{key, texts{de-AT,en}, wordingNeedsReview}], acknowledgedWarnings,
pdfFileId, contentHash, embeddedXml, xmlSkippedReason, issuedAt, payments[{id, journalEntryId, paymentDate, amount, role,
state: draft|posted|reversed, allocation[]}], links[{fromDocumentId, toDocumentId, relation, fromNumber, toNumber}], createdAt}`.
The snapshots are `null` on a draft. Money is integer minor units; dates are `YYYY-MM-DD`.

### Bytes

- **Draft preview**: `GET /api/invoices/<id>/preview.pdf` (needs `invoices:read`) renders the draft **on demand**, marked
  ENTWURF/DRAFT, without a number, and streams it (`Content-Type: application/pdf`, `Cache-Control: private, no-store`, CSP
  `sandbox`, `X-Frame-Options: SAMEORIGIN`: it can be framed by the app). **Nothing is stored**: every request renders again,
  so there is nothing to clean up and no draft data outlives the request. The same bytes come from the command
  `invoice.preview {id}` (base64) for agents. Not logged in the file access log (nothing is stored; the preview is of data the
  caller may read through `invoice.get`). A document that is not a draft answers 422 `wrong_status`.
- **Issued PDF**: `GET /api/files/<pdfFileId>` (needs `files:read`), served inline with the receipt endpoint's headers, ETag =
  SHA-256; every read is written to the file access log (`file_access.list` entries now have `receiptId` **or** `documentId`).
- The PDF is deterministic: the same snapshot gives the same bytes (creation date = issue date at 12:00 UTC), so
  `contentHash` can be reproduced.

### Errors the screens should expect (`code`)

`not_found`, `contact_not_found`, `contact_archived`, `account_not_found`, `wrong_status`, `frozen`, `invalid_input`,
`invalid_line`, `tax_code_not_allowed` (the message says why, including the resolver's "no verified rule" reason),
`profile_missing`, `validation_failed`, `warnings_not_acknowledged`, `render_failed`, `number_sequence_invalid`,
`number_conflict`, `has_payments`, `already_cancelled`, `nothing_to_cancel`, `overpayment`, `invalid_payment`, `period_filed`,
`foreign_currency_unsupported`, `outside_knowledge` (a date outside the module's years), `file_not_found`, `imported_document` (an invoice issued in another system cannot be reopened), `imported_without_contact` (it has no contact, so no cancellation document can be made for it). `not_imported` (a cancellation document issued in another system can only cancel an imported invoice).

### What a held `invoice.issue` shows a human

For an agent, `invoice.issue` and `invoice.cancel` wait for approval. The pending action's `preview.wouldIssue` has
`numberToBe`, `recipient{name, addressLines, vatId}`, `totals`, `requiredNotes` (texts per locale), `issues`, `canIssue`,
`simplified`, `embeddedXml`, dates and language; `preview.wouldCancel` names the original and the number to be.

## 8. Page layout

DIN 5008 form B, which Austrian window envelopes follow closely enough (ÖNORM A 1080 gives the same left margin and similar
window positions; not checked against the standard text): left margin 20 mm; the sender's one-line return address 7 pt at 45 mm
from the top; the recipient block from 50 mm, 85 mm wide; the information block (number, dates, service period, customer VAT
ID, own VAT ID and tax number) at 125 mm from the left; the title at about 98.5 mm or below the information block; fold marks at
105 mm and 210 mm and the punch mark at 148.5 mm; footer at 770 pt with identity, contact and register data in three columns
and "page n/m". Table: position, description (a discount is printed under it), quantity, unit, unit price, rate, amount; the header
repeats on every page; at a page break "Übertrag" / "Übertrag von Seite n" lines carry the running sum. Totals per rate (net,
VAT), total, legal notes, payment terms and bank details with the invoice number as payment reference. German and English texts
come from the country module (`invoiceTexts.labels`); the writer holds no wording. Amounts and dates follow the document's
locale. Embedded fonts (Inter, OFL-1.1) as in spike 0001; no logo.

**Validation.** `pnpm --filter @marie/einvoice validate` (Mustang 2.26.0, veraPDF flavour 3b and the EN 16931 rules) now also
renders the product layout and passed for all of: domestic, EU reverse charge, small business, two rates with a line allowance
and a service period, a cancellation as credit note 381 with the preceding invoice, and a 64-line invoice over four pages.
The script takes `MARIE_TOOLS_DIR` (the directory holding the Mustang jar; default `.tools` at the repository root) and
`MARIE_VALIDATE_OUT`. Run on 2026-11-26 from this worktree with the jar of the main checkout (read only).

## 9. Not built

Estimates, deposit and final invoices, credit notes other than the full cancellation, recurring invoices, dunning and late
interest, sending by e-mail, a logo, an item catalogue, VIES check, Peppol and ebInterface, foreign currency (an invoice
in another currency is refused with `foreign_currency_unsupported`), invoice texts beyond German and English, a
number-sequence screen's helpers (only `list`/`set`), the activity list of connected agents does not yet link an invoice
(`activitySubject` knows journal entries and receipts only), and the Zusammenfassende Meldung list for EU services (the code
`AT:vat.out_of_scope.eu_b2b_service` marks the lines; the report itself is later).

## 10. Open points

- A flag "business or private" per contact instead of deriving it from `kind`.
- Gross price mode: converting the unit price first means the total can differ by cents from the typed prices; an alternative
  is to carry the rounding difference as an allowance. Decide with the first real gross-price invoice.
- A contact's address is one block; several addresses (billing and delivery) are not modelled.
- The default income account for goods; the module returns one for services only.
- The `quantity` of a cancellation line is negative and its `discountNet` negative; the screens should show the document as
  a mirror (they get `type: cancellation`).
- Payments in the tax period of a small-business switch, advance payments and the tax point of invoices in the accrual basis.
- The preview endpoint renders per request; with many pages and slow disks a short in-memory cache could be added.
- `journal.draft.create` accepted any `documentId`; a foreign key (same organization) now refuses an unknown one, legacy
  rows are not validated (`NOT VALID`, as 0007 did for receipts: no command wrote a document id before).

## 11. Questions for the tax advisor

These add to `docs/TAX_ADVISOR_QUESTIONS.md` (not edited here); Q-10 to Q-13 and Q-40 stay open and are not answered by
this work.

1. Wording of the two notes (small-business exemption; recipient liability with the recipient's VAT ID): sufficient?
2. A cancellation document: its own series (`ST-...`), the mirrored negative lines, the reference to the original, and as
   EN 16931 a credit note (381) with positive amounts: correct, or must a cancellation be a corrected invoice (384)?
3. May the simplified invoice be used for a sale to a business up to 400 Euro (the invoice then has no recipient address)?
   MARIE allows it (§ 11 Abs 6) but still asks for the recipient's name in the contact.
4. Is a warning (not an error) the right strength for a missing recipient VAT ID above 10 000 Euro?
5. Gross price entry: conversion to the net unit price before multiplying (section 4): acceptable for the document and the
   e-invoice?
6. Tax point of a payment that arrives after the supply for a service period across a rate change; MARIE uses the end of
   the service period as the supply date (the date that selects the rate).
7. Invoices to private customers in other member states and to customers outside the EU: which codes and notes (Q-11).

## Checked by the main session

On 2026-11-26: `pnpm check` (1533 tests), `pnpm test:db` (433) and
`pnpm test:e2e` (33) repeated in the worktree, all green. After the merge the
validation script was run in the main checkout: all 11 rendered samples are
valid (PDF/A-3b and EN 16931 rules, Mustang 2.26.0). Eight of the quoted
sentences of § 11 UStG were found word for word in the consolidated text at
RIS (Abs 1 Z 1 six months, Z 2 fifteenth day, Z 3 lit b 10 000 Euro, lit h
numbering, Abs 1a recipient liability, Abs 2 seven years, Abs 6 400 Euro and
the exclusion of the simplified invoice). The other provisions in the table
(§ 3a, § 6, § 10, § 132 BAO, the remaining letters of § 11 Abs 1 Z 3) were
not re-read by the main session. One rendered sample was looked at.

## Update 2026-11-29: refunds (ADR-0021)

`invoice.record_refund` records money paid back to the customer on a paid or
partly paid invoice: a draft entry with negative income lines (each line's
share of what was paid), a payment row with a negative amount, the tax point
on the refund date (§ 16 Abs 1 and 3 UStG). Migration 0020: the status
follows the net of the posted rows; a refund cannot exceed what posted
payments less refunds cover; a payment that was paid back cannot be reversed
before the refund; an invoice whose rows net to zero can be cancelled.
Reopening stays blocked by any non-reversed row. `bank_transaction.match`
takes `{invoiceId, refund: true}` for a debit; there are no suggestions for
it yet. The screen has a "Rückzahlung erfassen" action; there is no
Playwright test for it yet.

## Update 2026-11-30: invoices issued in another system (ADR-0022, section 3)

A person who switches while a year is running has invoices that the old
system issued and that are still open. `invoice.import_issued` (scope
`import:write`, risk `irreversible`; see the notes on the import, spike 0017,
rules 63 to 72) brings one in as an **issued invoice of origin `import`**:

- the number is the one of the old system, as it is; nothing is taken from a
  sequence of MARIE. The file is the **original PDF**; MARIE does not render
  it, writes no e-invoice data and does **not** run its own check for issuing
  (mandatory details, simplified form, notes). The document was issued
  elsewhere; `origin`, the invoice page and the import report say so. Nothing
  here says that it meets the rules of a country (not reviewed by a tax
  advisor).
- **No snapshot of the seller, the buyer or the tax profile.** The profile of
  today is not what was printed then, and the file is the only record of what
  was. The buyer's address as printed is kept as text (`buyerAddress`); the
  contact is linked if there is one (`contactId` may be null for such an
  invoice only).
- The rules of an issued document hold: frozen, never deleted, the status
  follows the posted payments, the number is unique among invoices (also
  against the numbers MARIE gives out itself). A revision 1 exists when the
  invoice has its file, so that a mail can name it.
- Allowed afterwards: payments and refunds (also through
  `bank_transaction.match`; an unpaid imported invoice is suggested for a
  matching bank transaction like any other), sending (the original PDF goes
  out), downloading, cancelling (MARIE issues its own cancellation document
  with its own number that names the old number and date; seller and buyer of
  that document are the organization and the contact as they are then; an
  invoice without a contact cannot be cancelled). **Not allowed:**
  `invoice.reopen` (`imported_document`, also at the database): MARIE cannot
  print a new version of a document it did not render. Correct such an
  invoice with a cancellation and a new invoice.
- The web app shows on the invoice that it was issued in another system and
  that the PDF is the original, shows the printed address next to the contact,
  does not offer reopening (or cancelling and copying when there is no
  contact) and marks the invoice in the list; filters and search work as
  before.
- Migration `0028_invoice_import.sql`: `document.origin`, `buyer_address`, a
  contact that may be missing for imports, `document_issue_fields` split by
  origin, `document_invoice_number_unique`, the number check in
  `document_allocate_number`, the guards of the document and of the reopen
  episode, `origin` and optional snapshots on revisions, an external reference
  may point at a document and an imported document cannot commit without it.
  Tests: `packages/db/src/invoice-import.db.test.ts`.

## Update 2026-11-30: cancellations and advance invoices issued in another system (ADR-0022, section 3)

An invoice that the old system issued and then cancelled before the switch comes in with its cancellation document, so that the
invoice is `cancelled` in MARIE as it was there, and a cancellation number of the old system is not given out again.

**`invoice.import_cancellation`** (scope `import:write`, risk `irreversible`) brings in a cancellation document that the other
system issued for an invoice that came in with `invoice.import_issued`:

- It makes an **issued document of type `cancellation` and origin `import`**: the number as given (nothing from MARIE's
  cancellation sequence, up to 100 characters), the issue date, the **original PDF** stored write-once with the retention of an issued
  invoice (as for an imported invoice; no PDF is allowed), no snapshot, nothing rendered, no e-invoice data, and MARIE's own check for
  issuing is not run. Contact, the buyer's address as printed, service period and currency are copied from the invoice; lines and totals
  are the invoice's, negated, the way MARIE's own cancellation documents carry them. Revision 1 exists when the file does.
- It is linked to the invoice with `cancels` and the invoice becomes `cancelled` by the mechanism that exists (the link trigger).
  Because MARIE renders nothing, it works for an imported invoice **without a contact**, unlike `invoice.cancel`.
- The external reference (target type `document`) is written in the same transaction; a second call for the same source record changes
  nothing and answers `created: false` with the same two documents.
- Refused (`code`): `not_imported` (the invoice was issued by MARIE: use `invoice.cancel`), `has_payments` (payments that do not net to
  zero, or a draft payment; as for `invoice.cancel`), `already_cancelled`, `wrong_status` (not an invoice, or not issued), `invalid_input`
  (the issue date is before the invoice's, or the file is not a PDF), `number_conflict` (another cancellation document has the number).
- Database rules (migration `0029_import_cancellation.sql`): origin `import` is allowed for `cancellation` as well; an imported
  cancellation cannot commit without its link to an invoice, and the link guard allows it only for an imported invoice
  (`marie:not_imported`); the cancellation number is unique among cancellation documents whatever the origin
  (`document_cancellation_number_unique`), and MARIE's own cancellation sequence refuses a number an imported cancellation has
  (`number_conflict`); it is frozen like any issued document and cannot be reopened. Rules for documents MARIE issues itself are
  unchanged (the migration test applies it on a database with documents in place).
- MARIE's own `invoice.cancel` of an imported invoice stays as it was: it issues a document of origin `marie` with its own number.
- `invoice.find_cancellation_by_number {numbers}` (scope `invoices:read`, risk `read`) is the lookup of `invoice.find_by_number` for cancellation documents: number, id, origin and the external reference it was imported from. The import of sevdesk checks the planned cancellation numbers with it before it writes anything (docs/spikes/0017-import-sevdesk-notes.md, rule 86).

**Advance invoices.** `invoice.import_issued` takes `importedAs: "advance_invoice"` (absent for an ordinary invoice). It is stored in
`document.imported_as` (only for origin `import` and type `invoice`; it never changes) and returned on the invoice as
`importedAs: "advance_invoice" | null`. Nothing else differs: payments are booked as for any invoice, the second call changes nothing.
The invoice page shows "Anzahlungsrechnung" / "advance invoice"; an imported cancellation document and an imported invoice cancelled
there are shown as issued in another system, with the original PDF and without the actions that are refused (payment, cancelling,
copying, reopening).

**What is not claimed.** MARIE runs no legal check on these documents: it does not verify that the cancellation matches the invoice
beyond what is stored (the amounts are the invoice's), that the other system's numbering or wording meets a country's rules, or that an
advance invoice was treated correctly for VAT there. The marker is a record of what the other system called the document, nothing more.
Nothing here was reviewed by a tax advisor. Tests: `packages/db/src/invoice-import.db.test.ts`, `packages/web/src/features/invoices/imported.test.tsx`.

## Update 2026-11-30: advance and final invoices (ADR-0023), the server core

[ADR-0023](../adr/0023-advance-and-final-invoices.md) is built on the server: kinds, deductions, the state `settled`, the payment
allocation, the country module's part, the commands. **Not built here:** the PDF layout and the e-invoice XML of the two kinds (the page
prints a minimal plain block; the data the layout needs is passed on, see below) and the screens. Nothing here was reviewed by a tax advisor;
the Richtlinien passages the ADR marks **[S]** have still to be read at the source, and Q-52 is open.

### What changes in the state machine

```
advance invoice:  issued -> partly_paid -> paid                  as any invoice (payments, refunds, cancelling, reopening as before)
                     \          |          /
                      +-----> settled <----+    an ISSUED final invoice names it (the link `final_for` settles it);
                                |               nothing is open on it; no payment, refund, cancellation or reopening
                                v
                      released: the final invoice is cancelled, or issued again without it:
                      back to the status its posted payments give (issued, partly_paid or paid)

final invoice:    draft -> issued -> partly_paid -> paid         like any invoice; open = gross - deductions - own posted payments
                  paid at issue (no payment row) when the deductions cover everything; cancelling and reopening then work as usual
                  reopened: the advance invoices STAY settled; issuing again takes the deductions anew (the list may have changed)
```

### Schema (migration `0030_advance_final_invoices.sql`)

| What | Notes |
|---|---|
| `document.kind` `regular` / `advance` / `final` (default `regular`) | invoices only; `final` only for origin `marie`; frozen once the document has a number, also while reopened (`document_kind_guard`). Replaces `imported_as`: rows with `advance_invoice` became kind `advance`, the column is dropped. |
| `document.expected_supply` `dated` / `none_agreed` | advance invoices only; needed at issue (not for an imported one, which MARIE did not check) |
| `document.advance_invoice_ids uuid[]` | final invoices: the list of the draft, editable while draft or reopened, frozen with the issue |
| status `settled` | advance invoices only; set by the link trigger, left when no final invoice that is not cancelled names it |
| table `document_deduction` (final, advance, `rate_bp`, `net`, `tax`, `allocation`) | write-once at issue; `allocation` is the share of each line of the final invoice; rows go only while the final invoice is reopened |
| link `final_for`, from the final invoice to each advance invoice | the guard: issued final invoice; advance invoice of kind advance that is issued, partly paid or paid, same contact and currency, no draft payment, on the list of the final invoice, not named by another final invoice that is not cancelled (`advance_taken`); the link may be deleted while the final invoice is reopened |
| functions and triggers | `document_deducted`, `document_advance_held`, `document_expected_status` (now with the deductions), `document_link_settled`, `document_link_released`, `document_final_cancelled`, `document_deduction_refresh`, `document_deduction_guard`, the deferred `document_final_consistent`; `document_guard`, `document_link_guard`, `document_payment_guard`, `document_reopen_guard` replaced |

Guards that hold in the database, as the comparable rules did before: the status of an advance invoice (`settled` only through the link; payments, refunds,
the reversal of a posted payment, cancelling and reopening are refused while it is settled, `marie:settled_by_final_invoice`); the status of a final invoice
follows `gross - deductions - posted payments`, and a payment cannot exceed that; at the commit of an issue the deductions are checked as a whole (the links
are the list, at least one advance invoice, each rate of a deduction is a rate of the lines, net and tax stay within the lines of that rate, the deductions of
an advance invoice are exactly its posted payments less refunds, the spread over the lines adds up and stays within each line). Documents issued before keep
every rule they had; the migration test applies 0030 on a database with documents in place (`packages/db/src/advance-final.db.test.ts`).

### Arithmetic (`packages/invoicing/src/deductions.ts`, unit-tested)

- What was received on an advance invoice, per rate: the posted payments less the posted refunds, each as it was allocated to the lines, added up by the rate
  of the line.
- A deduction row (advance invoice, rate) is spread over the lines of the final invoice with that rate: net in proportion to what is left of the lines' net, tax
  in proportion to what is left of their tax, largest remainder (`apportion`), ties to the earlier line. Rows come in the order of the list and ascending rate;
  each takes from what the earlier ones left, so a line never gives more than it has. The spread is stored (`allocation`): it does not depend on the code of a
  later version.
- A payment of the final invoice splits what is left of each line (`takePayment`, as for any invoice): income and tax of the supply are booked once across the
  advance payments and the final payments, line by line to the cent. A refund concerns the invoice's own payments only.

### Commands

- `invoice.draft.create` / `invoice.draft.update`: new `kind` (`regular` | `advance` | `final`), `noSupplyTimeAgreed` (advance) and `advanceInvoiceIds` (final;
  validated). A draft is edited freely, its kind too; the kind of an invoice with a number is `frozen`. `invoice.list` filters by `kind` and by status
  `settled`; `invoice.get` returns `advancePlan` for a final invoice that is a draft or reopened (the named advance invoices with what was received on each, the
  deductions an issue now would freeze, the problems); `invoice.validate` shows the same problems as errors.
- The document output has `kind`, `expectedSupply`, `advanceInvoiceIds`, `settledBy {id, number}` (advance invoices), `deductions[{advanceInvoiceId,
  advanceNumber, advanceIssueDate, rateBp, net, tax, gross}]`, `deductedAmount`, `amountDue` (gross less deductions; `openAmount` also subtracts the own
  payments) and the status `settled`. `importedAs` is gone from the output; the input of `invoice.import_issued` keeps `importedAs: "advance_invoice"`, and the
  invoice comes in as kind `advance`.
- `invoice.advance_candidates {contactId, finalId?}` (scope `invoices:read`, risk read): the advance invoices a final invoice for the contact could name, with
  what was received on each (in total and per rate) and whether a payment is still a draft entry.
- `invoice.reopen` reports the reason code `settled`; a final invoice paid by its deductions can be reopened and cancelled. `bank_transaction.suggest` also
  offers a final invoice for a transaction that names the number of an advance invoice it settles.
- New error codes: `advance_invoice_invalid` (the message says which advance invoice and why), `advance_taken`, `settled_by_final_invoice`,
  `deduction_rate_not_in_lines`, `deduction_exceeds_lines`, `advance_has_draft_payment`, `final_needs_advance_invoice`. `outside_knowledge` (a way of taxation the
  module does not support) and `frozen` (kind or statement changed on an invoice with a number) are as before. Warning to acknowledge:
  `AT:invoice.advance_not_paid@advance:<number>` (nothing was received on a named advance invoice).

### The country module

`invoiceRules.advanceFinalSupport(context)` (the context carries `vatBasis`): the Austrian module supports the kinds for `vatBasis: cash` (taxation by received
payments) and refuses the other way, with a reason in both languages; the engine turns the refusal into `outside_knowledge` already at the draft. The way of
taxation is the tax profile period of the date (`vatBasis`: `cash` or `accrual`). `validate` adds `AT:invoice.advance_supply_missing` (error: an advance invoice
names neither an expected time of supply nor that none is agreed) and `AT:invoice.advance_not_paid` (warning), and skips the late-invoice warning for an
advance invoice. New labels: `title.advance`, `title.final`, `expectedSupply`, `noSupplyTimeAgreed`, `deductionsHeading`, `advanceInvoice`, `deductedTotal`,
`amountDue` (de-AT, en). The sources cited are § 11 UStG at RIS; the Richtlinien are named as not read at the source.

### What the page is fed (for the layout to come)

`RenderInput.printable.advanceFinal` (type `PrintableAdvanceFinal` in `@marie/einvoice`), and the same object in the frozen `rendering.advanceFinal`:
`{kind: 'advance' | 'final', expectedSupply?: 'dated' | 'none_agreed', deductions: [{number, issueDate, byRate: [{rateBp, net, tax}], net, tax, gross}],
deductedNet, deductedTax, deductedGross, amountDue}`. `deductions` has one entry per named advance invoice (`byRate` empty when nothing was received). For an
advance invoice the service dates are the expected period (`dated`) or meaningless (`none_agreed`; then `printable.hideServiceDate` is true). The title is
`title.advance` or `title.final`. Until the layout exists the page prints a plain block as lines of `notes`: the expected period or the statement; for a final
invoice the heading, one line per advance invoice and rate, the deducted gross and the amount due. The renderer changed in one place only: `hideServiceDate`
skips the row of the supply date.

### E-invoice data for the new kinds

The writer is as it was, and writes **nothing** where it would state something untrue: a final invoice (the amount due would be the whole total; the
deductions and the prepaid amount are not written) and an advance invoice with no agreed time of supply (a date of supply nobody agreed) are plain PDFs
(`embeddedXml: false`, `xmlSkippedReason` says why). An advance invoice with an expected period is written as type code 380 with that period as the service
period: valid, but the code is not 386 yet. Type code 386, BT-113 and BG-3 come with the layout.

### Decisions where the ADR left room, and what is assumed

- The expected time of supply reuses the service period; `expected_supply` says which case it is. The service dates cannot be empty (the columns are `NOT NULL`),
  so with `none_agreed` they are the issue date and mean nothing. The draft of an advance invoice with neither is `null`: issuing it is refused.
- The list of a draft final invoice is a column; the links and the deductions are written at the issue. A final invoice needs at least one advance invoice at
  the issue. The link goes from the final invoice to the advance invoice (as `cancels` goes from the cancellation to the invoice).
- An advance invoice with no posted payment at all (also one paid back in full) is warned about, then settled with nothing deducted.
- `settled` counts as nothing open (`openTotals`, bank suggestions); `invoice.list` shows it with `status: settled`.
- Not read at the source: the Richtlinien (see the ADR); whether a final invoice to a private person differs; a change of the tax rate between the advance and
  the supply (refused: `deduction_rate_not_in_lines`, `deduction_exceeds_lines`); taxation by agreed consideration (refused).

### Not done

The layout of the two kinds (heading, deduction table, the number series question), the e-invoice of the two kinds and its validators, the screens, the import of
final invoices from another system, and a check of the deductions against filed VAT periods (a payment of the advance invoice in a submitted period was refused
when it was recorded).

### Update: the layout and the e-invoice of the two kinds (ADR-0023)

This section replaces "What the page is fed" (the plain lines in `notes`) and "E-invoice data for the new kinds" above; the rest of the notes stands. Nothing here was
reviewed by a tax advisor, and no statement of law is made: the layout shows what the snapshot holds, and the mapping follows the EN 16931 business terms.

**The page** (`packages/einvoice/src/invoice-pdf.ts`; words from the country module labels, de-AT and en; MARIE's own layout). The plain lines are gone from `notes`;
`printable.advanceFinal` drives the page. An ordinary invoice, an estimate and a cancellation render to the same bytes as before (the pinned hashes in the tests hold).

- Advance invoice: the title `title.advance`; in the information block, where the date of supply stands on an ordinary invoice, the row `expectedSupply` with the
  period (or the single day), or, with no agreed time, the statement `noSupplyTimeAgreed` in its place. No other row for the supply date.
- Final invoice, after the totals of the supply (net and VAT by rate, total): a block `deductionsHeading` with the columns rate, net, VAT, gross: one row per advance
  invoice and rate, the caption `advanceInvoice <number> (<date>)` on the first row of an advance invoice, the amounts as received (positive). An advance invoice on which
  nothing was received is one row with zeros and no rate. Then `deductedTotal` with the gross deducted as a negative figure, then `amountDue` in a shaded box with a
  heavy rule above it, in the largest type of the page: the last and strongest figure. Amount due 0 is printed as such.
- Page breaks: the totals stay together, then the block flows. A page break inside the block repeats the small heading and the column heads; the last advance invoice
  is kept with the closing rows, so the amount due is never alone. If the notes and the payment lines do not fit after the block they take a page of their own (seen
  in the long sample: page 5 of 5 holds only the payment lines).
- PDF/A-3: the new content uses the same fonts and drawing calls; the validator accepts every sample (below).

**The e-invoice** (`en16931Of` in `packages/invoicing/src/snapshot.ts`, the writer `packages/einvoice/src/cii.ts`, the model `model.ts`). The skip rules for the two kinds
are gone; the model has `typeCode` `386`, an optional `deliveryDate`, `precedingInvoices` (BG-3, repeated) and `prepaidAmount` (BT-113).

| Case | Written |
|---|---|
| Advance invoice with an expected period | type code 386 (BT-3); the expected period as BG-14 when it is longer than a day, BT-72 the last day, as for any invoice |
| Advance invoice, no time agreed | 386; **no BT-72, no BG-14**; the mandatory element `ram:ApplicableHeaderTradeDelivery` is written empty (`<ram:ApplicableHeaderTradeDelivery/>`) |
| Final invoice | 380 (384 when it replaces a version with the same number); one `ram:InvoiceReferencedDocument` per advance invoice named, in order (BT-25 number, BT-26 issue date), including one on which nothing was received; `ram:TotalPrepaidAmount` (BT-113) = deducted gross; `ram:DuePayableAmount` (BT-115) = total with VAT less BT-113 (BR-CO-16), 0.00 when the deductions cover it; lines, VAT breakdown and BT-109/110/112 are those of the whole supply |
| Advance invoice, no time agreed, with a line of VAT category K | still no XML: rule BR-IC-11 (delivery date or period required for intra-community supplies); the reason is returned in `xmlSkippedReason` |

Verified against: the Mustang validator 2.26.0 (`.tools/Mustang-CLI-2.26.0.jar`; the EN 16931 schema and Schematron of the Factur-X profile, plus veraPDF for PDF/A-3b) on
the samples in `packages/einvoice/samples/advance-final.ts`, registered in `packages/einvoice/scripts/validate.ts` (`MARIE_VALIDATE_OUT=<dir> pnpm --filter @marie/einvoice validate`).
The whole EN 16931 rule text was not re-read: the business rules named here (BR-CO-16, BR-IC-11) are as the validator reports and as the writer's existing comments cite them.

Validator results (run 2026-11-30, the pre-existing samples included): all 16 files report `valid` (PDF/A-3b `isCompliant=true`, XML `valid`):
`advance-dated`, `advance-no-time`, `final-two-advances` (two advance invoices, two rates, prepaid 1000.00, due 750.00), `final-covered` (three advance invoices, one with nothing
received, due 0.00), `final-long` (64 lines, 30 advance invoices, 5 pages), and the 11 earlier samples. Notices and warnings that remain (they are not EN 16931 errors; the earlier
samples show the first three too):
- `PEPPOL-EN16931-R001`, `BR-DE-2`, `BR-DE-21`: notices of the XRechnung and Peppol profiles (business process and specification identifier), on every sample.
- `BR-DE-17` (notice, `advance-dated` and `advance-no-time`): the German XRechnung list of type codes does not contain 386. Irrelevant to the Austrian use here, but an XRechnung recipient would not take it.
- `BR-DE-TMP-32` (notice, `advance-no-time`): the XRechnung wants a delivery date or a period; EN 16931 does not.
- `PEPPOL-EN16931-R008` (**warning**, `advance-no-time`): "document must not contain empty elements", from the empty `ram:ApplicableHeaderTradeDelivery`. The element is mandatory in the CII
  schema and has no required child in the EN 16931 profile; the validator still reports `valid`. A recipient that runs the Peppol rule strictly could reject this one case.

**Tests:** unit tests of the writer (`einvoice.test.ts`) and of the layout by drawn text and page count (`invoice-pdf.test.ts`: both languages, zero amount due, the page break of the table and of
the block); a database test (`advance-final.db.test.ts`, case xiii) issues advance and final invoices through the commands and reads the XML back out of the stored PDF (386 and 380, the
references, BT-113, BT-115, no period for the undated one).

**Assumed and open:**
- That the gross of what was received (net plus tax per rate, from the allocations) is what BT-113 wants; the sums agree with the total by construction, the validator checks the arithmetic only.
- That the final invoice shows the whole supply in its VAT breakdown and not only the remainder (as asked in the brief; not checked against a source). No tax advisor has seen the page or the XML.
- The repetition of BG-3 (several preceding invoices) passed the validator's schema; whether every receiving system accepts more than one is not known.
- The layout was looked at as rendered images only for the samples; not on a printed page, not with a logo, not in a draft (the watermark path is unchanged).
- Not done: the screens (another agent), the number series question, the e-invoice for a cancellation of a final invoice (it is written as any cancellation, without the deductions).
