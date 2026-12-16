# ADR-0060: PDFs with a text layer are read by rules, without a model

- Status: Accepted (2026-12-16), slice 1 built
- Decided by: the owner, on the draft of the main session (asked with "PDF Dateien wie
  diese können wir schon maschinell lesen, ohne Ollama, oder?")
- Date: 2026-12-16
- Builds on [ADR-0030](0030-model-extraction-and-confidence-on-review.md)
  (marks and levels), [ADR-0056](0056-extraction-set-up-in-the-web-app.md)
  (the setting) and
  [ADR-0057](0057-proposals-for-category-and-tax-code.md) (lines, category,
  tax code)

## Context

A receipt that is no structured e-invoice arrives empty unless a local
vision model is set up. Yet most PDFs carry their text: MARIE reads it
today only to check what the model said. A person without a machine for a
model types everything, also the invoice number that stands in the file as
plain characters.

The only reader without a model is `pdf-text-baseline` in the benchmark,
written as a floor: 23.9 % weighted on the private development split,
because it always guesses (the first line is the supplier, the largest
amount is the total).

### A throw-away prototype (2026-12-16)

It guesses nothing. It takes a value only when the document itself confirms
it, with the parts that exist for checking the model (`layout.ts`,
`labels.ts`, `roles.ts`, `spans.ts`, `parse.ts`, `tax-note.ts`). Measured
over the PDFs of the private development split that have a text layer (64 %
of that split), only shares printed. "Wrong" means: differs from what was
booked; the labels are unverified, so it holds label errors too.

| Field | Right | Wrong | No statement |
|---|---|---|---|
| Gross | 67 % | 4 % | 29 % |
| Net | 55 % | 8 % | 36 % |
| Tax breakdown | 55 % | 8 % | 36 % |
| Document date | 51 % | 11 % | 39 % |
| Document number | 60 % | 8 % | 32 % |
| Supplier VAT id (16 % unlabelled) | 71 % | 8 % | 5 % |
| Currency | 85 % | 4 % | 10 % |

64 % of these documents got a tax breakdown; the gross of it agreed with
the booking in 96 % of them. Median time about 10 ms. The invoice that
raised the question (a marketplace seller, 0 % with the note of an
intra-Community supply) was read completely except the supplier's name,
which the prototype does not try. On the 20 synthetic documents: number,
date and currency 100 %, amounts 90 %.

Not measured: the held-out split, the supplier's name, the same documents
with a model (the numbers of spike 0009 are another sample, scans
included, so the two must not be compared).

## Decision

### 1. A reader by rules, beside the model

`@marie/extraction` gets a second reader, `text-rules`. Input: the text
evidence of a PDF (`PdfTextEvidence`) and what the organization knows about
itself (own VAT id, own IBANs, own name), so that these are never taken for
the supplier's. Output: the same `Prediction`, with reasons. Pure
functions; no network, no model, no new dependency.

### 2. A value is confirmed by the document or it is not proposed

- **Amounts:** a breakdown only when it adds up: per rate, basis times rate
  is the tax within a cent, both amounts are printed, and all rows together
  are an amount printed beside a label of the total. More than one solution
  is none.
- **0 %:** only when the document prints 0 %, a tax note or reverse charge,
  and no other rate.
- **Gross alone:** when exactly one amount stands at a label of the total
  (shown as "Laut Dokument", no line, as ADR-0057 section 1).
- **Dates and document number:** beside their own label, and all such
  places agree; a single date on the whole document counts too, marked
  "Bitte prüfen".
- **VAT id and IBAN:** valid in form (IBAN: checksum), not the
  organization's own, and the only one left.
- **Supplier's name:** first from the books (the name earlier receipts or a
  contact with this VAT id have). Otherwise the one company name with a
  legal form that is not the organization's own, always "Bitte prüfen".
  This second rule is not measured; it stays out if it is mostly wrong.
