# ADR-0060: PDFs with a text layer are read by rules, without a model

- Status: Accepted (2026-12-16), slices 1, 2, 3 and 4 built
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
- **Amended by slice 4 (2026-12-17):** also for a JPEG or PNG and for a PDF
  without usable text, through the local text recognition of ADR-0059, when
  its model files are on the server. A PDF with text that gave nothing
  useful is never recognised. Without the files these documents stay in the
  inbox as before. See "As built (2026-12-17, slice 4)".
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
3. Together with the model (section 4; built 2026-12-17).
4. Scans and photos through the local text recognition (ADR-0059, merged
   2026-12-16): it gives the same text evidence, so the same rules apply.
   Until slice 4 the recognition ran only when the extraction was on and
   never proposed a value (ADR-0059 section 1); slice 4 changed that
   decision explicitly (ADR-0059 section 1, amended). A misread digit breaks
   the sums of the amounts but not a date or a number, so those stay
   "Bitte prüfen". Measured apart. Built 2026-12-17.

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

Changed after the first measurement on the private development split
(`text-rules-2`, 2026-12-16), as the rules stand now:

- **Total.** A total is an amount beside a gross label ("Gesamtpreis",
  "Rechnungssumme", "Endsumme", "Zu bezahlen", "Invoice total", "Order total",
  "Amount paid", "Total paid" were added to the shared labels,
  `POSTPROCESS_VERSION` 4); a subtotal label makes it net. A card payment line
  ("Visa", "Mastercard" ...) without another label counts as a weak total.
  Rows are searched per printed rate (1 to 27 %, and 0 %) from the amounts on
  the lines of that rate; if none add up, one rate with base and tax anywhere in
  the document. A solution is stated only when it is the only one; several
  solutions, or two different labelled totals, give no amount at all.
- **Lone total.** Only when nothing adds up, exactly one total is labelled, and
  that label names the total itself (Gesamtbetrag, Gesamtpreis, Rechnungsbetrag,
  Endbetrag, Zahlbetrag, Zu zahlen, Gesamtsumme, Bruttobetrag, Grand total, Total
  due, Amount due, Invoice total, Balance due, Total amount ...); "Betrag",
  "Amount", "Bar", "Summe", "Gesamt", "Total", the "paid" labels and card lines
  confirm a breakdown but never stand alone. The same strong label is needed for
  a 0 % breakdown (printed 0 %, a note of an intra-Community supply or reverse
  charge, and no printed rate from 1 to 27 %). `taxNote` is set whenever
  `taxNoteOf` finds one.
- **Credit notes.** A credit word that begins a text run among the first 12 lines
  ("Gutschrift Nr. 5", "Stornorechnung", "Credit note", "Rechnungskorrektur")
  with no invoice word beginning a run there; or a credit word anywhere and a
  total printed with a minus sign. An invoice title with a credit word elsewhere
  and a positive total is an invoice. Both beginning runs of the title: no kind,
  no amounts, the rest is read.
- **Labels.** A label chain such as "Rechnungsdatum /Lieferdatum" governs its
  value as a whole, also when stacked on two lines ("Rechnungsdatum" above
  "/Lieferdatum", or "Rechnungsdatum /" above "Lieferdatum"; the value level with
  either line or halfway between). Specific before generic: a label that names
  the document (Rechnungsdatum, Belegdatum, Invoice date ... ; Rechnungsnummer,
  Invoice number ...) wins over a bare one (Datum, Date, Issued; Belegnummer,
  Dokumentnummer, Nummer, Number); two different values under specific labels are
  none; a date from a bare label alone has confidence 0.8 (`label_generic`).
