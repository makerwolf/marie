# MARIE

Bookkeeping for small businesses in Austria (Money, Accounting, Receipts,
Invoices, Estimates). This glossary names the concepts of the domain; German
terms are those of the application.

## Moving from another system

**Mapping** (Zuordnung):
The person's statement of what each kind of booking in the old system becomes
in MARIE: a category and a tax code, or no receipt at all.
_Avoid_: account mapping file, assignment

**Combination** (Kombination):
One row of a mapping: an old booking account together with the tax type, tax
set and rate it was used with.
_Avoid_: line, entry, mapping row

**Proposal** (Vorschlag):
A value filled into a combination that the person has not confirmed yet.
_Avoid_: suggestion, default, guess

**Decision** (Entscheidung):
A value of a combination the person has confirmed; only decisions are imported.
_Avoid_: choice, answer

**Origin** (Herkunft):
Where a value of a combination came from: *standard* (MARIE's table of the old
system's built-in accounts), *rule* (derived from the old tax set), *agent* or
*person*. A confirmed proposal keeps its origin.
_Avoid_: source (used for the export), provenance

## Private money

**Private withdrawal** (Privatentnahme):
Money of the business (bank account or cash box) that goes to the owner as a
person, whatever it is then spent on; neither an expense nor income. Income
tax paid from the business account is a private withdrawal too. Here it
always means money: goods taken or the private share of a cost are not
private withdrawals in this sense.
_Avoid_: private expense (Privatausgabe), drawing

**Private deposit** (Privateinlage):
Money the owner puts into the business from private funds; not income.
_Avoid_: private income, capital injection

## Invoicing

**Scan to pay** (Zahlen mit Code):
A QR code on an invoice that a banking app reads as a ready-made transfer: the
recipient, the IBAN, the amount to pay and the payment reference. The invoice
prints it framed with the same words, the Austrian mark.
_Avoid_: ScanToPay, GiroCode, QR invoice, payment code

## Organization

**Vehicle** (Fahrzeug):
A vehicle the business uses, with its kind (passenger car, zero-emission,
light truck, motorcycle) and the period of use; its kind decides whether input
tax on its costs may be deducted.
_Avoid_: car, company car
