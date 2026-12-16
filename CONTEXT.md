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

**Member** (Mitglied):
A person with a sign-in of their own in an organization. Every member has
exactly one role there; a person can be a member of several organizations.
_Avoid_: user, account (an account is a booking account)

**Invitation** (Einladung):
The owner's offer to a named person to become a member with a stated role:
a link that works once and for a limited time.
_Avoid_: invite link, registration, sign-up

**Tax advisor access** (Steuerberaterzugang):
The membership of a person of the tax advisor's office, at one of two levels:
*reads* (Steuerberatung, liest) sees everything of the organization and
changes nothing; *books* (Steuerberatung, bucht) also keeps the books. Neither
level acts for the business towards customers or changes the organization
itself.
_Avoid_: accountant, read-only role, advisor login

**Inquiry** (Rückfrage):
A question between the members of the organization and its tax advisors,
asked by either side, about at most one thing of the books (a receipt, an
invoice, an estimate, an entry, a bank transaction, an asset, a VAT return) or
about none. It is *open*, *answered* or *done*; only who asked says it is
done. An inquiry holds nothing up.
_Avoid_: question, comment, note, ticket, thread

**Post** (Beitrag):
One text in an inquiry by one person. A post is never changed or removed; a
correction is a further post. Posts are part of the records and are kept as
long as the thing they are about.
_Avoid_: message, reply, comment

**Handover package** (Übergabepaket):
The books of a period as files that need no program to be read: journal,
balances, chart of accounts, asset register, VAT figures, open items, the
inquiries, and every document file with a list that says which entry it
belongs to.
_Avoid_: export (too wide), DATEV export, backup

**Booking file** (Buchungsdatei):
The entries of a period in the import format of one tax advisor program,
with the advisor's own account numbers and tax keys.
_Avoid_: interface, API, export

**Vehicle** (Fahrzeug):
A vehicle the business uses, with its kind (passenger car, zero-emission,
light truck, motorcycle) and the period of use; its kind decides whether input
tax on its costs may be deducted.
_Avoid_: car, company car

## Outgoing documents

**Layout** (Layout):
How an outgoing document looks, apart from what it says: where its parts
stand on the page, its fonts, sizes and colours. An organization can have
several layouts, one of them the standard. An issued document keeps the look
of the day it was issued.
_Avoid_: template, Vorlage (taken by receipt series, items and the chart of
accounts), design, theme

**Line** (Position):
One supply on an outgoing document: what it is, how much of it, at what
price and under which tax code.
_Avoid_: Beleg (an incoming document), row, entry

**Name** (Bezeichnung):
The short, single-line text that says what a line or an item is.
_Avoid_: title, Beschreibung (the longer text below it)

**Description** (Beschreibung):
The longer, formatted text below the name of a line or an item that says
more about the supply. It is optional. In an e-invoice it is plain text.
_Avoid_: note, details, text

**Item** (Artikel):
A supply the organization sells again and again, kept with its name,
description, unit and price. Choosing an item for a line copies these into
the line; the line can then differ, and a later change of the item changes no
document.
_Avoid_: product, part, template

## Receipts

**Extraction** (Belegerkennung):
A model reads the values of a receipt's document and fills them in as
proposed values, each with a mark that says how well the document supports
it. A person confirms every value; extraction never books. An organization
has decided for it, against it, or not yet.
_Avoid_: OCR (that is text recognition, below), Auslesen as a
name (the pages keep the verb "lesen"), AI, recognition

**Text recognition** (Texterkennung):
Reads the text of a scan or photo a second time, independently of the model,
so that the proposed values can be checked against it. It proposes nothing.
_Avoid_: extraction (which proposes values)

**Subject** (Gegenstand):
What was bought or sold, in a few words as the document says it ("Diesel",
"Hosting Dezember"). A proposed category follows from the subject before it
follows from the supplier.
_Avoid_: item (an item is an entry of the catalogue), position text

**Supplier history** (Lieferantengeschichte):
The categories and tax codes of the booked receipts of the same supplier, by
VAT id or by name; a source of proposed values that needs no model.
_Avoid_: learning, memory, rule

## Dates of a business event

**Document date** (Belegdatum, on an invoice Rechnungsdatum):
The date printed on a receipt or invoice. Every list of business events
filters by it unless the person chooses another date.
_Avoid_: date (alone), issue date in German texts, Erfassungsdatum (when it
was entered)

**Payment date** (Zahlungsdatum):
The day money for a receipt or an invoice moved. A document paid in parts
has several. Under cash-basis VAT it decides the VAT period.
_Avoid_: paid date, value date (Valuta, the bank's interest date)

**Supply date** (Leistungsdatum):
The day the goods or the service were supplied; for a supply period, its last
day; without either, the document date. Under accrual-basis VAT it decides
the VAT period.
_Avoid_: delivery date, service date

**Period** (Zeitraum):
The span of days a list is narrowed to: a month, a quarter, a calendar year,
or days the person chose, open at one end if they like. Each list has its
own; a period chosen on one list does not follow the person to another.
_Avoid_: date range, Arbeitszeitraum, VAT period (Voranmeldungszeitraum, the
period of a return)

**Direction** (Richtung):
Which way a record goes. A receipt is an *expense* (Ausgabe) or an *income*
(Einnahme); a bank transaction is *incoming* (Eingang) or *outgoing*
(Ausgang); private money is a *deposit* (Einlage) or a *withdrawal*
(Entnahme). An incoming bank transaction is not an income: a private deposit
or a transfer between own accounts comes in too.
_Avoid_: Einnahme/Ausgabe for bank transactions, credit/debit in German texts,
sign