- **VAT id.** The form per member state, plus GB; an id that is whole at the first
  boundary is taken as it stands ("IE1234567T A Company"), separators between
  groups only when it is no id otherwise. Never under a recipient label; an own id
  is compared normalised, with or without prefix. Several different ids: the one
  under a seller label (Verkauft von, Verkäufer, Sold by, Seller,
  Leistungserbringer, Supplier; at most the seller's own name between) wins; else
  the ones with a VAT id label; else the one in the column block of the supplier's
  name (within 8 lines); else none.
- **Supplier's name.** The run with a legal form that is not an own name and not
  under a recipient label; a name under a seller label wins; several different
  ones are none; it can be switched off (`companyName: false`).
- **Bounds.** The first 3000 lines, lines up to 2000 characters, more than 500
  different amounts, more than 8 rates, more than 20 candidate totals: no
  amounts. A document with thousands of numbers is read in well under a second
  (test).

Synthetic set (20 PDFs, no model, no own VAT id), `text-rules-2`: weighted
81.9 %, document accuracy 30 %, tax breakdown 90 %, calibration error 0.069;
document number, dates, currency, IBAN and payment reference 100 % where
present; net, tax, gross 90 % (the two misses are till receipts, which print no
tax rows); supplier VAT id 17 of 19 (one invoice of a foreign seller carries the
buyer's id and no seller label; with the own id given it would be none); document
kind 85 % (till receipts that say "Rechnung" are read as invoices); supplier name
8 of 20. No amount is wrong.

Private set, development split, PDFs with a text layer, `text-rules-2`
(2026-12-16; shares only; compared with what was booked in the old system, so
"wrong" includes label errors: receipts with 20 % tax booked without, foreign
amounts booked in Euro):

| Field | Right | Wrong | Not stated |
|---|---|---|---|
| Gross | 67 % | 4 % | 30 % |
| Net | 58 % | 9 % | 33 % |
| Tax breakdown | 58 % | 9 % | 33 % |
| Issue date | 73 % | 11 % | 15 % |
| Document number | 64 % | 8 % | 28 % |
| Supplier's VAT id (where labelled) | 85 % | 3 % | 11 % |
| Currency | 93 % | 4 % | 3 % |
| IBAN (where labelled) | 91 % | 6 % | 3 % |
| Supplier's name | 20 % | 26 % | 53 % |

The median time is 7 ms per document. About three quarters of the wrong
net amounts stand beside a right gross. In 89 % of the cases where a name is read (right
or wrong) it shares a word with the booked name, which is often a short form;
so the name is a search key for the contacts (slice 2), not a value to take
over. The rules were tuned on this split.

**The owner's sample (2026-12-16)**, eight random "wrong" values per field of
the development split, compared with the document itself:

| Field | Reader right | Old system right | Neither or unclear |
|---|---|---|---|
| Gross | 5 | 3 | 0 |
| Net (beside a right gross) | 8 | 0 | 0 |
| Issue date | 2 | 3 | 3 |
| Document number | 1 | 5 | 2 |

**The held-out split, measured once (2026-12-16, `text-rules-2`)**, PDFs with
a text layer:

| Field | Right | Wrong | Not stated |
|---|---|---|---|
| Gross | 69 % | 5.3 % | 25 % |
| Net | 61 % | 11.0 % | 28 % |
| Tax breakdown | 61 % | 11.0 % | 28 % |
| Issue date | 76 % | 6.5 % | 17 % |
| Document number | 62 % | 9.4 % | 29 % |
| Supplier's VAT id (where labelled) | 90 % | 2 % | 8 % |
| Currency | 95 % | 4 % | 1 % |
| IBAN (where labelled) | 96 % | 2 % | 2 % |
| Supplier's name | 26 % | 31 % | 43 % |

**Against the limits:** every field but two holds its limit as measured. Gross
is 5.3 % before label errors are taken out; with the share of the sample (5 of
8) about 2 % remain. That share is an estimate from the other split and from
eight documents, but it would have to be below 6 % for the limit to be missed.
The supplier's name misses its limit clearly: slice 2 uses it to look for the
contact only and never proposes it as a value. Slice 2 is cleared with that
restriction. The held-out split is used up for this reader: a later version
is compared with these figures, not tuned on them.

Limits: no subjects, lines, address; base and tax on lines without their rate
and with several rates are not read (no total then, or a total with a strong
label only); an id of the buyer next to the seller's needs the own id or a seller
label; the kind "invoice" wins over a till-receipt word; labels of other
languages are missing; unreadable PDFs give no fields; about half of the missed
totals stand beside no label the rules know.

## As built (2026-12-17, slice 2)

Built: a PDF with a text layer is read by the rules after `receipt.capture`
commits, when no model is set up (setting `undecided` or `off`). Migration
0098 allows the method `rules` in `extraction_run` and gives
`extraction_run_shape` a branch for it: no provider, model or digest,
`pipeline_version` (`TEXT_RULES_VERSION`), `outcome` and `duration_ms` as for
a model. The same `extraction_field` rows are written; a value proposed by the
rules lowers or keeps its level by the same marks as a model's.

- **When.** The command asks after the commit for a PDF without structured
  values, called by a person (an agent alone or on behalf of nobody does not
  start it), for a receipt in the inbox without a run and not of a series.
  `readLater` concerns the model only. With a model set up nothing changes
  (slice 3). A file uploaded again whose receipt still sits in the inbox
  without a run starts the rules too. Not for series or imports.
- **Job.** `ExtractionRequest` is `kind: 'model' | 'rules'`. Rules requests
  have their own lane in `extraction-job.ts` (one at a time, never behind a
  model read; `drop(organizationId)` leaves them), read the PDF through the
  isolated child, no network, and load `@marie/extraction` lazily. The
  organization's own VAT ids, names and IBANs (profile, private IBANs, bank
  accounts) go into the request in memory only and are never logged or stored.
- **Nothing useful.** If none of gross, issue date, document number or
  supplier VAT id was read, the file has no text layer or cannot be read, the
  receipt stays in the inbox and no run is stored; the log holds a code only.
- **Supplier name.** The reader's guess is never stored as a value.
  `receipt.store_extraction` (input `method: 'rules'`, `supplierNameGuess`,
  dropped afterwards and not audited) resolves the name from the books: a
  contact or earlier receipts of the same direction with the exact VAT id,
  when they agree on one name (contact before receipts, newest spelling of
  receipts): reason `name_by_vat_id`, confidence 0.9; else the guess as a
  search key against contacts and earlier suppliers: exactly one whose
  normalised name equals it or whose words all occur as whole words in it (at
  least one of 4 letters): `name_by_search`, 0.6; else no name.
- **Income.** `proposeFromPrediction` turns amounts that are negative only by
  convention (`sign_inferred`) of an income credit note positive again.
- **Again with a model.** `receipt.extract` (with replace) works on a
  rules-read receipt once a model is set up; without one it still refuses with
  `no_provider`. The second invoice of a supplier gets category and tax code
  from the history without any model (test).
- **Page.** The note "Aus dem Text des PDFs gelesen" says that nothing left
  the server, that no model was used and that every value is a proposal. While
  the job runs the page polls as for a model. New marks: `name_by_vat_id`
  (quiet badge "Aus Ihren Kontakten oder Belegen" with its sentence),
  `name_by_search`, `label_generic`. The hint to set up a model stays for
  photos and unread receipts and no longer says that nothing can be read
  without one. The upload list asks nothing without a model; it follows the
  reading (every 0.7 s, about half a minute at most), then says "Gelesen,
  jetzt unter „Zu prüfen“" and the list behind it is loaded again.

Limits: the name search sees the first 2000 supplier pairs and all
non-archived contacts, whatever their role; contacts that disagree on a VAT
id stop the first step; a name found by search is `check`, not quiet; no
subject, lines or category (those need the model); `zero_tax_stated` has no
sentence of its own on the page; the rules read PDFs only (not photos or
scans); a PDF with a text layer that gives nothing stays in the inbox with no
sign of the attempt; never tried with the owner's real receipts through the
server; the sentences were not read by the owner.

## As built (2026-12-17, slice 3)

Built: the rules and the model read the same PDF, and the two readings are merged per field (section 4). No migration (the column `pipeline_version` of
`extraction_run` takes the longer text, 100 characters at most; the shape of a rules run already allowed everything the failed-model case needs).

- **One joint run in the model lane.** For a model request whose file is a PDF the job reads the text layer by the isolated PDF process first (`options.pdfText`
  in tests), then runs the model, then merges (`mergeReadings`, `packages/extraction/src/joint/merge.ts`, `JOINT_VERSION` `joint-1`), then assigns the categories
  on the merged lines, then stores one `model` run. `ModelExtractionRequest` carries `own` (the organization's VAT ids, IBANs and names, filled once per command by
  `ownIdentityOf` in `receipt.capture`, `receipt.extract` and `receipt.extract_inbox`; memory only, never logged or audited). Images are read by the model alone.
  Rules that throw, or give no field (no text layer): the model alone exactly as before; a throw leaves a code in the log (`rules next to the model: the PDF could
  not be read`). With no model set up nothing changes (slice 2). A receipt that waits in the model queue shows no values of the rules until its model run ends.
- **The merge**, per field. Both read the same after normalisation (document number, VAT id, IBAN and payment reference: letters and digits only, upper case;
  dates, currency and kind exactly): the rules' spelling, their reasons plus `readers_agree`, confidence the highest of both and at least 0.9 (with `sign_inferred`
  among the reasons: as the rules gave it, so it stays "check"). Different: the rules' value, `readers_differ`, the rules' confidence. Only the rules: their value,
  `read_by_rules`. Only the model: its field unchanged. The tax note is taken from either, the rules' first. The supplier's name is never the rules' guess.
  The amounts are one block (net, tax, gross, breakdown) from one reader: with a breakdown of the rules the whole block is theirs, each amount marked against the
  model's value and the breakdown compared as a set of (rate, base, tax); with a total only (no breakdown) an equal gross of the model gives the model's whole block
  with its gross marked `readers_agree`, a different one the rules' gross alone (`readers_differ`) and none of the model's amounts, a missing one the rules' gross
  alone (`read_by_rules`); without amounts of the rules the model's block stands. With `sign_inferred` on either side the absolute values are compared. What was
  bought exists only in the model's rows: it goes to the rules' row of the same rate when each side has exactly one row of that rate, to the only row when each has
  exactly one, and the document subject of the model serves a single row of the rules otherwise. When the amounts come from the model and exactly one of the two kinds
  is a credit note, the model's kind stands with `readers_differ` (the sign belongs to the amounts).