- **Kind:** by its keyword, as the confidence rules do today.

An empty field is better than a wrong one here: the person has the
document beside the form.

### 3. When it runs

- For every PDF with a text layer that is no structured e-invoice, **also
  when the setting is "undecided" or "off"**. Like the reading of an
  e-invoice it is ordinary software on the same machine: no document
  leaves the server and there is nothing to set up. The setting of ADR-0056
  stays the question about the model.
- In the job of the server, not inside `receipt.capture`, through the
  isolated PDF process.
- The order is fixed: structured e-invoice, rules, model.
- Nothing confirmed: the receipt stays in the inbox as today, without a
  failed run.

### 4. Together with a model

When a model is set up it still runs; the rules do not replace it, because
it alone reads what was bought (the category needs it). Per field:

| Rules | Model | Result |
|---|---|---|
| a value | the same | that value, "Im Dokument gefunden" |
| a value | another | the value of the rules, "Bitte prüfen" with the reason that the two differ |
| a value | none | the value of the rules |
| none | a value | the value of the model with its mark, as today |

The amounts count as one: either the whole breakdown of the rules or the
whole one of the model, never mixed. If the model fails or cannot be
reached, the values of the rules remain, where today the receipt stays
empty.

### 5. Category and tax code without a model

Both come from what exists: the supplier history (ADR-0057 section 4) needs
the supplier only, which the rules now give; the note of an intra-Community
supply needs the text only. So the invoice above gets its acquisition code
without a model, and its category from the second invoice of that seller on.
A first invoice of a new supplier has no category: the person chooses it.

### 6. What the page says

The note above the form names the source: "Aus dem Text des PDFs gelesen"
beside "Von einem lokalen Modell gelesen". The three levels of ADR-0030
stay; every value stays a proposal, nothing becomes `ready` or is booked by
itself.

### 7. What is stored

A run with the method `rules` beside `structured` and `model`
(`extraction_run`, a migration), with the version of the rules and the
fields as for a model run. A joint reading (section 4) is one run that says
per field which of the two gave the value.

## Order of building

1. The reader in `@marie/extraction` and as an extractor of the benchmark,
   with tests over invented layouts. Measure on the development split, let
   the owner look at a sample of the "wrong" ones (label or reader?), then
   once on the held-out split.
2. The run without a model: job, method `rules`, the note on the page,
   supplier's name from the books, tax note and history.
3. Together with the model (section 4).
4. Scans and photos through the local text recognition (ADR-0059, merged
   2026-12-16): it gives the same text evidence, so the same rules apply.
   Today the recognition runs only when the extraction is on and never
   proposes a value (ADR-0059 section 1); slice 4 has to change that
   decision explicitly. A misread digit breaks the sums of the amounts but
   not a date or a number, so those stay "Bitte prüfen". Measured apart.

Slice 2 ships only if slice 1 holds these limits on the held-out split:
gross wrong in at most 5 %, every other field in at most 12 %, label errors
found by the owner's sample taken out.

## Consequences

- Everyone gets filled-in receipts from most digital PDFs at once, without
  a setup and without a graphics processor.
- About a third of the text PDFs get no amounts, and scans and photos get
  nothing before slice 4: the hint to set up a model keeps its place.
- The labels are German and English. Other languages get fewer values, not
  wrong ones, until their labels are added.
- A wrong value that adds up can still occur (a total before a discount, a
  deposit); the person checks as today.
- Two readers have to be kept in step by one benchmark.

## Decided by the owner (2026-12-16)

1. The rules run also when the organization chose to work without
   Belegerkennung (section 3).
2. The model, when set up, still reads a document that the rules read
   completely, for what was bought (section 4). The alternative was faster
   but gives no category for a new supplier.

## Alternatives considered

- **Templates per supplier (an "Amazon reader"):** very exact for the few,
  but each one breaks with a new layout, and someone has to write them. The
  general rules read the Amazon invoice without one.
