# Spike 0020: receipt inbox and review screen (ADR-0018, step 2)

Status: built and tested on 2026-11-26, on the foundation of [0019](0019-web-shell-notes.md). Builds on the receipt commands
([0016](0016-receipts-files-notes.md)), the booking policy ([0012](0012-cash-basis-posting-notes.md)) and the amount block the owner
shaped in the benchmark review tool ([0008](0008-bench-review.md)): the interaction is carried over, not the code.

## What was built

- **Belege (inbox)** `/receipts?status=`: upload by button and by dropping files anywhere on the page, several at once, one after
  another with progress per file; result per file: *new* (link), *already there* (link to the existing receipt), *refused* (with
  the server's reason). Tabs: Eingang, Zu prüfen, Bereit, Gebucht, Abgelehnt (imported receipts are not part of the inbox), newest
  first, paged. Row: file-type mark, supplier (or file name), number, date, gross amount, what is missing. Keyboard: arrows,
  Home/End move between rows (roving tab stop), Enter opens; arrows move between the tabs. Empty states explain the two ways receipts
  arrive.
- **Prüfen (review)** `/receipts/$id`: document on the left fitted to its pane, fields on the right (two tabs on a phone).
  Header fields, the amount block, actions (save, mark ready, reject, reopen, book), the frozen and rejected states, a guard
  against losing unsaved changes (navigation, reload).
- **Booking** as three visible steps in one dialog: payment date, account and supply date; the **draft with its lines and warnings,
  before posting**; the posted entry with its number and the way to the next receipt. If posting fails the draft stays and the dialog
  says so, with a link to it.
- **Journal**: newest first, the amount from the list itself (no request per row), a link from a receipt-based entry to its receipt.
- **One date field** (`ui/DateField`), used for every date of the review and the booking, and now also in the tax-settings step of the
  setup (the native date input is gone).

## Interaction decisions and why

**The amount block** (binding design of the owner): one line per tax rate; amount as printed with a **Brutto | Netto** radio pair;
category (searchable combobox: name or key, arrows, Enter); tax code (native select); **rate and tax as a linked pair**: the side
that was typed is the input, the other one shows the server's calculation, italic, sunken and labelled "berechnet"; one-click rate
chips (the distinct rates of the codes valid on the date, plus 0 %), which also pick the code that goes with the rate; add and
remove lines. **Totals are text** (net, tax, gross), always the sums of the lines. A printed total that differs is entered through
"Gedruckte Summe weicht ab"; the difference is a hint, never a block. A bare `1.234` is refused with a hint (`ambiguousAmount`).
Format errors show at once, "still missing" errors only after a save or ready attempt (no red screen before the first keystroke).
Rules between the fields: choosing a category brings its default tax code (and that code's rate) unless a code was chosen; choosing a
tax code replaces the rate only while the rate is still the previous code's (nobody typed another); a rate that differs from the
code's is a hint from the server (`rate_differs_from_code`).

**A stored line is net and tax**, not what was printed, so the form shows it as the gross amount with the tax typed, which gives back
exactly the stored net and tax; the rate is calculated. Printed totals that differ from the lines are kept as the override.

**Dates** are typed as text (`15.3.2026`, `15.03.26`, `15.3.`, `1503`, `150326`, `15032026`, ISO) and read at once ("Gelesen als
Sonntag, 15. März 2026"); on leaving the field a readable date is written in full; an impossible day is named. Two-digit years are
20yy; no year means the current one. This is reading a text, so it runs in the browser (`lib/dateInput.ts`, tested); the server
validates the ISO date it receives anyway.

**Payment date default** (decision): the document date for till receipts and for receipts marked as already paid, otherwise today.
Reason: a till receipt was paid on its day; for an invoice the person usually books when he pays, and the date decides the booking
date and, on cash-basis VAT, the VAT period (0012), so it is stated in the hint and easy to change. **Supply date** is pre-filled with
the end of the service period, else the issue date; the hint says that it decides the tax rate and that the preview names a change of
the rate around it (the booking command's warnings `rate_date_assumed`, `tax_point_assumed`, `tax_differs_from_rate` are translated).

**Why a draft before posting.** `receipt.book` creates the draft, `journal.post` posts it. The preview is the draft itself, so the
person sees exactly what would be posted and the warnings, and can discard it (the receipt returns to ready). Closing the dialog
leaves the draft; the receipt then shows "Buchungsentwurf vorhanden" with a button that reopens the preview.

**Document viewer.** The server sends files with a sandboxing policy, so the browser's PDF viewer does not work: the bytes are fetched
with the API client (`GET /api/files/{id}`, so every view is in the access log, `no-store`, never put in a cache) and drawn by
pdf.js onto a canvas; images are shown from a blob URL; XML shows a notice and a download. Fit to height is the default; fit to
width, zoom (x1.25 steps), rotate, page turning. Keys outside fields: `h`/`0` height, `w` width, `+`/`-` zoom, `r` rotate, Page
Up/Down pages. A raster image is never enlarged beyond two device pixels per image pixel (`maxImageScale`); a PDF canvas is drawn at
the device ratio, at most 2, and lower for very large pages. The bytes and the pdf.js document are dropped when the viewer unmounts.

**Keyboard.** Whole flow without a mouse (tested): `g r` to the inbox, arrows and Enter, Tab through the fields, Ctrl/Cmd+S saves,
Ctrl/Cmd+Enter does the next step (mark ready, then open the booking), Enter in the dialog, `n` for the next receipt (outside
fields; also in the "booked" dialog). All listed in the help overlay (`?`) under "Beleg prüfen". On the review page `n` is ignored
while there are unsaved changes.

## Server changes (all of them)

1. **`receipt.derive_amounts`** (new, `receipts:read`, risk read, `@marie/receipts/src/derive-amounts.ts`): the arithmetic of the amount
   block. Input: the lines as typed (amount, gross/net, rate, tax, which side was typed, tax code), an optional date and the printed
   totals; output: net, tax, gross per line, totals (sums, or the printed value where given), differences, field errors as codes,
   warnings. Rounding is half away from zero on integer minor units, the rule of `applyBasisPoints` in `@marie/core` (which it
   calls); BigInt inside; no floats. It is the calculation of the review tool (0008), ported once into the domain package and
   tested (32 unit tests plus command tests). The browser parses no amount and does no arithmetic.
2. **`tax_code.list`** (new, `ledger:read`, `@marie/ledger/src/tax-profile.ts`): the codes of the organization's country module valid
   on a date (key, direction, category, rate in basis points, whether input tax is deductible); empty outside the knowledge range.
   The module has no labels, so the app names the Austrian codes in its message files and builds a name from category and rate for
   any other.
3. **`journal.list`**: new input `order: oldest | newest` (default oldest), new output per entry: `debitTotals` (sum of the debit lines
   per currency, from one grouped query for the page) and `sourceId`. Repository port: `debitTotals(entryIds)` and `order` on
   `listEntries` (memory and PostgreSQL implementations, tested).
4. **`receipt.list`**: new input `order`, new output per receipt `fileMimeType` and `fileName` (no bytes); `order` on
   `ReceiptFilter` (both repositories).
5. **No change to the content security policy.** pdf.js 6 needs no `eval`; its worker is a file of this origin (`worker-src` falls back to
   `script-src 'self'`); fonts are drawn as paths (`disableFontFace`), so `font-src` is not involved; its data files (character maps,
   standard fonts, colour profile, decoders) are served from `/pdfjs/` on this origin (`connect-src 'self'`); the canvas and blobs fit
   `img-src 'self' data: blob:`. One limit: WebAssembly needs `'wasm-unsafe-eval'` in `script-src`, which the policy does not
   have; pdf.js falls back to its JavaScript decoders for JPEG 2000 and JBIG2 images (shipped as `*_nowasm_fallback.js`) and the colour
   transform. Not exercised with such files; see open points.

Tests of the server changes: `packages/server/src/country-commands.test.ts` (tax codes, derive, journal list order and totals),
`packages/receipts/src/derive-amounts.test.ts`, `packages/db/src/journal.db.test.ts`.

## Structure and how the next screens plug in

```
packages/web/src/features/receipts/
  ReceiptList.tsx, UploadPanel.tsx, useUploadQueue.ts   inbox, drop target, upload queue (XHR progress, one at a time)
  ReviewPage.tsx        layout, tabs on a phone, shortcuts, navigation guard, frozen / rejected states
  ReviewFields.tsx      header fields, derive query (debounced 300 ms), save / ready / reject
  AmountBlock.tsx       the amount block (Amounts.module.css)
  BookDialog.tsx        payment form, draft preview, posted entry
  reviewForm.ts         form <-> command input, errors by field (no arithmetic)
  taxCodes.ts           codes valid on a date, names
  viewer/               DocumentViewer, pdf.ts (pdf.js, lazy), fit.ts (geometry)
packages/web/src/ui/    DateField, Combobox (new); packages/web/src/api/files.ts (upload and download)
packages/web/build/pdfjs-assets.ts   Vite plugin: pdf.js data files under /pdfjs/
```

Approvals (next step) can reuse `EntryLines` (journal) for the preview of what an agent asked for, `DateField`, `Combobox`,
`describeError`; the review's `findNext` (a query for "the next item") suits an approvals queue. Errors from the server
are mapped to fields in `reviewForm.ts` (`fieldOfValidationError` reads the path at the start of an `invalid_input` message;
`checksByField` attaches the server's checks to fields).

## Dependencies added

| Package | Version | Licence | Why |
| --- | --- | --- | --- |
| pdfjs-dist | 6.5.438 | Apache-2.0 | renders PDF pages in the browser (loaded only when a PDF is opened: a 444 kB chunk, the worker 1.2 MB) |

pdf.js ships data files that the build copies to `/pdfjs/`: Foxit standard fonts (BSD-style, PDFium), Liberation fonts
(**GPL-2.0 with the font exception** of Red Hat's licence file), openjpeg (BSD-2), jbig2 and qcms wasm (Apache/MIT), quickjs (MIT).
Their licence files are copied with them. They are data files fetched at run time, not linked code; the Liberation licence is the
one to look at (open point). An optional dependency of pdfjs-dist (`@napi-rs/canvas`, MIT) is installed by pnpm for Node use and
is not part of the build. `check-licenses.mjs` is unchanged (all on the allow list).

## Accessibility

Axe (WCAG 2.0 to 2.2 A/AA) on every new screen and state in four combinations (de-AT/en, light/dark): inbox empty, uploads, drop
overlay, review of a PDF, amount block with errors and hints, ready, booking form, preview, done, frozen, image, rejected, leave
guard, and a phone (inbox, review fields, document tab): **zero serious or critical violations**. By construction: the listbox and
combobox patterns, tabs with arrow keys and `aria-selected`, status words with shapes (hollow, half, filled, square), labels and
`aria-describedby` on every field, `role=status`/`alert` regions for save, calculation, upload results. Not done: a manual
screen-reader pass of the amount block and the viewer (the canvas has a text label only, not the text of the page).

## Not built

Marking duplicates other than by identical bytes; extraction (nothing is read from the document); a text layer over the PDF (select
and copy); thumbnails of multi-page PDFs; payment hints (`alreadyPaid`, IBAN) as fields (only `alreadyPaid` is read, for the default
payment date); editing the lines' descriptions (built 2026-12-16: the field "Beschreibung (freiwillig)", ADR-0057 "As built (2026-12-16, the description of a line)"); bulk actions; counts on the tabs; the
access-log screen; booking several receipts at once; foreign currencies (the server refuses them at "ready").

## Open points

- **Liberation fonts in the build** (GPL-2.0 with exception): drop them from `/pdfjs/standard_fonts/` if the owner wants none; PDFs
  with non-embedded Arial/Helvetica then fall back to a built-in substitute. Needs a decision.
- **WebAssembly under the content security policy:** adding `'wasm-unsafe-eval'` to `script-src` would let pdf.js use its faster
  decoders; not changed. Scanned PDFs with JPEG 2000 or JBIG2 images should be tried before the step is called done.
- `receipt.update` replaces all lines; saving a receipt with a changed line gives all lines new rows (positions stay 1..n).
- "Next receipt" takes the oldest receipt in "Zu prüfen", else in "Eingang", asking `receipt.list` twice on each review page.
- Newest first means newest created, not latest date; a date order for the journal needs a cursor on (date, id).
- A receipt in `ready` with a changed field returns to `needs_review` on save (the server's rule); the screen says so before.
- The payment date default (document date for till receipts and receipts marked as paid, else today) is a product decision to
  confirm; so is "Bezahlt von: Privat" meaning a contribution (Einlage).
