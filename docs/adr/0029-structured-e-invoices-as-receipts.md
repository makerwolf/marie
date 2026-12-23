# ADR-0029: Structured e-invoices as receipts: read from the file, proposed for review

- Status: Accepted
- Date: 2026-12-02
- Decided by: project owner (drafted by the main session)

Nothing here was reviewed by a tax advisor.

## Context

[ADR-0013](0013-document-pipeline.md) puts a structured path before OCR and
any model: a file that is or contains an e-invoice is parsed, with no
provider at all ([ADR-0007](0007-ai-provider-no-default.md), "no AI" mode).
Today `receipt.capture` stores the file and extracts nothing; a person types
every value. `@marie/einvoice` writes CII and the hybrid PDF and reads
nothing. The viewer does not display XML.

## Decision

### 1. A reader in `@marie/einvoice`

`readEInvoice(bytes, mimeType)` is a pure function of the bytes. It never
throws for a bad file: it answers `{ found: false }` or an invoice with a
list of `problems`.

Syntaxes:

| Syntax | Covers | Recognised by |
|---|---|---|
| `cii` | UN/CEFACT Cross Industry Invoice D16B: ZUGFeRD 2.x, Factur-X, XRechnung (CII) | root `CrossIndustryInvoice` in the namespace `urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100` |
| `ubl` | UBL 2.1 `Invoice` and `CreditNote`: XRechnung (UBL), Peppol BIS Billing 3.0 | root and its UBL 2 namespace |
| `ebinterface` | ebInterface 4.0 to 6.1 | root `Invoice` in `http://www.ebinterface.at/schema/<version>/` |

ZUGFeRD 1.0 (another namespace) and ebInterface 3.x are not read.

Containers: an XML file, or a PDF with an embedded file. In a PDF the
attachments named `factur-x.xml`, `zugferd-invoice.xml` and `xrechnung.xml`
(case ignored) are looked at first, then any other embedded `.xml`; the first
whose root is a known syntax counts. An encrypted or broken PDF has no
e-invoice.

Hostile input: a document type declaration or an entity declaration is
refused (as in the bank statement reader); the parser resolves nothing from
outside; the upload limit of `receipt.capture` bounds the size.

The result is the fixed format of the structured path: syntax, the
specification identifier (BT-24, or the ebInterface version), the container
and attachment name, type code and "is a credit note", number, issue date,
currency, seller (name, VAT ID, tax number, address, e-mail), buyer (name,
VAT ID), delivery date and service period, due date, payment (IBAN,
reference, terms), buyer reference, notes, the item lines, the VAT breakdown
(category, rate, basis, tax, exemption reason) and the totals (lines,
allowances, charges, net, tax, gross, prepaid, rounding, payable).

Amounts are integer minor units read by string arithmetic, rates basis
points; quantities and unit prices stay decimal strings (a unit price may
have more than two places). An amount with more than two decimal places is
not rounded: the field stays empty and a problem says so.

The reader checks only what it needs to trust its own result: the sum of the
breakdown against the totals, and net plus tax against gross. It is not a
validator: schema and Schematron rules of EN 16931 are not applied.

### 2. `receipt.capture` proposes the values

The receipts package stays free of parsers and PDF libraries: it defines the
port (`ReceiptCommandOptions.readStructured`) and the server passes the
reader, as with the PDF renderer of the asset register. Without a reader, or
when the reader finds nothing, capture behaves as before.

When an e-invoice is found, the new receipt gets:

- the header: supplier name and VAT ID, document number, issue date, service
  period (the delivery date as a period of one day), due date, currency, the
  three totals, and the payment hints (IBAN, reference; "already paid" when
  the payable amount is zero and the gross is not);
- one line per row of the VAT breakdown, with basis and tax. That is the
  receipt's own line model (one line per category and tax code), and the
  breakdown already holds the allowances and charges of the document. The
  description is made from the names of the item lines of that category and
  rate. Category and tax code stay empty;
- the kind `credit_note` for type code 381, a UBL `CreditNote` or an
  ebInterface `CreditMemo`, and for an invoice whose totals are all negative
  (then with the amounts turned positive, as a credit note is entered);
  `invoice` otherwise;
- the status `needs_review`.

Lines are taken only when the breakdown agrees with the totals; otherwise the
header alone is filled and the problem is kept. Nothing is ever `ready` or
booked by this path: a person (or an agent through the commands) chooses
category and tax code and marks the receipt ready, as before. Every proposed
value can be changed with `receipt.update`.