- **Guess and mark:** more filled fields, but the floor of the benchmark
  shows what guessing is worth; a page full of "Unsicher" teaches people to
  ignore marks.
- **A small text-only language model:** reads names and subjects from the
  text, but needs the same setup the person does not have.
- **Reading in the browser:** nothing on the server, but agents and the
  import would go without.
- **Only a better check of the model, as today:** no new path, but the
  person without a model keeps typing.

## As built (2026-12-16, slice 1)

Built: the reader `readByRules` and the extractor `createTextRules` (id
`text-rules`, version `TEXT_RULES_VERSION`) in
`packages/extraction/src/text-rules/` (`context`, `amounts`, `dates`,
`numbers`, `identifiers`, `names`, `kind`), and the extractor `text-rules`
of the benchmark. No server, receipts, web or migration. The reader works on
`PdfTextEvidence`, so the text recognition can feed it later; it is not
connected to it. Confidence and reasons are codes: amounts that add up
0.95 (`grounded`, `arithmetic_ok`, `role_confirmed`), a stated 0 % 0.9 (plus
`zero_tax_stated`), a lone total 0.7, a date or number beside its own label
0.95, the only date of a document without a label 0.6 (`role_unknown`), VAT
id and IBAN 0.95 with and 0.8 without their label, company name 0.6,
currency 0.9, kind 0.8 (`kind_keyword`). A credit note printed without a
sign is negated by the convention and capped at 0.5 (`sign_inferred`), as
the model path does.

Benchmark: `--extractor text-rules [--own-vat <id>]... [--own-vat-from-set]
[--no-company-name]`. `--own-vat-from-set` takes the VAT id that occurs in
most PDFs of the chosen split as the organization's own, in memory only.

Rules as decided in the code, beyond the text above:

- The total is an amount beside a label of a gross total; a label of a
  subtotal makes it net. Rows are searched per printed rate (1 to 27 %, and
  0 %) from the amounts on the lines of that rate; if none add up, one rate
  with base and tax anywhere in the document. Solutions that differ are
  none; two different labelled totals that both have a solution are none.
- A 0 % breakdown needs a printed 0 %, a note of an intra-Community supply
  or reverse charge, exactly one labelled total, and no printed rate from
  1 to 27 %. `taxNote` is set whenever `taxNoteOf` finds one.
- A label chain such as "Rechnungsdatum /Lieferdatum" governs its date as a
  whole. A VAT id under a label of the recipient is never taken; own ids
  and IBANs are dropped; two different left is none.
- Bounds: the first 3000 lines, lines up to 2000 characters, more than 500
  different amounts, more than 8 rates, more than 20 candidate totals: no
  amounts. A document with thousands of numbers is read in well under a
  second (test).
- The supplier's name is the one run with a legal form that is not an own
  name and not under a recipient label; it can be switched off
  (`companyName: false`).

Synthetic set (20 PDFs, no model, no own VAT id): weighted 81.6 %, document
accuracy 30 %, tax breakdown 90 %, calibration error 0.062; document number,
dates, currency, IBAN and payment reference 100 % where present; net, tax,
gross 90 % (the two misses are till receipts, which print no tax rows);
supplier VAT id 16 of 19 (three invoices of a foreign seller carry the
buyer's id too, with no own id given they are none or the buyer's); document
kind 85 % (till receipts that say "Rechnung" are read as invoices); supplier
name 8 of 20 (40 %; 77.4 % weighted without it). No field is wrong except one
VAT id taken from the buyer.

Limits: no subjects, lines, address; the layout of base and tax on lines
without their rate and with several rates is not read (lone total only);
a document with the buyer's and the seller's ids needs the own id; the kind
"invoice" wins over a till-receipt word; credit note words below the title
count only on a document that does not say "Rechnung"; unreadable PDFs give
no fields; the measurement on the private split is the owner's to add.
