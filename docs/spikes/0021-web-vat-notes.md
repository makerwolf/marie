# Spike 0021: VAT return screens and polish (ADR-0018, step 3)

Status: built and tested on 2026-11-26, on [0019](0019-web-shell-notes.md) and [0020](0020-web-receipts-notes.md). Builds on the
computation of the return ([0014](0014-uva-report-notes.md)) and the filings and the period lock ([0015](0015-filings-notes.md)).
Nothing tax-related here is reviewed by a tax advisor; the screens show what the server computes and say so.

## A. Polish

1. **Entry descriptions are data.** `receipt.book` builds the description from the supplier and the document number as printed
   ("Bürobedarf Hofer GmbH 2026-0042"); without both, from the file name. The English word "Receipt" is gone. The screens say where an entry
   comes from ("Beleg") from `sourceType`, in the user's language (booking preview, journal detail).
2. **The receipt link appears once**, in the header of the entry (journal detail: "Herkunft: Beleg · Beleg öffnen"; the booking
   preview needs none, the person is on the receipt). The per-line column exists only when the lines of one entry belong to
   different receipts (`receiptsOf`).
3. **Names, not keys.** Accounts by name, tax codes by the country module's label; the keys are in a tooltip (`title`) and in a
   closed "Technische Angaben (für den Support)" disclosure on the entry page. The category search still finds by key.
4. **Tax-code labels belong to the country module.** `TaxCode.labels` (optional, by locale) in `@marie/country-api` with a conformance
   check (when present: the module's first locale is required, only the module's locales, no empty text; tests in `conformance.test.ts`);
   `@marie/country-at` labels all ten codes in de-AT and en ("20 % Normalsteuersatz", "Reverse Charge – Auslandsleistung", "Vorsteuer
   nicht abziehbar", ...; names only, no legal claim); `tax_code.list` returns them; the app's own naming table is removed. A code without
   labels is shown by its key.
5. **Dialogs: a body that scrolls and a footer that stays** (`Dialog` takes `footer`). The booking dialog's actions are always visible.
6. **Review layout, found by measuring.** (a) The odd gap above the organization bar was a real bug: the side navigation was a grid cell
   spanning both rows and as tall as the window, so on every page shorter than the window the "auto" row of the top bar grew. The side
   navigation is now `position: fixed`; the top bar is 56 px on every page. (b) The review page scrolled as a whole at small heights because
   visually hidden (absolutely positioned) text inside the fields pane escaped the pane's clipping; the panes are now positioned, so the
   document pane reaches the bottom of the window and only the panes scroll. Both are asserted in the end-to-end test (bar height, pane
   bottom, no page scroll at 620 px high, independent scrolling of the fields).
7. **Decisions taken, defaults pending the owner's confirmation:** the payment-date default (document date for till receipts and receipts
   marked as already paid, otherwise today); "Bezahlt von: Privat" books against the private account (a contribution, Einlage); the
   Liberation fonts stay in the build under `/pdfjs/standard_fonts/` (GPL-2.0 with the font exception; their licence file
   `LICENSE_LIBERATION` and the Foxit/PDFium `LICENSE_FOXIT` are emitted next to them, as are the licence files of the wasm decoders); no
   `'wasm-unsafe-eval'` in the content security policy.

## B. Umsatzsteuer

**Overview** `/vat?year=&kind=`: the periods of a year (months or quarters, by the filing frequency of the tax profile unless the person
chooses), each with its state in a word and a shape: *Nichts gebucht*, *Zahlen vorhanden*, *Vorbereitet*, *Eingereicht* (with date),
*Korrektur begonnen*, *Nicht verfügbar*; a drift marker ("Zahlen weichen ab"), counts of errors and notes, the estimate (a credit as
"Guthaben"), a note when a submitted return of another period locks part of it. Periods outside the country module's knowledge or inside
an imported year show the reason (translated for the codes the app knows, the server's sentence otherwise), not an error, and have no link.
Year switch (previous, next, list), months/quarters switch.

**Period** `/vat/$kind/$year/$number`: state and form; actions; problems; the comparison with the stored state; the figures; the estimate.
- *Figures:* line number, the form's label, amount; lines with contributions open a **drill-down** (disclosure under the line): entry
  (link to the journal entry, which links to its receipt), tax point, description, account name, tax-code name, "Umsatzsteuer/Vorsteuer ·
  Bemessung/Steuer", signed amount. A prepared or submitted period shows the stored figures ("wie eingereicht"), a period without a
  filing the live ones.
- *Estimate:* marked "Schätzung" (badge and sentence), with the server's own note (kept in its language: it is the module's sentence about the
  formula and its limits). A negative payable is a credit.