- **Level and name.** `fieldLevel` returns `check` for a field with `readers_differ`, whatever its confidence. `receipt.store_extraction` takes for a model run
  `rulesVersion` (the version of the rules and the merge, here `text-rules-2-joint-1`; the stored pipeline version is `<pipelineVersion>+<rulesVersion>`, cut at 100
  characters) and then also `supplierNameGuess`; for a rules run `modelFailure`. Each method takes only its own inputs. For a joint run: when the merged VAT id
  has one of the three new reasons and the books (contacts, then earlier receipts) know exactly one name for it, that name wins (`name_by_vat_id`), and a model's name
  that has nothing to do with it (neither name's words, without legal form and connectors such as "&" and "und", contain the other's) adds `readers_differ`;
  otherwise the model's name stays; only when the model gave none may the guess find one by search (`name_by_search`). The audit log holds `rulesVersion` and
  `modelFailure`, never the guess.
- **The model fails** (any code, also an answer the command refuses): on a first reading, when the rules read something useful (gross, issue date, document number or
  supplier VAT id: one test for both slices, `rulesUseful`), a run of the method `rules` is stored with `modelFailure`, whose problem (the code of the model's
  failure) is added to the run's problems; the receipt gets the values of the rules and goes to review. Nothing useful, or a second reading (`replaces`): the
  failed model run as before, the receipt keeps what it has.
