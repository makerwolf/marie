# ADR-0080: The booking file for RZL, with a chart of accounts the tax advisor uploads

- Status: accepted (2026-12-30). A test file was not yet read by RZL.
- Decided by: the owner (the advisor uploads the office's chart and assigns the accounts; "every tax advisor has a chart
  of their own"). Everything else is a proposal of the main session.
- Date: 2026-12-30

Builds on [ADR-0048](0048-tax-advisor-access.md) (section 7: the handover package first, then booking files per advisor
program, RZL first) and [ADR-0008](0008-country-modules.md) (what a country's program expects is the country module's
matter).

## Context

The owner's tax advisor uses RZL (told by phone, 2026-12-30). RZL describes its import in a public manual, "RZL FIBU Import
Schnittstelle" (rzlsoftware.at, state November 2026, read by the main session on 2026-12-30). What matters here:

- The import "Buchungen (Euro-Version)" works in RZL FIBU and RZL EA: lines of up to 41 fields with semicolons, Windows-1252,
  CR LF, decimal comma, dates TTMMJJJJ (chapters 1.2, 2.2).
- Every entry needs account numbers of the advisor's own chart. An unknown account stops the import (2.1.2). An error stops
  it at the faulty line, and the client's backup has to be restored (2.1.3).
- Tax is given as key, code and special code on the category line. RZL makes the lines of the tax accounts itself; they must
  not be in the file (2.1.1).
- Field 37 takes the path of a document, relative to the file. It needs RZL's module "Belegverarbeitung"; without it the
  entry comes in and the path is ignored (2.2.2).
- A file can be imported twice by mistake (2.1.3).

RZL also reads DATEV CSV, but there only with numeric document numbers and without advance payments (information sheet of
April 2022). MARIE writes RZL's own format.

## Decision

1. **The advisor uploads the office's chart** as Excel (.xlsx), CSV or pasted text. MARIE finds the columns with the number and
   the name, shows what it read, and the person may choose other columns. MARIE keeps numbers and names, not the file. A new
   upload replaces the chart; assignments stay, and one whose number is gone counts as open.
2. **Each account of MARIE is assigned to one number.** Where the office keeps, for example, revenue per tax rate on accounts
   of its own, a number can be set for the account together with one tax code; it goes before the number of the account.
   MARIE proposes a number when the names are alike; nothing is stored until a person takes it.
3. **Who may do it:** owner, member and both advisor levels, through the scope `booking_file:write`. It changes no books, like
   inquiries, so the reading level holds it too. Never an agent.
4. **Tax keys are not assigned by hand.** RZL's manual fixes them; the table is in the country module.
5. **The file leaves nothing out silently.** An open assignment blocks the download. An entry that cannot be written safely is
   left out and stands in `pruefen.csv` with the reason, for booking by hand. The preview gives the count before.
6. **Entries are not handed over twice unawares.** MARIE remembers which entries a download covered. The default is only what
   no earlier file held, so an entry booked late into an earlier period is found too; "everything again" stays possible.
7. **The download is one ZIP:** the booking file, the documents in `Belege`, `pruefen.csv` and a README. It is logged like the
   handover package. Entries of the asset register can be left out, because an office may run depreciation in RZL.

## How an entry becomes lines

| Entry in MARIE | In the file |
|---|---|
| one line against one line | two lines, Buchungsart 1 |
| one against several | the money line as Buchungsart 4, the others as 3 |
| tax accounts beside a line with tax | left out; the tax stands on the category line, and the sums are compared |
| tax accounts without such a line (payment to the tax office) | written, needs an assignment |
| input tax that may not be deducted | the gross amount without a tax key |
| opening entries | left out, listed: the office has its own opening balances |
| tax owed before the payment (ADR-0070), owed tax without deduction | left out, listed: the manual shows no example |
| EU service or supply without the customer's VAT ID | left out, listed: RZL refuses it |

The date is the date of payment, as in MARIE. When the tax belongs to another month, the entry is written and listed, because
RZL takes the VAT month from the date.

## Alternatives

- **A fixed table of the usual Austrian account numbers.** Rejected: offices differ, which is the owner's point.
- **RZL's import "Journalzeilen".** It takes the lines of the tax accounts too, but then every collective account would have to
  match RZL's exactly.
- **DATEV CSV.** See the context.

## Consequences

- ADR-0048 said a format ships only after the receiving program accepted a test file. The page says that this has not happened
  yet and asks for a trial run ("Probelauf") first.
- BMD can be added as a second program of the country module; chart, assignment and page stay.

## As built (2026-12-30)

- Migration 0129: `advisor_chart`, `advisor_chart_account`, `advisor_account_assignment`, `booking_file_run`. Commands `booking_file.get`,
  `.read_chart`, `.set_chart`, `.assign`, `.preview`; the download is `GET /api/booking-file`. The format is
  `packages/country-at/src/rzl.ts`; chart reading, proposals and the plan are in `packages/server/src/booking-file/`.
- A run is remembered once the last byte left the server. A download that arrived but was thrown away counts as handed over; "everything
  again" helps.
- Tests hold the lines against examples 7, 19, 28, 30, 32a and 32b of the manual. No program of RZL has read a file.

Known limits:

- One chart, and so one program, per organization.
- One number for all fixed assets, because MARIE keeps them on one account.
- Beleg-Datum is the date of payment; the date of the document is not in the file. Belegnummer is the number of the entry,
  Fremdbelegnummer the first 19 characters of the number of the receipt or invoice.
- Document groups are fixed: BA (bank), KA (cash), SO (other).
- Amounts are in euros; the fields for foreign currency stay empty.
- Of several files of a receipt only the first is attached to the entry; the others lie in the folder and are listed. Of an invoice the
  newest PDF goes along, not the XML.
- The keys for 4.9 % and 19 % on an intra-Community acquisition follow from the table of keys, not from an example.
- Proposals compare words only.