- *Problems:* errors (blocking) with "Was zu tun ist" and a link to the entry; warnings and request notes as hints. Known rules have
  sentences in both languages, any other shows the server's message.
- *Comparison:* when the live figures differ from the prepared or submitted state, the lines the server names (`differingKeys`) are shown
  side by side, "wie vorbereitet / wie eingereicht" against "jetzt". The browser subtracts nothing.
- *Actions* (only with `filings:write`; without it the page says so and shows no button): **Vorbereiten** (blocked with the reason while
  there are errors), **Neu vorbereiten**, **Vorbereitung verwerfen**, **Datei exportieren** (dialog; the tax number is typed there,
  separators like `12-345/6789` are removed, nine digits are required, it is cleared from the form as soon as the file is made and is not
  stored anywhere; the download is the command's content with its file name), **Als eingereicht markieren** (dialog: date, optional
  reference, and the sentence that this locks the period's tax postings until a correction; disabled while the figures drift), **Korrektur
  beginnen** (dialog: what it unlocks). Refusals have plain sentences from their codes: period not supported, checks failed, has problems,
  already filed, changed since prepared, invalid submission date, imported year, and for a posting into a filed period "als eingereicht
  markiert: gesperrt, bis Sie eine Korrektur beginnen" (the draft stays, as the booking dialog says).
- The actions appear only after the stored filings of the period are loaded (a first version let a click through while the state was still
  being fetched; found by the keyboard test).

## Server additions (read-only, all)

- **`vat_return.periods`** (`ledger:read`, in `@marie/ledger/src/vat-return.ts`): the periods of a year with their states in one call (so the browser
  computes nothing): state, the prepared/submitted/superseded filing, drift, coverage by another period's submitted filing, error and
  warning counts, the estimate of the payable, and for a period that cannot be computed the code and message. Frequency from the tax
  profile at the end of the year; `kind` overrides.
- **`tax_code.list`** gained `labels`; **`receipt.book`** builds its description without a language word (A1); the country API and module as
  in A4.
- Not added: labels of the form lines by locale (the module has one wording per line, in German; the English UI shows it as it is: an
  open point); a list of the filings per year (the period call and `vat_return.list` suffice).

## Dependencies

None.

## Tests

Component tests (`features/vat/vat.test.tsx`, 14): overview states and notes, unavailable reasons, month names in English, year and kind
requests; period lines, drill-down, estimate marking, read-only role, problems and blocking, prepare, drift comparison, export validation and
download without keeping the number, a refused export, marking with its lock sentence, a refused marking, correction, an unavailable period, a
period that does not exist. Server: `country-commands.test.ts`, `conformance.test.ts` (labels), `country-at` (every code named).
End-to-end (`e2e/vat.spec.ts`, 9): two receipts booked in July through the commands, overview, period with drill-down to the entry and its
receipt, prepare, export (a download named `*.xml` that parses as XML), mark as submitted, a booking into July refused in plain words with
the draft kept, a reversal dated August refused (the tax point stays in July) and July unchanged, start a correction (state changes, the
reversal is possible, July changes), drift after a booking, a problem entry, a keyboard-only pass, a phone. Axe: zero serious or critical
violations on every new screen and state in four combinations.

## Open points

- Form line labels exist only in German; an English label per line needs the module to carry them (same mechanism as tax-code labels).
- The server's estimate note is English text from the module; it should become a message key.
- A reversal of a booking in a submitted period is refused by the lock, as designed in 0015; the screen says what to do only for postings
  (the draft dialog), not yet in the journal's reversal action (there is none yet).
- Which receipts and entries a period's lock refuses is shown only when one tries; a list "locked by this return" would help.
- The overview's months for a year before the first tax profile say "no tax settings" and still compute figures.