The reader never stops a capture. The file is stored whatever happens.

### 3. What is kept

A table `extraction_run` (named in DATA_MODEL.md) gets one row per run:
receipt, file, method (`structured`), syntax, specification, container, the
whole parsed result and the problems. Rows are written once. Per-field rows
(`extraction_field`) come with the paths that have a confidence to record;
on this path every value is what the file says.

`receipt.get` shows a summary of the run (method, syntax, specification,
container, problems), not the parsed document: item lines and addresses are
document content, and reading document content has its own scope
(`files:read`) and its own log.

### 4. The screen

The review page says where the values come from ("Aus der E-Rechnung
gelesen", with the syntax) and lists the problems of the run. The fields are
ordinary fields.

## Consequences

- A PDF with an embedded e-invoice needs no provider: values come from the
  XML, and the person checks them against the picture beside the fields.
- A plain XML e-invoice has values but still no picture. A readable view of
  the stored result (through a command with `files:read`, logged) is the next
  slice; until then the person sees the proposed fields and can download the
  file.
- The server gains a PDF reader for attachments (`pdfjs-dist`, Apache-2.0,
  already used by the web app and the benchmark) and the XML parser the bank
  package uses (`fast-xml-parser`, MIT).
- Open and uncertain: when the picture of a hybrid PDF and its XML disagree,
  which of them is the invoice under Austrian law. MARIE takes the XML and
  shows the picture; it decides nothing about that
  (docs/OPEN_QUESTIONS.md).

Not in this slice: the readable view; a check that the buyer is the own
organization; suggestions for category and tax code; reading again for a
receipt captured earlier; validation against schema and Schematron;
duplicate detection by supplier and number; the sevdesk import.

## As built (2026-12-23, a tax code from the VAT category of the file)

Found with a real invoice: an EU supplier's hybrid PDF was read whole, the
category came from the supplier history, and the tax code stayed empty,
because the history gives no code to a line without tax and nothing looked
at the VAT category the file states in code.

`receipt.line_proposals` now also proposes a tax code from that category
(UNCL 5305, BT-118 of EN 16931), read from the stored result of the run, so a
receipt captured before gets it too. Nothing is read again and nothing is
stored; the review page fills the empty field and marks it "Bitte prüfen"
(`taxCodeSource: 'document'`).

- Only for an expense receipt, a line without tax, and a supplier VAT id
  that does not start with the organization's country code.
- `AE` (reverse charge): the one reverse-charge code the supplier's earlier
  receipts agree on, else the code the country module names for a service
  from abroad (`chart.serviceFromThirdCountry`; in Austria § 19 Abs 1
  zweiter Satz UStG makes no difference between EU and third country).
- `K` (intra-Community supply): the acquisition code as for a tax note on a
  PDF (ADR-0057, ADR-0070 section 1).
- A category whose default code deducts no input tax takes the sibling
  without deduction (ADR-0070 section 2); the line's stored category goes
  before the proposed one.
- A line is matched to the rows of the VAT breakdown by net and tax; rows
  that name different categories give nothing.

Limits: `E`, `Z`, `O`, `G` and `S` give no code; the rate is not in the
file, so `AE` takes 20 % and `K` the highest rate unless the history
agrees; a domestic reverse charge (construction, scrap) is left out by the
VAT id rule; a foreign supplier that delivers goods under `AE` gets the
service code; a VAT id of a third country with `K` would get an acquisition
code; an agent has to apply the proposal with `receipt.update`; the mark is
gone after saving; a code the history agrees on for an `AE` line is still
marked; never tried with the real file that showed it (no session reads it),
not seen in a browser; the sentences were not read by the owner.

## Alternatives considered

- **Item lines as receipt lines:** closer to the document, but a receipt line
  is a booking part (one category, one tax code), document-level allowances
  would be lost, and an invoice with fifty positions would need fifty
  choices.
- **The receipts package depends on `@marie/einvoice`:** fewer moving parts,
  but pulls a PDF library into a guarded domain package.
- **Validate before taking values:** the validators are JVM tools used for
  MARIE's own output; a supplier's file that breaks a rule is still the
  document the person received and has to book.
- **Mark a clean e-invoice `ready`:** nothing knows the category yet, and
  ADR-0013 leaves that step to review.
