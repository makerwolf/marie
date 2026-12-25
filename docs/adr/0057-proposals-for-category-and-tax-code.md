# ADR-0057: Proposals for the lines of a receipt: amounts from the totals, category and tax code

- Status: Accepted (2026-12-13), built 2026-12-13 except assigning for
  e-invoices
- Decided by: the owner, in two question rounds on 2026-12-13 after the
  first receipt read by a real model ("auf dem Beleg steht zum Beispiel
  Diesel, daraus wissen wir, dass es KFZ ist")
- Date: 2026-12-13
- Builds on [ADR-0030](0030-model-extraction-and-confidence-on-review.md)
  (which left out suggestions for category and tax code, supplier history
  and item texts) and
  [ADR-0056](0056-extraction-set-up-in-the-web-app.md)

## Context

The first real run (a photo, counts and codes only) proposed eight header
values and no line: the model gave net and gross, but no tax breakdown,
and a line is made from the breakdown only. The page shows the sums of
the lines, so the two amounts that were read stayed invisible, and the
note counted eight fields to look at where seven marks were drawn (the
service period carries its mark on two fields, the two totals carried
none). No receipt, read by a model or from an e-invoice, ever arrives
with a category or a tax code: the person chooses both on every line.

Read from the code: a receipt knows its supplier as text (name, VAT id),
not as a contact. The model reads no item texts. The categories of the
country template carry plain-language examples ("Treibstoff, Service,
…") and a default tax code.

## Decision

### 1. Lines and amounts when the tax breakdown is missing

- Without a usable tax breakdown, one line is proposed from the totals
  when they agree: net and gross give the tax as their difference; a tax
  total that was read must agree with it. The line is always marked
  "Bitte prüfen" with the reason that it was derived from the totals.
- The totals the document states are shown under the amounts ("Laut
  Dokument") with their marks, also when there is no line, and the page
  says when the lines add up to something else.
- The note counts exactly the marks that are drawn; the service period
  counts once.
- A run records why no lines were taken: the model gave no tax
  breakdown, or its arithmetic did not pass.

### 2. Where a proposal for the category comes from

In this order; the first that has an answer decides, and a field never
has two sources:

1. **The series.** A receipt of a receipt series takes category and tax
   code from the template, as before (ADR-0044).
2. **The content.** What was bought, in words, is assigned to one of the
   organization's categories (section 3).
3. **The history.** The category of earlier receipts of the same
   supplier (section 4).
4. Nothing.

A proposal fills empty fields only. It never overwrites a value a person
set, never makes a receipt `ready` and never books.

*Changed 2026-12-18:* the history comes before the content when it agrees
(series, history, content, nothing); see "As built (2026-12-18, history
before content)" at the end.

### 3. From the content: two steps

- **Reading.** The extractor reads, per row of the tax breakdown, a few
  words that say what was bought ("Diesel", "Druckerpapier", "Hosting
  Dezember"): the **subject** of the line. It becomes the description of
  the proposed line. This changes prompt and schema, so the pipeline
  version changes and the benchmark runs again. An e-invoice has its item
  texts already.
- **Assigning.** A second, short call without the image gives the model
  the subject and the organization's active categories of the receipt's
  direction (name and examples) and asks for one of them or none. It
  runs for e-invoices too, when extraction is on.

Reading stays the same for every organization and measurable by the
benchmark; assigning is measured apart. One call with the category list
in the prompt of the image was the alternative: one step, but the
measured prompt would differ per organization.

Rows of one rate hold one subject: two different things at the same
rate fall into one line with the category of the larger one, and the
person splits it. Item lines of their own stay out (the model read none
in the benchmark).

### 4. From the history

- **The same supplier:** the VAT id when the new receipt has one;
  otherwise the name without case, accents and a legal form at its end
  (GmbH, AG, e.U., …). No fuzzy comparison: a missing proposal is better
  than one from a supplier that only sounds alike.
- **Which receipts count:** booked ones of the same direction, imported
  ones too; not rejected ones and not those in review. The last five.
- **Agreement:** with three or more, at least three share the category
  and the newest is among them; with one or two, all agree. Otherwise
  no proposal, and the page says that earlier receipts of the supplier
  had different categories.
- The history needs no model: it works with extraction off and for
  e-invoices and receipts filled in by hand, as soon as supplier name or
  VAT id are known.

### 5. The tax code

1. From the history: the code earlier receipts of the supplier had with
   this category and this rate.
2. Otherwise the default tax code of the proposed category, when it fits
   the rate that was read.
3. Otherwise none.

At 0 % no code is ever proposed from the rate: reverse charge, a small
business and an exempt supply cannot be told apart from the rate. (One
exception since 2026-12-16: a note printed on the document, see "A tax
note on the document" below.) A code is never
derived from the rate alone. The vehicles of the settings (ADR-0038)
play no part: "Diesel" leads to the vehicle category with its default
code, and the history proposes the right one from the second receipt on.

### 6. What the page says

A proposal from the history carries a quiet mark of its own ("Wie bei
früheren Belegen dieses Lieferanten"), not one of the three levels of
ADR-0030: those speak about the document, this one about the books. A
proposal from the content alone says "Aus dem Inhalt des Belegs
vorgeschlagen, bitte prüfen". When content and history agree, the quiet
mark stands. A mark disappears when the person changes the field.

## As built (2026-12-13, section 1)

- A line from the totals needs net and gross, both read, with the same
  sign and a gross not smaller than the net; a read tax total must agree
  within one cent. Its description is the rate when a whole percent
  follows from the totals, otherwise a dash. Its reason is
  `derived_from_totals` and it is never "Im Dokument gefunden".
- **Gross alone gives no line**: a stored line holds net and tax, and a
  rate is not read from a total. The stated gross is shown instead.
- The problems `lines_no_breakdown` and `lines_breakdown_failed` replace
  `lines_not_taken` (kept for stored runs). A breakdown that failed can
  still be replaced by the line from the totals.
- "Laut Dokument" shows the totals of a model run while they are
  unchanged, and those of an e-invoice only when there are no lines or
  the lines differ. After lines with other sums are saved, the block is
  gone.
- The note counts the marks of the stored receipt: while a person edits
  a field its mark goes and the count stays until saving.
- A receipt read before this change is not read again (only a receipt in
  the inbox is). Seen in tests only, not by eye or on a phone; the
  sentences were not read by the owner.

## As built (2026-12-13, the supplier history)

`receipt.line_proposals` (read, `receipts:read`) computes the proposals
when asked; nothing is stored. The review page fills them into empty
category and tax code fields of a receipt that can be edited and is not
of a series, and "Speichern" and "Als bereit markieren" store them.

- The mark is gone after a reload: the values are stored then, and a
  stored line does not say that its value came from a proposal.
- Earlier receipts count in the status `booked` or `imported`. The
  categories of imported closed years are imported accounts, mostly
  archived, and an archived category is not proposed: after a move from
  another system the history starts with the open years.
- Different earlier tax codes, or one that is no longer valid, fall to
  the category's default code when its rate fits.
- The database looks at the newest 300 candidates by the first word of
  the name or the VAT id; the exact comparison is in code.
- Rates are compared with a cent of tolerance; lines with tiny amounts
  are ambiguous.
- An agent gets the proposals from the command and applies them with
  `receipt.update`.
- The `imported` case has no database test. Nothing was seen by eye, on a
  phone, in dark mode or in English; the sentences were not read by the
  owner.

## As built (2026-12-13, the subject and assigning)

Migration 0092 (two more field names of a run). Pipeline
`prompt3-schema2-post2`, with `-assign1` when assigning was tried.
Results: [spike 0044](../spikes/0044-subject-assigning-results/README.md).

- A proposal from the content is stored with the run (fields
  `lineCategories`, `lineTaxCodes`), unlike one from the history: its
  mark stays after a reload until the person changes the field.
- The model answers with a number of the list or 0 for none; nothing
  else is accepted. Candidates are the active categories of the
  receipt's direction, without system accounts and without template
  accounts that have no examples; at most 80, and 20 subjects per call.
- A failed assignment never fails a run (`categories_not_assigned`).
- **Not built: assigning for a structured e-invoice** (section 3 wants
  it); such a receipt gets proposals from the history only.
- Measured with `gemma4:12b` only: the 20 synthetic documents (weighted
  93.8 % as with the prompt before; no field worse) and 60 invented
  subjects against the 30 expense categories of the Austrian template
  (60 of 60, with accepted neighbours for some). Real subjects, income
  categories and own categories without examples were not measured, and
  the private set was not run again.
- The prompt of assigning speaks of an expense category for an income
  receipt too.
- The subject of the document as a whole is used for the line from the
  totals only; several things at one rate give one subject.
- Never run through the server with a real model; nothing was seen by
  eye or on a phone; the sentences were not read by the owner.

## Reading again, and a hint of the person (2026-12-13, built 2026-12-14)

Two additions the owner asked for after the first real runs.

**Reading again.** A receipt in review can be read once more by the
model ("Noch einmal lesen lassen", `receipt.extract` with
`replace: true`). What the model reads replaces the values and lines of
the receipt, also those the person changed; what it does not read stays.
The result is applied only if the receipt is still in the state it had
when the run started (a hash of its state), otherwise the run ends as
`not_applied`. Not for a structured e-invoice and not for a receipt of a
series.

**The hint.** The person can say in one line what the receipt is
("Tankrechnung Firmenauto"): `extractionHint` on the receipt, at most
200 characters (migration 0093).

- It goes to the assigning step only, as context for all subjects of the
  receipt, marked as data. The reading of the image does not see it: a
  hint must not change what is read from the document.
- Where the model read no subject for a row, the hint is the subject, so
  assigning runs also then.
- It is entered at upload (one field for all files of that upload), on
  the review page, and in the dialog of reading again (prefilled). An
  agent passes it at `receipt.capture`. A change of the hint alone
  starts no reading and keeps the status.
- It is no line description and no part of the booking. The audit log
  holds only that there was one. It goes to the configured local model
  only.
- Not for structured e-invoices (capture ignores it, a change is
  refused) and receipts of a series.

The upload field is emptied after each upload, so that a text does not
go along with unrelated files. Since 2026-12-16 each file in the upload
list says what became of its hint (stored, or not taken: the document was
there already, or it is a structured e-invoice); before, the owner took
the empty field for a lost text.

**Asked before the reading (2026-12-16, the owner's wish).** A file
uploaded in the web app without a hint is stored only (`read=later`,
`readLater` of `receipt.capture`); the upload list asks at each file what
it is for, and the button starts `receipt.extract` with the answer, also
with none. A hint given before the upload starts the model at once, as
before. The first reading on the review page asks the same in a dialog.
An agent that captures without `readLater` starts the model at once. The
question lives in the page: after leaving it, the receipt waits unread in
the inbox (uploading the same file again asks again); nothing in the list
marks such a receipt.

Limits as built: the upload sends the hint in a request header
(percent-encoded), not in the address; no test of the refusal
on a series receipt; the assigning with a hint was never run against a
real model, so whether it improves the categories is not measured;
no e2e test of either addition; nothing was seen by eye, on a phone, in
dark mode or in English; the sentences were not read by the owner.

## A tax note on the document (2026-12-16)

The owner's case: a supplier in another EU member state prints "Steuerfrei -
Innergemeinschaftliche Lieferung - Artikel 138 Richtlinie 2006/112/EC" on a
0 % invoice. The words say what the rate cannot, so the code is proposed.

**What is built.**

- `packages/extraction/src/ollama-vision/tax-note.ts`: a pure function over
  the compact text of the PDF (`TextEvidence.compact`, accents folded again
  there). It says `intra_community_supply` for the supply of goods in German,
  English (also "intra-EU supply"), French, Italian, Spanish and Dutch, also
  across a hyphen or a line break. It says nothing for a service
  ("Leistung"), an acquisition ("Erwerb"), a phrase after a negation ("keine
  innergemeinschaftliche Lieferung"), and when the text also holds a
  reverse-charge note (Steuerschuldnerschaft, Übergang der Steuerschuld,
  autoliquidation, ...) or a triangular-transaction note. The model is never
  asked: prompt and JSON schema are untouched. The result is the optional
  prediction field `taxNote` (not scored by the benchmark: it is not in its
  field list); `POSTPROCESS_VERSION` is 3.
- `receipt.store_extraction` resolves the code country-neutrally: of the
  organization's country, valid on the date of the receipt, usable for a
  purchase (the side rule of `taxCodeRatesOf`) with category
  `intra_community`; exactly one such code, else none. In Austria that is
  `AT:vat.intra_community_acquisition`. Expense receipts only; none when the
  supplier VAT id that was read starts with the organization's own country
  code. It works without a category and when the assigning step failed or did
  not run.
- `proposeFromPrediction`: the code goes on every proposed line with tax 0
  and a net that is not 0, over the history and the default of the category.
  Lines with tax keep the rules of section 5. Net and tax stay as read. The
  field `lineTaxCodes` records it with source `document_note` and reason
  `from_document_note` (level `check`; no migration, the field name existed).
- Review page: the mark "Auf dem Dokument steht „innergemeinschaftliche
  Lieferung“, bitte prüfen" stands on the code by itself, also without a
  category and after the person chose one, until the code changes. It counts
  as a field to look at. The history proposals and the default code of a
  chosen category fill empty codes only and do not replace it.

**Limits.** Only PDFs with a text layer (no scan, no photo; OCR is not
built). It needs the model run, so nothing happens with the extraction off.
Austria has one acquisition code, at 20 %: goods at a reduced rate get the
wrong code until the person changes it (since 2026-12-23 there is one per
rate, [ADR-0070](0070-tax-owed-by-the-recipient-is-booked-when-it-arises.md);
the proposal still takes the highest). A structured e-invoice gets none
(its category code is not read into a tax code). Other notes (reverse
charge, export, small business) are not read. The phrases were tried on the
text of one real invoice (German); not run against a real model; the sentence was not read by the owner.

## A parking ticket without tax (2026-12-19)

The owner's case: the parking ticket of a municipal short-stay zone prints one amount and no tax at all. The run ended with "no tax
breakdown was found" and no line. The owner wants category vehicle costs and the code without input tax.

**Sources.** The UFS (RV/0057-K/04, read on 2026-12-19) holds that providing parking as a fee-charging "Kurzparkzone" is
"jedenfalls als hoheitliche Tätigkeit" to be qualified. The proposal does not rest on this: input tax is only the tax shown on an
invoice (§ 12 Abs 1 Z 1 lit a UStG), so a ticket that shows none gives none, whoever issued it. The Salzburg act itself and the UStR
were not read. No tax advisor reviewed it.

**What is built** (no migration; `text-rules-7`, `joint-2`).

- `packages/extraction/src/text-rules/parking.ts`: the rules state `taxNote: parking_without_tax` when the text has a word of parking
  ("Parkschein", "Parkticket", "Parkgebühr", "Kurzparkzone", ...) and no sign of a tax anywhere: no tax word, no percent sign, no VAT
  id. On such a ticket the fee ("Parkgebühr 3,00", not a tariff per hour), one total beside any label, or the only amount is the
  gross. Net and tax stay unstated. The word found is the subject when the model read none.
- `proposeFromPrediction` makes one line from it (net = gross, tax 0, reason `no_tax_shown`, never quiet), for expense receipts and only
  while no tax was read: a model may see on a photo what the text recognition missed. "Gross alone gives no line" stands for every
  other document.
- Category and code come from the country module (`chart.parkingWithoutTax`), by key; Austria names `AT:ea.vehicle_costs` and
  `AT:vat.input.none`. The supplier history goes before this category, this category before the model's choice. The code has the
  source `no_tax_shown` and a mark of its own on the review page.

**After the first real ticket (2026-12-19, `text-rules-8`).** The owner's ticket does not say "Parkschein" anywhere: it says "Ticket",
"hinter die Windschutzscheibe legen" and "Handyparken". These hints (and "Parkzeit", "Parkdauer") count too; the line is then called
"Parkschein". A windscreen alone does not count (a repair). The only date of such a ticket is the document date whatever stands near it.

**Why parking only.** An invoice of a foreign supplier without any tax word may be a reverse charge; "no tax shown" alone must not
propose "no input tax" there. The next section covers the supplier outside the EU.

## A supplier outside the EU without tax (2026-12-20)

The owner's case: a software subscription of a company in the United States, in Euro, with a discount after the subtotal and no word of
a tax charged. The rules read the total only, so there was no line and nothing that could carry a tax code.

**Sources.** A service to a business is supplied where the recipient runs the business (§ 3a Abs 6 UStG). When the supplier has no
seat or establishment in Austria, the recipient owes the tax (§ 19 Abs 1 zweiter Satz UStG; UStR Rz 2601 in the version of 10.12.2025,
which also names the exceptions: admission to events, letting of land, tolls for federal roads). Monaco counts as France (§ 1 UStG). Read
at RIS and in the UStR on 2026-12-20; no tax advisor reviewed it.

**What is built** (no migration; `text-rules-9`, `joint-3`).

- `packages/extraction/src/text-rules/third-country.ts`: the rules state `taxNote: third_country_without_tax` when the address of a third
  country stands outside the recipient's block and no tax is shown. Nothing is said when a tax, a rate above 0 or "incl. VAT" is
  printed, a member state or a VAT id of one stands outside the recipient's block, or the words speak of goods (shipping, customs) or of
  a service taxed where it takes place (hotel, taxi, flight, admission). A one-stop-shop number (`EU...`) and a British id are allowed.
- The total is then the net amount, the tax 0 and the breakdown one row at 0 %, all with the reason `no_tax_shown`, which is never
  quiet. The subtotal before a discount is not taken for the net amount, also when a model does so. When the model reads a tax, its amounts
  stand and the note is dropped.
- `receipt.store_extraction` takes the code from the country module (`chart.serviceFromThirdCountry`; Austria:
  `AT:vat.reverse_charge.foreign_service`), for expense receipts, not for a supplier VAT id of the own country. One code that all earlier
  receipts of the supplier had on their lines without tax goes first: section 5 gives no history code at 0 %, but here the supplier and
  the kind of document are the same. Source `foreign_supplier`, reason `from_foreign_supplier`, with a mark of its own.
- A name before a legal form behind a comma is read whole ("Example AI, Inc."; before: "Inc.").

**Limits.** That it is a service is an assumption; goods without a word of shipping get the wrong code until the person changes it.
Always 20 %, also for an electronic publication (10 %). The lists of countries and words are MARIE's own, in English and German, and not
complete. An EU supplier who prints a reverse-charge note still gets no code. The service period of the item line is not read. The
category needs the history or a model. The benchmark was not run again; one real invoice went through the job over in-memory stores
with a mocked model.

**Limits.** German words only. A ticket that prints a VAT id or "0 %" is read as before. Two possible amounts give none. A tax that the
text recognition and the model both missed gives a wrong line, which is marked. A document dated before the knowledge of the country
module gets no code. With only zero-emission vehicles the general vehicle category is proposed all the same (same line of the E 1a).
Other fees of authorities are not recognised. Tried on one real ticket of the owner by script (rules only); the benchmark not
run again, nothing seen by eye; the sentences were not read by the owner.

## Order of building

1. Section 1 (lines from the totals, stated totals, the count).
2. The history (sections 4, 5 and 6; no model).
3. The subject (reading; benchmark again).
4. Assigning.

## Consequences

- A receipt can show a category nobody chose. Every proposal is marked
  and stays in review.
- The content goes before the history: a snack at the filling station is
  not booked as fuel because fuel was bought there before.
- A wrong default code of a category (a deductible light truck in the
  non-deductible vehicle category) is proposed until the person corrects
  it once.

Open, to decide when the piece is built: how a proposal and its source
are stored on a line; what an agent sees of it; whether assigning is
measured in the benchmark with the template's categories.

## Alternatives considered

- **History only:** traceable and without a model, and the first
  recommendation of the main session; but the supplier says little at a
  filling station, a supermarket or a marketplace, and the words on the
  receipt say it at once (the owner).
- **A fixed word list (Diesel → vehicle):** no model, but never complete,
  and in every language again.
- **The tax code from the rate alone:** fills every line, but is wrong
  for the first car receipt, a small business and a foreign invoice, and
  a wrong tax code is the most expensive mistake on the page.
- **Bind vehicles to receipts now:** right for the deduction, but a slice
  of its own.

## As built (2026-12-16, the description of a line)

The description of a receipt line was stored (at most 300 characters) and often held what the reading found ("Diesel"), but no
screen showed it. `AmountBlock` has an opt-in prop `descriptions`: the review page and the template of a receipt series switch it
on, the booking without a document on the bank page does not.

- The field "Beschreibung (freiwillig)" has the name of the chosen category as its placeholder, because a blank description is
  saved as that name (`reviewForm.ts`, `seriesForm.ts`: unchanged rule). It is read-only with the form.
- A description that still equals the name of the category before is that name: when the category changes (the choice, or a
  proposal of the supplier history) it becomes blank and follows the new one; any other text stays. One pure helper,
  `descriptionAfterCategory` in `reviewForm.ts`, serves both places.
- An edit is unsaved input and leaves the marks of a proposal on category and tax code alone (they compare those two fields
  only); the mark of the lines as a whole ("Die Summen gehen nicht auf" and the like) goes with any change of a line, as before.
- A refusal of `lines.N.description` shows at the field (it was mapped to the amount before).
- Limits: the field is not offered for a booking without a document; the extraction, the e-invoice reading and the import are
  unchanged; not seen on a real phone or in English by eye (the e2e test of the phone review takes its accessibility check
  with the date field scrolled into clear view, because the longer form moved it under the sticky bar).

## As built (2026-12-18, description from the hint and from earlier receipts)

When a reading is applied (`receipt.store_extraction`, job channel), the description of the proposed lines is chosen in this
order, after the proposal is final (also with a document note and without categories):

1. The hint of the person (`extractionHint`, read from the receipt when the run is stored): when the proposal has exactly one
   line, its description is the hint, cut to 300 characters. With several lines the hint changes nothing.
2. The supplier history, where rule 1 did not apply: the newest earlier receipt of the same supplier (booked or imported, same
   direction, the five of `pickHistory`, newest first by document date, then creation) with the same number of lines and, at
   every position, the same net and tax. Each line takes the description of the earlier line at its position, but only a real
   text: not empty, not "-" or the en dash, not a bare rate text such as "20 %" or "13,5 %". A line whose earlier description is
   not real keeps what it has. Pure function `describeFromHistory` in `supplier-history.ts`; `HistoryLine` carries
   `description`.
3. Otherwise the subject of the document, else the rate text, as before.

The subjects handed to the assigning step stay the document's subjects. The history is now fetched whenever a supplier key
exists and the receipt belongs to no series (before: only with categories).

Limits: no mark on the page says where a description came from; the history rule needs equal net and tax at every position, so a
changed amount gives no description; a hint is not used for several lines; receipts read before keep their text until read again;
the person's hint is not rewritten by a model.

## As built (2026-12-18, history before content)

Found in real use: a parking ticket was assigned "Reisekosten" although the
person had booked every earlier receipt of that supplier on "Kfz-Kosten".
Three causes, three fixes.

- **Order.** In a run (first reading and reading again) the category of a
  line is, in this order: the series (unchanged), the supplier history
  when it agrees (section 4), the model's assignment, nothing.
  `assignCategories` in `packages/receipts/src/extraction.ts` asks
  `proposeFromHistory` for every line; where it gives a usable category that
  one is taken, else the model's. The tax code follows section 5 for the
  category that was taken. The history needs no model, so the run now also
  takes it when the assigning gave nothing, failed, or there was no model:
  the run of the rules (ADR-0060) and a model run without categories
  (`receipt.store_extraction` calls it whenever the run has lines).
- **The record.** An entry of `lineCategories` taken from the history carries
  `source: 'history'`; its held reason is `from_history` (before: always
  `assigned_from_subject`), the field's reasons list both codes if both
  occur. The page draws the quiet "Wie bei früheren Belegen dieses
  Lieferanten" for it, also after a reload, and the note does not count it.
- **Agreement.** An earlier receipt whose stand-in category cannot be
  proposed today (archived, or not of the receipt's direction) does not vote,
  neither for a category nor for `mixed`; a receipt without a category still
  counts. Newest first [A, A, X, X, X] with X archived gives A.
  `supplierReceipts` still counts all earlier receipts read. The description
  of `receipt.line_proposals` says so.
- **Examples.** `vehicle_costs` and `vehicle_costs_zero_emission` name
  "Parken, Maut" among their examples (`packages/country-at/src/chart.ts`),
  which the assigning prompt shows to the model.
- **Tax code follows the category (web only, `AmountBlock.tsx`).** When a
  person changes the category of a line and its tax code was proposed and not
  chosen (the stored run still holds it as `category_default` or
  `from_history`, a history proposal filled it in this session, or an earlier
  category change on this page put it there), it is replaced by the default
  code of the new category if that code is in the list valid for the receipt
  and its rate fits the amounts of the line (one cent tolerance, never for a
  line without tax, as `rateFits`), else cleared. A code the person chose, or
  one from a note on the document, stays. An empty code gets the default as
  before (without the rate check). No new mark is drawn for the replaced code.

Limits:

- Receipts read before keep the model's category until read again.
- A history category wins over a clear content hint: if a supplier sells
  different things, the person must change the category (the mark says where
  it came from). A line the history does not cover (no stand-in, mixed
  categories, fewer than three of five) is assigned from the content as before.
- Each line takes the stand-in of the earlier receipts by rate, else the largest
  line; a receipt with several lines of different categories at one rate can
  therefore give the wrong one.
- The "proposed, not chosen" state of a code lives in the page (lost on
  reload, except what the stored run says).
- Tested with unit tests (agreement, run, marks), one in-memory run of the
  rules and a component test of the code change; no e2e, no run with a real
  model, nothing seen by eye or on a phone; the handbook sentences were not
  read by the owner.
- Sources for the examples: LStR 2002 Rz 375 counts "Mautgebühren,
  Parkgebühren" among the actual costs of a car (read in the Findok result
  list on 2026-12-18, not the whole Randzahl). That parking and tolls are
  "Betrieb" of a car for the exclusion of input tax (§ 12 Abs 2 Z 2 lit b
  UStG) was **not** found in the UStR (Rz 1931 assumed, not read): the
  default tax code of the category stays a proposal the person checks. Not
  reviewed by a tax advisor.

## As built (2026-12-21, a rounding cent between the printed amounts)

A till may round net and tax each up from the gross, so that the printed net and tax add up to one cent more than the amount paid (48,09
gross, 8,02 tax, 40,08 net). When the lines built from a reading miss the read gross total by at most one cent per line, the gross and
the printed tax stay and the net of the line with the largest net gives way (`net_adjusted_to_gross` among the reasons of the `lines`
field; for the line of the totals the net becomes gross minus the read tax). The header totals stay as printed, so "Laut Dokument" shows
the printed net. Limits: only gaps up to one cent per line; the net, not the tax, gives way; receipts read before keep their lines until
read again; not tried with a real model run.

## As built (2026-12-22, no VAT on a document whose recipient owes it)

A tax code of the kind `reverse_charge` or `intra_community` on a purchase means the document shows no VAT: the line carries tax 0 and the
booking computes the owed tax from the rate of the code. The review page wrote the rate of such a code into the line, so the tax was taken out
of the amount and the booked payment was too low.

- Amount block (review, series template, booking without a document): choosing such a code sets rate 0, also over a typed or stored tax;
  leaving it for a code with tax sets that rate again. A category default of this kind goes only onto a line without tax. Rate, tax and the
  rate chips give way to a sentence: what is computed for the VAT return and whether it is deducted (code `inputDeductible`, and the scheme as
  `asset.classes` says it for today).
- A stored line that holds tax is not changed: the page names both ways out (set the tax to 0, or choose another tax code if the invoice shows
  VAT) and offers the first as a button. Foreign VAT is no Austrian input tax; how it is to be treated is not decided here.
- `receipt.mark_ready` and booking refuse such a line (check `line_tax_on_recipient_owed`); `receipt.update` stores it. A receipt dated
  before the knowledge of the country module is judged by the codes of the first known day.
- The posting policy refuses it for every caller (`tax_on_recipient_owed`); before, the tax on the line was only compared with
  the computed one. A reversal is not affected.
- The supplier history and the category default never propose such a code for a line with tax, and earlier lines with one are no vote.

Limits: the sevdesk import's account mapping still accepts such a code for a source rate of 20 %; a receipt from such a row stays in review.
Entries booked before are not searched or changed. The deduction named on the page follows the tax profile of today, not of the payment date.
Seen in e2e screenshots only (`e2e/owed-tax.spec.ts`: German, light, desktop and phone); the sentences were not read by the owner.

## As built (2026-12-26, one totals area)

Under the lines of a receipt stood up to three groups of totals: "Summen", the block "Laut Dokument" (section 1) and the form "Gedruckte Summe
weicht ab". Once a printed total was held, "Summen" showed it instead of the sum of the lines, so the same figure stood there three times and the
sum of the lines nowhere (found by the owner on a receipt whose VAT is not deducted). One area takes their place
(`ReceiptTotals.tsx`, the rules in `receiptTotalsModel.ts`). It answers whether what is recorded fits the document:

- It fits, or no amount of the document is known: net, VAT and gross of the lines; "Stimmt mit dem Beleg überein" where the document's are known.
  An uncertain reading of a total never counts as a match (the line was made from the same reading): one mark for the three totals stands there.
- It differs by more than one cent per line: what is missing or too much, both figures side by side, a button that adds the missing line and one
  that says the document was misread (the totals then follow the lines). It stops nothing; what is booked is what is recorded.
- No line yet: the amount of the document and a button that makes the line.
- An expense whose gross fits and that has a line with a code without tax: the VAT of the document is not deducted, which is no difference. The
  server's checks `net_total_differs` and `tax_total_differs` are silent then too.

The totals a run read stay stored when a person changes the lines; before, saving replaced them with the new sums and the difference was gone.
The code `AT:vat.input.none` is called "Ohne Vorsteuer (keine oder ausländische Umsatzsteuer)" since then; key and booking are unchanged.

Limits: a receipt nobody read has no field for a printed total any more (`receipt.update` still takes one); who corrects a misread amount only in the
line has to press "Falsch gelesen" too, else the list, the duplicates and the bank matching keep the read gross; a misread structured e-invoice
says "Stimmt" after "Falsch gelesen" and a reload; the case without a line has component tests only; nothing says that a supplier of
another member state charged VAT on goods (Q-84); seen in e2e screenshots, not on a real phone; the sentences were not read by the owner.