- **The page.** The note of a model run says in one more sentence that MARIE also read the text of the PDF and compared both, when any field carries one of the
  three reasons. The note of a rules run with the cause of a failed model does not claim that no model was in use: it says the model could not read, the values
  come from the text of the PDF, names the cause in the problem list, links to the settings for a problem of the provider (for a person who may set up) and offers
  "Noch einmal lesen lassen". `readers_differ` is the first of the reasons that lower a value and comes before the quiet sentence of a name from the books; its
  sentence says that the value of the text is entered; the name (from the books) and the kind (sometimes the model's) have sentences of their own. `readers_agree` and
  `read_by_rules` have no sentence. The texts of the setting page that said MARIE reads no receipts without a model (a leftover of slice 2) are corrected.
- **Benchmark.** The extractor `joint` beside `ollama-vision` and `text-rules` takes the options of both and merges with `mergeReadings`; a failing model leaves the
  rules' values (without their name guess), as on the server.

Deviation: none from the design. Existing tests of the server that run a real PDF through a mock model (the model alone) now give the job a reader without text
(`pdfText`), so that they stay about the model alone; the joint reading has its own file, `receipt-joint-reading.test.ts`.

Limits: the value the model read instead is not shown or stored (a person sees the rules' value and the mark, not what the model said); the rules' amounts win even
over a model breakdown that adds up (a total before a discount, a deposit, read the same by the rules, then also stands where the model was right); a receipt
waiting in the model queue shows no values of the rules; the text layer is read twice (once for the rules, once inside the model's extractor); the three reasons
come with the first merge only, an older run has none; the rules' guess of the name is used as a search key only when the model gave none; the name test of two
unrelated names knows no abbreviations ("Muster" for "Muster Handels" is related, "MH" is not); never run through the server with a real model; the new
sentences were not read by the owner.

### Measured (2026-12-17)

The model alone and the joint reading (`gemma4:12b`, rules with the own VAT id from the set) over the same 100 documents of the development split of the owner's
set, reviewed labels, on the owner's machine. Shares of the documents, right / wrong / missing; fields without labels left out.

| Field | Model alone | Joint |
|---|---|---|
| Gross | 87 / 10 / 3 | 86 / 11 / 3 |
| Net | 53 / 33 / 14 | 52 / 33 / 15 |
| Document date | 87 / 7 / 6 | 84 / 10 / 6 |
| Document number | 74 / 20 / 6 | 75 / 19 / 6 |
| VAT id (of 56 labelled) | 48 / 8 / 0 | 53 / 3 / 0 |
| Tax breakdown | 43 / 52 / 5 | 45 / 49 / 6 |
| Currency | 94 / 3 / 3 | 93 / 4 / 3 |

- **Agreement is the gain.** Where both read the same, the value was right for gross in 98 %, the VAT id in all, the date in 96 %, the number in 94 %; where only
  the model read one, for gross in 81 %, the date in 91 %, the number in 74 %. Agreement covers 36 to 48 of the 100 documents per field (59 for the currency).
- **The values hardly change**, because the two rarely differ (1 to 8 % per field). Where they differ, the rules were right for every VAT id; the number was even; for
  the date the model was right more often than the rules (4 to 1), and the one gross and the one currency were the model's. Every such field says "Bitte prüfen".
- Too few to change the table of section 4 for the date. If a larger run shows the same, the date is the field where the model's value should stand.
- Limits: the rules were written with this split in view, the held-out split was not used; the labels of the old system are wrong in part (the owner's sample: for
  the date more often unclear than right), above all for net; one model, one run; the supplier's name is not compared (no books in the benchmark).

## As built (2026-12-17, review fixes, `text-rules-3`)

The follow-up review of 2026-12-17 (M-1 to M-8, M-10, M-11) was checked against the code with a failing test each; all of them held. `TEXT_RULES_VERSION`
is `text-rules-3`. The tables above belong to `text-rules-2`.

- **Mixed rates with a 0 % row.** The H-1 fix wanted a tax label or a `0,00` on every 0 % line and so refused `Porto  0 %  50,00` beside a 20 % row. The
  strict condition now applies only to a solution made of 0 % alone (and that is refused while any other rate is printed); a 0 % row beside rows of another
  rate needs its printed `0 %` outside a discount word and a breakdown that adds up to a total. An aborted search (too many combinations, or a rate with more
  than 24 amounts beside other rates) confirms nothing: no breakdown and no lone total (M-10).
- **Amounts.** "Gesamtpreis" is a strong total label only on the line of the amount, not as the header of an item column (M-2); a minus before or behind the
  amount counts with a space, a currency sign or brackets, `Summe - 12,00` (a dash after a word) does not (M-5).
- **Numbers.** A token is no number when it is a date as a whole (`RE-2026-03-15` is a number), when it is the front of an amount or an amount, when it stands
  farther from its label than `LEFT_MAX_GAP` line heights, or more than `ABOVE_MAX_LINES` below it (M-1).
- **Identifiers.** All 26 known ISO codes and the signs of the other dollars are read for the currency (M-3; several
  currencies: see below); a Romanian id of up to five digits needs its label (M-4); an Irish id of the old form with `+` or `*` is refused instead of shortened.
- **Tax note, kind, seller.** Negations of a tax note are whole words, `No.` and `No:` are the abbreviation of "number" (M-6); "Rechnungskorrektur" and
  "Korrekturrechnung" count as credit words everywhere and no longer as invoice words, "Invoice to" is no invoice title (M-7); a seller label counts only in
  the run of the value or the run right before it, a company that stands in another column or is a floor ("2. OG") or a weight ("5 KG") does not end the seller's
  block (M-8). `taxNoteOf` takes the text with its spaces now (the model path passes `evidence.upper`).
- **Labels.** A value halfway between two lines does not take the label of a line that has a value of its own further right; the remembered place of a label
  includes the end of the span (M-11).
- Limits: the thresholds of the new checks were set from invented documents; on the private development split `text-rules-3`
  equals `text-rules-2` overall (43.3 % weighted, all documents; fewer wrong gross totals and document numbers, a few right values left out).
  M-9 (OCR box scaling) is not part of this work.
- **Several currencies.** Knowing all ISO codes made Euro invoices that also print amounts in CZK or PLN ambiguous (4 % of the private development split
  lost their currency). Since then a document with several currencies has the one that stands right at its total, when only one does; else none.

## As built (2026-12-17, slice 4)

Built: scans and photos (JPEG, PNG) and PDFs without usable text are read by the rules over the text that the local recognition of
[ADR-0059](0059-local-text-recognition-for-scans.md) gives, with or without a model. No migration. Section 3 is amended (see there); ADR-0059 section 1 is changed by this
slice.

- **The reader knows where its text came from.** `readByRules(evidence, own, { source })` takes `text_layer` (default; the output for a text layer did not change) or
  `ocr`. For `ocr`: no `documentNumber` is stated; when no amounts are confirmed and the kind is not in conflict, the only distinct amount of money (two decimals,
  above zero; the same count as the model path's rule, `moneyAmounts` in `ollama-vision/spans.ts`) is the gross, confidence 0.7, reasons `ocr_grounded`,
  `only_on_document`, `recognised_once`, sign by the existing convention for a credit note (then at most 0.5 with `sign_inferred`); `grounded` becomes `ocr_grounded`
  on every field; what no check protects against a misread character (issue, due and service date, VAT id, payment reference, a total that stands alone or a stated zero
  rate, the tax note) is capped at 0.8 and gets `recognised_once`; amounts that add up, a valid IBAN, the currency and the kind keep their confidence. The tax note is
  stated from recognised text too (confidence 0.8; the mark asks for a look as before). `TEXT_RULES_VERSION` is `text-rules-4`. Deviation from the brief: the payment
  reference is capped like the dates (it has no check either); the brief did not name it.
- **The job, without a model** (`#processRules`): requests now also come for JPEG and PNG, and for a PDF whose text layer is no usable text (`hasUsableText`, one helper,
  the test of `createContext`) the isolated recognition (`maxPages` 3) runs, when `textRecognition()` is true. A PDF with text that gave nothing useful is not recognised.
  No files, a failed recognition or nothing useful: the receipt stays in the inbox, no run, a code in the log (`rules: the text recognition could not read the document`,
  `rules: nothing useful read`). The `pipelineVersion` of such a run is `text-rules-4-ocr:<OCR_VERSION>`. `askForRulesReading` asks for an image only when the port says
  `textRecognition()`, so the page never says "is being read" for nothing. Test option: `ocrText` (also makes `textRecognition()` true).
- **The job, with a model** (`#process`, all three commands): the text of the document is read once and beside the model: the job starts it (`#textOf`: text layer, else
  recognition), hands the same promise to the extractor (`extract(file, { text })`, `ExtractOptions` in `@marie/extraction`: the text layer evidence is no longer read twice
  either) and after the model's call runs the rules over it and merges with `mergeReadings` as for a text PDF. A model that fails on a first reading leaves the rules'
  values exactly as in slice 3 (the rules are read from the same promise in the failure path). Without the files everything is as before. The version of the rules in a joint
  run is `text-rules-4-ocr` (the recognition's own version stands in the extractor's version, and the whole must fit 100 characters); `JOINT_VERSION` is unchanged (the
  merge did not change). Checked: a value capped at 0.8 that the model confirms reaches 0.9 (`readers_agree`), level supported.
- **The page.** The note of a rules run over recognised text (told by `ocr_grounded` or `recognised_once` on a field) is "Aus dem Foto oder Scan gelesen" (the same for
  the variant where the model failed); a joint run over a scan says one sentence (`extraction.model.jointScan`), not the one about the text of a PDF and the older one
  together; `recognised_once` has a sentence and stands in the list of lowering reasons after the more telling ones; `readers_differ` has a variant for a photo
  (`readers_differ_scan`); the running state says seconds for a photo; the upload list follows a rules reading at 700 ms, then 2 s after 10 s and 5 s after 60 s, up to ten
  minutes, and stops when the page is left. The texts of the setting page and the hint say what is true with and without the model files.
- **Benchmark.** `text-rules` takes `--ocr <folder>` and reads documents without usable text through it; `joint` too, with one recognition per document shared by both.

### Measured (2026-12-17, slice 4)

Development split of the owner's set, 315 scans and photos, reviewed labels, shares only (the document text and the values are not printed). Rules over the recognised text, no model.

| Field | Right | Wrong | Note |
|---|---|---|---|
| Issue date | 66 % | 0.3 % | rest none |
| Gross, without the only-amount rule | 30 % | 4.4 % | |
| Gross, with the only-amount rule | 54 % | 4.8 % | that rule alone: right in 99 % of its cases |
| Document number | 33 % | 15 % | not stated (limit 12 %) |
| VAT id (of the labelled ones) | 87 % | 4.5 % | |

Net and tax could not be judged: in every case where the gross was right and the net differed, the label holds no tax at all.

Beside `gemma4:12b` on 100 scans: the same gross in 53 of 54 cases, the same date in 63 of 63; the values hardly change; the model failed on 5 documents.

Held-out split, 152 scans and photos, the finished code:

| Field | Right | Wrong |
|---|---|---|
| Issue date | 66 % | 1.3 % |
| Gross | 59 % | 4.6 % |
| VAT id (of the labelled ones) | 82 % | 13 % (few documents) |

This is the second look at the held-out split. The first found the gross wrong in 9.9 %: an only amount with a printed minus was stored as negative, which the
first measurement of the development split had not shown because its script took the amount without its sign. In every one of these cases the amount was right and the sign
was not (a payment slip shows the debit of the payer's account with a minus). The development split alone shows the same fault (11 of 77), so the fix rests on it: the only
amount is negative only when the document calls itself a credit note. After the fix the only amount is right in 76 of 77 cases (development) and 35 of 35 (held-out).
Amounts that add up are the ones the page does not mark; they are right in about nine of ten cases on both splits (91 % and 90 %), less often than in a text layer, and
a person cannot tell the others by a mark.

The tables above were measured before the review fixes (`text-rules-3`) were merged. The merged rules (`text-rules-4`) give the same on the development split:
issue date 66 % right and 0.3 % wrong, gross 54 % and 4.8 %, VAT id 87 % and 4.5 %; amounts that add up are right in 89 % of their cases. The held-out split was not
looked at again.

Limits: every capture of a photo now costs a child process with up to about 1 GB for a few seconds; a scan uploaded before stays unread until it is uploaded again; the
lane of the rules is shared with the text PDFs (a scan takes 3 to 20 s, longer on a small machine, and the PDFs behind it wait); a scanned page inside a PDF with text is
not read; the model files are looked at once per process (a restart after `pnpm ocr:models`); the held-out split is used up for scans; the new sentences were not read by the owner; nothing was seen by eye or on a phone; the read of a real photo through the server and the real model files is
tested with a generated receipt only (`ocr-isolation.test.ts`).

## As built (2026-12-18, a number of something else)

A parking ticket without a document number got the number of the payment card as its document number. The label finder folds
hyphens and dots to spaces, so "Karten-Nummer" or "Card number" held the bare label "Nummer" or "Number". Since `text-rules-5` a bare
number label ("Nummer", "Nr", "Number", "No") that follows a word, joined by a hyphen, a dot or one space, is the label `otherNumber`
unless the word names a document (`DOCUMENT_WORDS` in `ollama-vision/labels.ts`). The rules then read no document number there, and a
value of the model that stands there is scored as a role conflict. A value after a number label that is a masked card number or four
groups of four digits is never taken; a run of 13 to 19 digits is refused only after a bare label, because an invoice number can be as
long.

Limits: the list of document words is MARIE's own ("Ticket" counts as a document); a card number without any label and a glued
compound the label list does not know are not covered; tested with invented lines, not with the ticket that showed it and not on the
benchmark splits. That a small-amount invoice needs no number is § 11 Abs 6 UStG (not read again at the source for this change).

## As built (2026-12-18, rows of an item table)

A leasing invoice with two rows of one rate ("Servicepauschale", "Leasingentgelt"; each with net, rate, tax and sum under the headers
"Nettobetrag … Gesamtbetrag") and a line "TOTAL in EUR" was read with the first row as the whole invoice: the column header
"Gesamtbetrag" made the sum of the first row a total, and a breakdown took one row per rate at most, so the rows together were never
tried. Since `text-rules-6` a line with exactly one printed rate that carries a base, its tax and their sum is a row of an item table.
When there are two or more such rows and all of them together are an amount beside the label of a total, they are the breakdown,
added up to one row per rate, and a breakdown made only of some of them is dropped. The base and the tax of such a breakdown are sums
that the document does not print.

Limits: the rows need all three amounts on their line (a table with net and tax only, or with the rate in the header, is read as
before); a line that can be read as two different rows, or more than 200 rows, switches the rule off; a summary row that itself
prints base, tax and sum on a line with the rate counts as a row, so the sums no longer meet the total and the rule does nothing;
the receipt gets one line per rate, not one per row of the table; the tax of an added row can differ from base times rate by more
than a cent. Tried on the leasing invoices of the owner's export by a script that prints no values (25 of 25 read with the total),
with invented lines in the tests; the benchmark splits were not run again.

## As built (2026-12-20, payment reference labels and a misread identifier)

Found on an Amazon invoice with the line `Zahlungsreferenznummer 3BTSBQ74P2SV03I8`: the rules found no payment reference (labels match whole
words, the compound was not listed), so the model's reading stood, and it had read the `I` as `1`. Two changes, `text-rules-10` and post-processing `6`:

- Labels (`labels.ts`): a label of the document number or the payment reference may be followed by `nummer`, `nr`, `number` or `no`, glued or
  apart ("Zahlungsreferenznummer", "Zahlungsreferenz-Nr.", "Reference no."), without an entry of its own. Not for the other roles; "Ihre Referenz"
  stays the customer's, a bare "Nr"/"Ref" is still no label, `Karten-Nr.` and `Card No` are still other numbers.
- Snapping (`snapToTextLayer` in `confidence.ts`, in `withConfidence`, so for the model alone and, through its prediction, in the joint reading): when a
  PDF has a text layer (not recognised text) and the model's document number or payment reference is not in it, but exactly one distinct token of at
  least 6 characters with a digit equals it after I/L/1, O/0, S/5, B/8, Z/2 are folded, the token is the value, with the reason `matched_text_layer`
  and the confidence of a grounded value. None or several: unchanged. The review page says it ("Aus dem Text des PDFs übernommen: …").

Limits: the pairs are a judgement (D/0, Q/O, G/6 left out); a token split by spaces in the text layer is not found; a value of the rules that
differs still wins in the joint reading (`readers_differ`); not run with the benchmark or a real model; receipts read before keep their values until read again.
