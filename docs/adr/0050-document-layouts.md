# ADR-0050: Layouts of outgoing documents: areas with places, the version in the snapshot, the real PDF as the preview

- Status: Accepted (2026-12-11); slices 1 to 5 and five parts of slice 6 built
- Decided by: the owner (2026-12-11, 35 questions answered in one
  session), written by the main session
- Date: 2026-12-11

Builds on [spike notes 0024](../spikes/0024-invoices-notes.md) (MARIE's own
document layout, the deterministic PDF, the preview),
[ADR-0019](0019-reopening-issued-invoices.md) (a reopened invoice is
rendered again from its snapshot) and
[ADR-0039](0039-scan-to-pay-code-on-invoices.md) (the payment code).
The term **Layout** is in [CONTEXT.md](../../CONTEXT.md).

## Context

The owner wants an editor in which a person sets how invoices and estimates
look: fonts, where the parts stand, and so on, and sees the result while
doing it.

Today (read from the code on 2026-12-11):

- One renderer, `renderInvoicePdf` in `packages/einvoice/src/invoice-pdf.ts`
  (pdfkit), draws invoices, estimates, cancellation documents, advance and
  final invoices. Every coordinate is a constant, after DIN 5008 form B.
  The line table breaks pages itself.
- An organization can set a logo (fixed place top left, 60 x 20 mm), a
  footer text and the texts of a document. Nothing else.
- Fonts: Inter regular and bold, Latin subset only, no italic. A name such
  as "Łukasz" or "Yılmaz" has no glyphs.
- The file is PDF/A-3b with the invoice XML attached, so every font must be
  embedded. The same snapshot gives the same bytes and the same content
  hash.
- An issued document's PDF is stored at issue. Reopening renders again from
  the frozen snapshot, which holds the logo of the issue day, and refuses
  when the hash did not change (`nothing_changed`).
- The preview of a draft is the real PDF, rendered by the server and shown
  in the browser.

What the law says about the look of an invoice (§ 11 UStG 1994, read at
RIS in the version of 2026-12-11; five passages checked again by the main
session): it lists what an invoice must contain (Abs 1 Z 3 lit a to i,
Abs 1a, Abs 5) and says nothing about where on the page or in which size.
Abs 2 allows statements in other documents the invoice refers to. For
business papers, § 14 Abs 1 UGB (registered businesses: Firma, Rechtsform,
Sitz, Firmenbuchnummer, Firmenbuchgericht, and the name of a sole
proprietor when it differs) and § 63 Abs 1 GewO (a natural person not in
the Firmenbuch: name and Standort der Gewerbeberechtigung) ask for
statements of the business. Not read: the UStR 2000 on form and
legibility. Not reviewed by a tax advisor.

So the law leaves the look free, and the risk of a layout editor is of
another kind: a layout that drops a required statement, or one that looks
right with three lines and breaks with forty.

## Decision

### 1. A layout is a record, and it has areas

A **layout** says how an outgoing document looks, not what it says. It is
data with a fixed schema that carries a schema version from the first day.
The editor in the browser and agents use the same commands.

A layout applies to documents that go to customers: invoice, estimate,
cancellation document, advance and final invoice. The asset register and
the backup key sheet keep their look.

The page has areas:

| Area | Height | What stands there |
|---|---|---|
| Letterhead | fixed | logo or business name, free of other duties |
| Address field | fixed, locked | return address line, recipient |
| Info block | by content | number, dates, customer number, VAT ids, ... |
| Body | flows over pages | intro text, line table, totals, closing text, payment details with the payment code |
| Footer | fixed | one to four columns |
| Head of following pages | fixed | small logo (optional), document number, page number |

Paper is A4. Another size comes with a country module that needs it.

### 2. Places first, millimetres per element

- An element stands on a **place** of its area (the logo left, centre or
  right; the info block right or left; the payment code left or right).
  Dragging snaps to the nearest place. Sizes and distances are millimetres
  (logo size, page margins, height of the letterhead).
- Per element a person can switch to **free position**: x and y in
  millimetres with an anchor corner, so a right-aligned logo stays right
  when it gets smaller. Free position exists in the letterhead and the
  footer only. In the body the order and the places decide, because a
  fixed position for the totals is not the same spot with 3 and with 40
  lines. The head of following pages has no free position.
- A freely placed element has a frame (width, largest height); text wraps
  inside it.
- The address field is locked: form A or B, window left or right. Fold
  marks and the return address line can be switched off.

### 3. What a layout may not do

- **Required elements** can be styled and moved, never removed. The
  country module names them, the editor shows them as locked. For Austria
  they follow from § 11 Abs 1 Z 3 lit a to i, Abs 1a and Abs 5 UStG:
  name and address of the business and of the recipient, the recipient's
  VAT id where the document carries one, description and quantity, day or
  period of the supply, net amount, tax rate and tax amount per rate, issue
  date, number, the VAT id of the business, and the legal notes of the
  document (reverse charge, exemption, and the others the country module
  writes). That the law would accept some of them elsewhere (Abs 2) does
  not matter here: MARIE's invoice is one document.
- The statements of the business (name, address, VAT id, and what § 14 UGB
  or § 63 GewO asks for, as far as the organization profile holds it) must
  stand somewhere on the first page. MARIE checks this when a layout is
  saved; it does not prescribe the spot.
- Saving is **refused** when an element covers a required element or the
  address field, or reaches beyond the page. Any other overlap is a
  **warning** in the editor.
- When the content of one document does not fit the frame of a freely
  placed element, issuing gives a warning the person must acknowledge
  (the kind `acknowledged_warnings` already holds).
- The accent colour is checked for contrast against the paper.

### 4. What can be set

- **Type**: one base font, optionally a second for titles and headings, a
  base size (about 8 to 11 pt) from which the other sizes follow. Per
  element only "larger/smaller" and "bold". One accent colour for rules,
  titles and the field of the amount due.
- **Line table** (changed 2026-12-16, see "As built (three columns for
  the numbers)"): optional columns (position number, item number, unit,
  discount) shown or hidden, and their order. Description, quantity, unit
  price, tax rate and amount are locked. MARIE computes the widths. Column
  titles stay those of the country module.
- **Footer**: one to four columns; per column fields of the organization
  profile and free text. The profile's footer text becomes such a field.
- **Logo**: belongs to the layout. An organization can store several logos
  and a layout points to one. Name, address and VAT id stay organization
  data: under any brand the same person issues the invoice.
- **Payment code**: an element of the body next to the payment details,
  left or right, at a fixed size. Whether it appears stays a setting of
  the organization (ADR-0039).
- **Switches**: page numbers, fold marks, the footer on every page or on
  the first only.
- Texts (intro, closing, payment terms) are content and stay on the
  document. The language comes from the document, not from the layout.

### 5. Fonts

Fonts are shipped with MARIE; uploading own fonts is a later slice
(licence to embed, missing glyphs, checking an uploaded file). Every
shipped font has Latin and Latin Extended in regular, bold and italic.
This also closes today's gap for names outside the basic Latin range, and
is part of slice 1.

Proposed list (licences read at the sources named, 2026-12-11; the owner
strikes or adds):

| Font | Role | Licence, read at | Also covers |
|---|---|---|---|
| Inter (stays) | sans serif | OFL 1.1, `rsms/inter` LICENSE.txt | Greek, Cyrillic |
| Source Sans 3 | sans serif | OFL 1.1, `adobe-fonts/source-sans` LICENSE.md | Greek, Cyrillic |
| Source Serif 4 | serif | OFL 1.1, `adobe-fonts/source-serif` LICENSE.md | Greek, Cyrillic |
| Lora | serif | OFL 1.1, `cyrealtype/Lora-Cyrillic` OFL.txt | Cyrillic |
| IBM Plex Sans Condensed | narrow, for dense tables | OFL 1.1, `IBM/plex` LICENSE.txt | Cyrillic (extended only) |
| IBM Plex Mono | fixed width | OFL 1.1, `IBM/plex` LICENSE.txt | Cyrillic |

The editor says which fonts have Greek and Cyrillic.

The OFL allows bundling with software under another licence (only the
font stays under the OFL) and embedding a font or a subset in a document
(OFL FAQ 1.3 and 1.12, openfontlicense.org). The font files ship
unchanged with their licence texts.

Not verified:
- Whether the Reserved Font Names of Source, Plex and Lora matter for a
  subset inside a PDF. The FAQ permits embedding a subset and does not
  speak of the name there.
- Whether the `@fontsource/*` packages hold what is needed. They split
  Latin and Latin Extended into separate files, and pdfkit takes one file
  per font; the full files of the upstream releases may be the better
  source. To be settled in slice 1.
- Tabular figures in each font (wanted for amount columns).
- That the Lora repository read is the main one.

### 6. Several layouts, a base and deviations

- An organization has several named layouts; one is the standard.
- A layout has a **base** and **deviations per document kind**. A
  deviation may change the optional table columns, the visible elements of
  the info block and the order in the body. Type, colour, letterhead and
  footer are always the base.
- A draft takes the standard layout; its editor offers another. The layout
  goes along when an estimate becomes an invoice, on duplicating, and to
  the cancellation document and the final invoice.
- A deleted layout that drafts still use: they fall back to the standard.
  The standard layout and "MARIE Standard" cannot be deleted.
- A default layout per contact is a later slice.

### 7. Versions and the snapshot

- Every saved state of a layout is an immutable version, as with the
  organization profile. The editor works on a working copy; "Übernehmen"
  makes a new version. An older version can be brought back (as a new
  version).
- A draft shows the newest version at once. An issued document carries its
  layout version, with the logo, in its snapshot and keeps the look of its
  issue day. A reopened document is rendered with the version of its
  snapshot unless the person chooses otherwise in the draft.
- Today's look becomes the built-in layout **MARIE Standard**. A document
  whose snapshot has no layout is rendered with it, byte for byte as
  before; a test holds this. Otherwise reopening an old invoice would
  report a change where there is none. The organization's present logo
  becomes the logo of MARIE Standard and the default of a new layout.
- MARIE ships two or three further layouts of its own to copy from.
- The PDF stays deterministic: same snapshot, same bytes.

### 8. Who may change a layout

Whoever may change the organization profile. For an agent it is an
ordinary write without approval: every version can be brought back and no
issued document is touched. Tax advisor access reads only.

### 9. The editor

- The preview is always the real PDF from the server, rendered again after
  a change. Handles and frames lie as a layer over the page image. There
  is one drawing path, so what the person sees is what the customer gets.
- The preview is filled with sample documents MARIE brings (short, several
  pages, with discount and advance deduction, with the payment code, with
  a long recipient name, as an estimate), or with a draft or issued
  document of the organization.
- Everything that can be dragged can be set in the properties panel with
  the keyboard. On a phone there is the panel with the preview below it,
  no dragging.

### 10. Slices

1. Data model, commands, a renderer that draws from a layout; MARIE
   Standard byte-identical; the fonts with Latin Extended and italic.
2. Editor with properties panel, real preview and sample documents:
   places, type, colour, table, footer, versions.
3. A throw-away prototype that measures how fast the preview follows
   while dragging; then dragging with handles over the PDF.
4. Free position in letterhead and footer, with the overlap checks.
5. Deviations per document kind, several layouts, the choice on the draft.
6. Later, in this order: a letter paper as background image (it then
   replaces logo and footer), a default layout per contact, own fonts,
   free text fields and further images (signature, seal), a layout as a
   file to pass on, other paper sizes.

After slice 2 the feature is usable, also by agents.

## Consequences

- The renderer changes from constants to areas computed from a layout.
  The hardest requirement of slice 1 is that MARIE Standard keeps its
  bytes.
- The snapshot of a document grows by the layout version; the logo moves
  from the organization profile to the layout (the profile keeps pointing
  to it until slice 5 if that is simpler).
- More font files in the installation and in every PDF that uses them.
- The country module gains a list of required elements. A country that
  asks for a fixed place or size of a statement can say so there.
- A layout file to pass on (slice 6) must carry its logo as a file, not as
  a reference; the schema version is there for that.

## Open

- The speed of the server preview while dragging (slice 3 measures it).
  If it is too slow, the renderer itself would run in the browser too;
  a second drawing path in the browser is not an option.
- The four unverified font points of section 5.
- The UStR 2000 on form and legibility of an invoice were not read.
- Whether a small business must print a notice of its exemption was not
  found in § 11 or § 6 Abs 1 Z 27 UStG; MARIE prints the legal notes of
  the country module as before, and the layout cannot remove them.
- § 63 GewO does not reach the free professions (not verified); which
  statements of the business the first-page check asks for per kind of
  business is decided with the country module in slice 1.

## Alternatives considered

- **A free canvas**, every element anywhere. Refused: an invoice is not a
  poster. The table flows over pages, the address must fit the envelope
  window, and free coordinates cannot be checked by a schema or sensibly
  changed by an agent.
- **Ready-made designs with a few switches.** Too little for a person
  with a corporate design; the shipped layouts of section 7 give the same
  quick start.
- **Drawing the page in the browser for the editor**, the real PDF only on
  saving. Two drawing paths drift apart, and then the editor lies.
- **One layout per document kind.** The letterhead would have to be kept
  equal by hand in five places.
- **Re-rendering issued documents with the current layout.** An issued
  document is a record; its look is part of it.
- **HTML and CSS as the layout language**, rendered to PDF by a browser.
  A browser in the server, no control over PDF/A-3b and the embedded XML,
  and no deterministic bytes.

## As built (slice 1, 2026-12-11)

Schema and check: `packages/einvoice/src/layout.ts` (schema version 1, the
built-in layout as data) and `layout-validate.ts` (`checkLayout`). Fonts:
`fonts.ts`. Renderer: `invoice-metrics.ts` computes every measure of the
page from a layout, `invoice-pdf.ts` draws from it. Store and commands:
migration 0078, `packages/invoicing/src/commands-layouts.ts`
(`layout.list`, `get`, `create`, `update`, `rename`, `set_standard`,
`restore_version`, `delete`), `layout-resolve.ts` (what a document
freezes). The country names the statements of the business through
`invoiceRules.requiredSellerStatements`.

How it differs from the decision, and its limits:

- **No screen.** Layouts are reached through commands and agents only.
  There is no command that renders a layout that is not saved; a layout
  is seen in the preview of a draft once it is the standard.
- **Old documents.** A render without a layout is today's page with the
  two old font files; 26 hashes recorded from the renderer before the
  change hold this (`invoice-pdf.golden.test.ts`, never to be updated).
  A document issued before has no layout in its snapshot and keeps this
  page when it is reopened and issued again, including the Latin-only
  glyphs.
- **New documents** freeze `rendering.layout` (key or layout id and
  version, the data, the logo). With the built-in layout the logo stays
  the one of the organization profile in force. A cancellation document
  takes the layout of its original. A draft follows the standard layout;
  it cannot choose one (slice 5).
- **Fonts** come unchanged from the npm packages `@expo-google-fonts/*`
  (the static files of Google Fonts, a third party's packaging; licence
  "MIT AND OFL-1.1"), about 29 MB in `node_modules`; nothing is in the
  repository. Measured by a test: all six have Latin Extended and a true
  italic; Greek only Inter, Source Sans 3 and Source Serif 4; Cyrillic
  not IBM Plex Sans Condensed; Source Sans 3 has no tabular figures in
  its italic. The italic faces are not used by the page yet. Not checked:
  the Docker image with these packages, and the point about Reserved Font
  Names from section 5.
- **Schema version 1** knows places, not free positions (slice 4), and no
  deviations per document kind (slice 5). Optional table columns are the
  position number and the unit only: a line carries no item number, and a
  discount prints under the description. Unknown keys in layout data are
  stored as given and ignored.
- **Form A**: the letterhead is 27 mm, so the check refuses a logo higher
  than 12 mm and a contact block that is not on the side away from the
  window; the information block starts below a contact block above it.
- **Window right** stands at 120 mm from the left, 75 mm wide: an
  assumption, not checked against a standard or an envelope.
- **Footer**: a column taller than five lines moves the footer up and
  shortens the body, only when a layout is given.
- The heading font is used for the title, the heading of following pages
  and the deductions heading. The draft watermark and the mark of the
  payment code do not scale with the base size.
- An amount column placed left of the description is drawn, but the
  "carried forward" row is only kept from breaking, not laid out for it.
- `layout_invalid` carries its problems as JSON inside the message (the
  command layer has no structured details); the web app has no words for
  the new error codes.
- `layout.restore_version` checks the old version against today's
  profile and can refuse it. `layout.delete` takes `deleted: false` to
  bring a layout back. The name "MARIE Standard" cannot be given.
- Scopes are those of the organization profile (`invoices:read`,
  `invoices:write`), risk `draft`.
- Austria asks for name, address, the VAT id when there is one and the
  register number when the profile holds one. § 63 GewO was not built in.
- PDF/A: four layout renders pass Mustang 2.26 next to the 19 older
  samples (`pnpm --filter @marie/einvoice validate`). Two were looked at
  by the main session as pages; the owner has seen none.

## As built (slice 2, 2026-12-11)

The editor: page "Layouts" (`/settings/layouts`, list with new, rename,
standard, delete) and the editor (`/settings/layouts/<id>`) with the
properties panel, the preview and the versions
(`packages/web/src/features/layouts/`, handbook `docs/handbuch/layouts.md`).
The server gained `layout.preview` (draws a sample document with a layout
that is not saved; with problems it returns them and no page) and
`layout.options` (fonts, ranges, columns, footer fields, samples, the
required statements). The samples are
`packages/einvoice/src/layout-samples.ts`.

Limits:

- **Samples only.** The preview does not take a draft or an issued
  document of the organization (section 9 names both).
- The samples always carry tax at the country's highest taxable output
  rate (20 % without a tax profile), also for a small business that
  charges none. The sample with the payment code has no draft watermark:
  the renderer draws the code on documents that are no drafts only.
- No dragging and no free position (slices 3 and 4); no deviations per
  document kind and no choice on the draft (slice 5). The list page
  already makes, renames and deletes several layouts.
- `layout_invalid` still has its problems as JSON in the message (a
  command error has no place for details); the editor reads the problems
  from `layout.preview` and offers "Übernehmen" only after a check without
  problems, about half a second after a change.
- The version list names "Person", "Agent" or "MARIE", not who it was.
- A logo that was uploaded and not saved yet is shown in the panel from
  the chosen file; the PDF preview shows the stored one.
- The contrast figure in the panel is computed in the browser; the server
  decides.
- The panel is one long column; on a wide screen the preview stays in
  view beside it, on a phone it is below the panel. Seen in two e2e
  screenshots (German, light) by the main session; the owner has seen
  none. No test uploads a logo.
- Measured for slice 3 (2026-12-11, renderer alone, 6 samples × 6 fonts,
  12 runs each at a load average of 8): median 6 to 54 ms per render, 18
  to 30 kB; Inter is the slowest font. The way through the command, the
  transfer and pdf.js in the browser is in "As built (slice 3)".

## As built (slice 3, 2026-12-11)

- The renderer reports where it drew each element (`LayoutFrameReport`: frames in millimetres per page, page size, page count),
  collected where the drawing happens; the bytes are the same with and without it. `layout.preview` returns `frames`,
  `pageWidthMm`, `pageHeightMm`, `pageCount`. Approximations: the logo frame is the layout's box, not the fitted image; the name
  in place of a logo has a fixed width; the address field frame is the drawn recipient text, not the window; the table frame
  leaves out the totals.
- The measuring script was thrown away, as planned. The owner has not dragged anything yet; the main session saw one e2e
  screenshot with frames.

- Frames over the preview page (`LayoutFrames.tsx`, pure geometry in `frameGeometry.ts`): `DocumentViewer` got an optional `overlay`
  render prop (page number and shown pixel size; PDF only, not while rotated), other users are unchanged. Frames come from
  `layout.preview` and follow zoom and resize (mm to pixels). Wide screens only (the width of the side-by-side editor); switch
  "Rahmen zeigen".
- Draggable: logo (to left/center/right, corner handle for width and height, ratio kept unless Shift), contact block and payment code
  (left/right), footer columns (reorder). Address field and return address are locked. One change on release; Escape cancels. A
  logo resize also drives the preview live (no debounce, one change every 150 ms, an older request is aborted): measured in a real
  browser the request takes median 85 ms (short sample) and 97 ms (several pages), request to painted page median 116 and 132 ms,
  max 143 ms, at a load average of about 4.
- The panel got buttons "move footer column left/right", so everything dragging does stays possible with the keyboard.
- Limits: a frame smaller than 24 px is a pointer-only mark (WCAG target size), not a button; dragging the logo onto the place of the
  contact block gives the server's `places_collide` problem (zones do not show the clash); the frames of an old page stay until
  the new answer arrives; no free positions; the footer frames of later pages show but only reorder the columns.

## As built (slice 4, server side, 2026-12-11)

- Free position, schema version 1 (optional fields, a layout without them means what it meant): `letterhead.logo.free` (anchor, xMm, yMm;
  size stays `widthMm`/`heightMm`), `letterhead.contact.free` and `footer.columnFrames[i]` (anchor, xMm, yMm, widthMm, maxHeightMm). x is the
  distance of the anchor-side edge from that page edge, y the distance of the top from the top of the page. `place` stays in the data and is
  ignored while `free` is set.
- Areas (`layoutAreas` in `invoice-metrics.ts`): letterhead = full page width, from the top down to the return address line (27 mm for form A,
  45 mm for form B); footer = full width, the 45 mm above the page bottom (from 252 mm; four columns of eight lines at base size 11 need about 29 mm
  unwrapped). Reported by the renderer (`areas`), by `layout.preview` and, per form, by `layout.options`.
- Check (`checkLayout`, `LayoutProblem.severity`): errors `outside_area`, `covers_required`; warnings `elements_overlap`, and `content_overflows`
  (from `layout.preview` only, after the render). `layout.update` and `restore_version` refuse on errors only. A frame must be 20 mm wide and 5 mm
  high at least. The form A rules and `places_collide` judge placed elements only. Placed elements have their computed place; a placed contact block
  counts as 24 mm high and a placed footer column by its number of items (nominal, no content is measured). The carrier of a required statement is the
  element that is the only one to print it (the contact block for the address when neither the return address line nor the footer prints it, the
  business name in place of a logo, the footer column with the register number).
- Renderer: a free logo box is anchored at its side; a free contact block and free footer columns wrap inside their frame, align to the anchor side and
  draw whole lines while they fit `maxHeightMm`. The frame report gives the frame itself (`overflow: true` when lines were cut). Free footer columns do
  not make the footer grow. A layout without free elements renders the same bytes as before (test with hashes of 68fe821).
- Overflow at issue: `invoice.issue`, `estimate.issue`, a re-issue and a cancellation (it takes what its original acknowledged) refuse with
  `warnings_not_acknowledged` until `layout_content_overflows@layout` is in `acknowledgedWarnings`; the check runs after the page is drawn, inside the unit
  of work. `invoice.preview` and the mail send do not check it.
- Limits: a free name (no logo) is drawn in the logo box and may wrap beyond its nominal height; a footer line that wraps is dropped as a whole; the
  overlap check of placed against free elements uses the nominal heights.

## As built (slice 4, web, 2026-12-11)

- Panel: per logo, contact block and footer column the choice "Platz" / "Freie Position" with anchor side, x, y (and width, largest height)
  (`FreeControls.tsx`). Switching to free starts from the element's frame in the last preview; switching back removes the free position and the old
  place applies again. `footer.columnFrames` follows the columns when they are added, removed or reordered.
- Dragging: a free element moves inside its area (shown lightly while dragging), clamped, rounded to 0.5 mm, relative to its anchor; a corner handle
  resizes the frame of a contact block or footer column; Alt while starting to drag a placed element frees it at the drop point; the arrow keys move a
  focused free frame by 0.5 mm (Shift: 5 mm).
- Warnings stand in their own notice and do not block "Übernehmen"; a frame whose text was cut is marked. The issue dialogs of invoices and estimates
  explain `layout_content_overflows` and offer to acknowledge it.
- Limits: the areas in the browser come from `layout.options`, not from the preview; the start values of a switch to free come from the last preview,
  which is up to 0.4 s old; Alt is read when the drag starts only; the overflow is found when issuing is refused, `invoice.validate` does not report
  it before; the cancellation dialog has no words of its own for it. The main session saw one free-position PDF (the validation case) and one e2e
  screenshot; the owner has seen none. Free positions were not tried with a real logo file in the browser.

## As built (slice 5, server side, 2026-12-11)

- **Deviations per document kind** (schema version 1, optional): `deviations?: { [kind]?: { table?: { columns } } }`. The kinds are those of the printable
  (`DOCUMENT_KINDS` in `@marie/einvoice`): `invoice`, `estimate`, `cancellation`, `advance`, `final`. An ordinary invoice that deducts advance invoices
  (`advanceFinal.kind` `regular`) is an `invoice`. The cancellation document had no mark in the printable; it gets `documentKind: 'cancellation'` (new
  documents only; the field is not drawn). Type, colour, letterhead and footer are always the base.
- **Not built: "visible elements of the info block" and "order in the body"** (section 6). The base layout has no such settings, so there is nothing to deviate
  from; they come with the settings, if ever. Only the table columns deviate.
- `layoutForKind(layout, kind)` (pure, `layout.ts`) lays the deviation over the base and drops `deviations`; the renderer calls it from `documentKindOf(printable)`.
  A frozen layout keeps all its deviations, so the same snapshot gives the same bytes. A layout without `deviations`, or with none for the kind, renders the same
  bytes as before (test; the golden hashes are untouched).
- **Check**: each deviation is judged by the column rules of the base, with paths such as `deviations.estimate.table.columns` and
  `deviations.estimate.table.columns.2`; an unknown kind (`deviations.receipt`), or a deviation that is no object, is `unknown_value`.
- `layout.options` returns `documentKinds`. `layout.preview` takes an optional `documentKind`; the sample builder draws any sample as that kind with its title
  and block (cancellation: reference line; advance: an advance block without deductions; final: one invented deduction). Without it the `estimate` sample is an
  estimate and every other sample an invoice, as before. A `payment_code` sample drawn as another kind than an invoice was not looked at.
- **The choice on the draft**: `layoutRef` on the draft of an invoice and of an estimate: `null` (default), `marie_standard` or the id of a layout. Migration
  0079 adds `document.layout_ref text` (nullable, a shape check, no foreign key: a layout is only marked deleted, and a draft whose layout was deleted falls back
  to the standard when it is drawn; the commands check the id when it is chosen). `invoice.draft.create/update` and `estimate.draft.create/update` accept it and
  refuse an unknown or deleted layout with `layout_not_found`. `invoice.get`, `estimate.get` and every other document output return `layoutRef` and
  `effectiveLayout: { ref, name, versionNo }` (a draft or reopened document: what preview and issue use now; an issued one: its frozen layout; `ref: null` and the
  name "MARIE Standard" for a document issued before layouts, which is drawn as it always was).
- **Resolution** (`resolveDocumentLayout` in `layout-choice.ts`, used by the preview and the issue of both document types): explicit `layoutRef` gives that
  layout's newest version (the key: the built-in layout with the profile's logo; deleted or unknown: the standard); `null` gives, for a reopened document, the
  layout of its snapshot (none: none), else the organization's standard. A cancellation document still takes the layout of its original.
  The issue freezes what was resolved and clears `layout_ref` (it is spent; the row of an issued document may not change otherwise), and so does
  `invoice.reopen.cancel` (restore). A reopened document whose `layoutRef` is set is no longer "nothing changed" by its header and lines alone; the rendered page decides.
- **The layout goes along**: `estimate.convert` and `estimate.duplicate` take the snapshot's layout of the issued estimate (its id if that layout still exists and is
  not deleted, the key for the built-in one, else `null`); a duplicate of an estimate draft keeps the draft's choice.
- Limits: there is no invoice duplicate command (the web app copies through `invoice.draft.create`, so it must pass `layoutRef` itself), and no command that
  drafts a final invoice from advance invoices (`invoice.draft.create` with `advanceInvoiceIds` takes `layoutRef` like any draft), so nothing carries the layout
  there; the document output looks the layout name up per row in lists (one small read for a document with a stored layout; a draft resolves the standard); a
  draft's `layoutRef` of a layout that was deleted still shows the id in `layoutRef` while `effectiveLayout` names the standard; no screen yet (the web part of
  slice 5); the preview of a kind is drawn from invented lines, so only the table columns show a difference.

## As built (slice 5, web, 2026-12-11)

- **Editor, kinds**: a select "Belegart" above the panel ("Alle Belege (Grundlayout)" and one entry per `documentKinds`; the names are the app's own: Rechnung, Angebot,
  Stornobeleg, Anzahlungsrechnung, Schlussrechnung); a kind with columns of its own is marked "(eigene Spalten)". With a kind chosen the table group shows the checkbox
  "Eigene Spalten für <Belegart>" (on: starts from the base columns; off: removes `deviations.<kind>`), then the same column controls; every other group is shown but disabled
  with one sentence, and the frames over the preview are not draggable. The preview is requested with `documentKind`. `layoutData` drops an empty `deviations` object before
  saving; problems under `deviations.<kind>…` name the kind ("(Spalten für Angebot)"). The kind choice is not in the URL and resets on a visit.
- **Choice on the draft** (`LayoutChoice`, `features/layouts`): a select "Layout" in the invoice editor (after "Zahlen mit Code") and the estimate editor (after the payment
  terms), shown only when `layout.list` has an own layout. First option "Standard (<name>)", for a reopened invoice "Wie ausgestellt (<effectiveLayout.name>)"; then "MARIE
  Standard" and the own layouts. The value goes with the draft save as `layoutRef`, but only when it differs from the stored one: a draft whose layout was deleted shows the
  standard with a hint, sends nothing until another is chosen (the server refuses an unknown id), and a later save with "Standard" sends `null`. Where the layout does not show
  because the list cannot be read, the field is left out.
- **Copy**: "Kopie" of an issued invoice (`IssuedInvoice`) passes the layout of its source (`effectiveLayout.ref`) as `layoutRef` when the organization has an own layout and the
  layout still exists; the web has no estimate copy of its own (`estimate.duplicate` is the server's). The credit-customer draft (`CustomerCredit`) and the new-draft pages pass none.
- Limits: the kind select is not remembered; the list
  of layouts is read on each editor (cached for a minute), so a layout made in another tab shows after a minute; the preview of a kind is still the invented sample; not seen on
  a phone or in English by eye (e2e captures German and English, light and dark, desktop); no component test of the copy.


Added by the main session after the review (2026-12-11): a copied invoice takes the layout of its source only when that is not the standard of
today, so a copy of an ordinary invoice follows the standard like a new draft. Not built against section 6: the layout does not go along to a final
invoice (no command drafts one from its advance invoices; the person chooses on the draft), and a deviation changes the table columns only. The owner
has seen none of the screens; the main session saw one e2e screenshot of the estimate deviation.

## As built (slice 6, letter paper, 2026-12-11)

- A layout version names `letterPaperFileId` (first page) and `letterPaperFollowingFileId` (migration 0094). The data object
  `letterPaper { followingPages: same | own | none, statesSeller }` is optional, schema version 1. The frozen layout of a document carries both ids.
- The files are stored through `organization_logo.store` with `purpose: letter_paper`: PNG or JPEG, at most 5 MB and 25 million pixels
  (`letter_paper_too_large`). **A PDF as letter paper is not supported** (the renderer cannot embed PDF pages); many print shops deliver one.
- With a paper the renderer draws the image first on each page, scaled to the page width and top-aligned, and leaves out logo or name, contact
  block, footer and the small logo of following pages. The body keeps the standard bottom. The frame report has none of those frames.
- `checkLayout` skips the rules for logo, contact block and free positions. MARIE cannot read an image: `statesSeller` is the person's statement
  that the paper carries the statements of the business (the main session's decision, not asked of the owner); without it only what is still
  printed counts (the return address line for name and address). Warnings: `letter_paper_ratio` (more than 2 % from A4),
  `letter_paper_following_missing`.
- Editor group "Briefpapier"; the groups of letterhead and footer are fixed while a paper is set.
- Limits: every issued PDF embeds the image again; the EXIF orientation of a JPEG is not read; no JPEG was rendered or validated as PDF/A (a
  PNG with alpha was, with Mustang); the upload with its purpose header has no test through the HTTP route; the limit of a logo upload is now
  checked in the command (`file_too_large`), the schema allows the 5 MB of a paper; never tried with a real letter paper.

## As built (slice 6, default layout per contact, 2026-12-11)

- Migration 0095: `contact.default_layout_ref` (text with the shape check of 0079, no foreign key); `contact.create`, `update` and `import`
  refuse an unknown or deleted layout (`layout_not_found`). The sevdesk import leaves it empty.
- Order (`resolveDocumentLayout`): the draft's own choice, the snapshot of a reopened document, the contact's layout while it exists, the
  organization's standard. `effectiveLayout.source` names which (the order is the main session's decision).
- The issue freezes what the preview showed. A change of the contact's layout changes its open drafts until they are issued, no issued document.
- The contact form shows the select only when the organization has an own layout (also in the contact dialog of the invoice editor); the
  editors of invoice and estimate say "Vom Kontakt (…)".
- Limits: the wording in the editor follows the saved draft; `contact.import` with a layout has no test.


## As built (slice 6, own fonts, 2026-12-11)

- Table `layout_font` (migration 0096, RLS and grants as `document_layout`): a row is never changed, deleting sets `deleted_at`. The name is unique
  among fonts that are not deleted. Commands `font.list`, `font.create`, `font.delete`; `font.delete` is refused (`font_in_use`) while the current
  version of a layout names the font. Files (TTF or OTF, at most 5 MB each) go through `organization_logo.store` with `purpose: font`.
- `font.create` reads each file with fontkit (now a runtime dependency of `@marie/einvoice`) and refuses, naming the style: not readable; a variable
  font or a collection; `fsType` forbids embedding, allows bitmaps only or forbids subsetting; a character of the required set is missing (printable
  ASCII, the German letters, Euro, paragraph and degree sign, the dashes and quotation marks MARIE prints, the no-break space).
- **Licence.** MARIE reads the technical embedding flags of the file only. Whether the person may embed the font is their licence question:
  `font.create` asks for `licenceConfirmed: true`, the person's own statement, stored with who and when. Nothing here was checked against a font
  licence or by a lawyer.
- A layout names an own font as `own:<uuid>`; an unknown or deleted one is `unknown_value`. A missing style falls back (bold italic, bold, italic,
  regular); a missing bold is the warning `font_style_missing`.
- At issue the frozen layout gets the file ids per style (`fonts`); the renderer is given the bytes. A document renders again with the same bytes
  after its font was deleted (tested).
- **Missing glyphs.** Until now a character the font lacks was drawn as the empty glyph, also with the shipped fonts (Greek in IBM Plex Sans
  Condensed). On a page with a layout, a text run with such a character is now drawn and measured as a whole in Inter. A page without a layout is
  unchanged (the golden hashes hold). A document issued with a layout between slice 1 and now that holds such a character would be drawn
  differently when issued again; no installation has such a document.
- Web: the section "Eigene Schriften" on the page "Layouts", and a group of that name in the font selects of the editor.
- Limits: italic is drawn in the formatted description of a line only (ADR-0054, since the merge of 2026-12-15); a font cannot be changed, only replaced by a new one; the
  fallback is per text run, not per character; four scripts are measured; not tried in the Docker image, with a bought font or with a font whose
  flags forbid embedding (the refusals are tested with made-up table values); the page was not seen by the owner.


## As built (slice 6, free text fields and further images, 2026-12-11)

- `extras` in the layout data (optional, schema version 1): at most 12 elements, each with an id (`[A-Za-z0-9_-]{1,24}`, unique:
  `extra_id_twice`), a kind (`text`: up to 500 characters, the same on every document, no placeholders, size smaller/normal/larger, bold, text
  or accent colour, alignment; `image`: PNG or JPEG with the limits of a logo) and an area.
- Areas: `letterhead` and `footer` are free frames with the rules of slice 4 (`outside_area`, `covers_required`, the warning
  `elements_overlap`); `bodyEnd` flows after the payment block with a place (left, centre, right), width 10 to 190 mm, largest height 5 to
  100 mm and a space above of 0 to 30 mm, is kept together and moves to the next page when it does not fit. The place for a signature or a seal
  is `bodyEnd` (the main session's design; the ADR named the elements, not where they stand).
- Image files: `extra_image_file_ids` on the layout version (migration 0097, jsonb, write-once, an insert trigger checks that each file is the
  organization's), frozen into the document like the logo. `layout.update` replaces the whole map when given and drops entries that name no
  image element. An image element without a file is the error `extra_image_missing`.
- Cut text of an extra is the warning `content_overflows` in the preview only; issuing does not ask about it (the content is the layout's own).
- Extras are also drawn on a letter paper. PDF/A holds with images that have alpha (Mustang, case `layout-extras-long`).
- Editor: the group "Zusätzliche Elemente"; letterhead and footer extras are dragged like free elements, a `bodyEnd` frame only jumps to its card.
- Limits: no order among extras, no italic; nothing in the screens or the handbook says what an image of a signature is worth in law, and
  nothing here was checked for that; the main session saw the validation case as pages and one e2e screenshot, the owner none; the group was not
  seen on a phone.


## As built (slice 6, a layout as a file, 2026-12-11)

- Format `marie-layout`, version 1 (`packages/invoicing/src/layout-file.ts`): one JSON file `<name>.marie-layout.json` with the layout data and
  its images (logo, the two letter paper images, the extra images) as base64 with a SHA-256 each. No organization data: no ids, no profile, no
  names of people (a test looks for the organization id and the layout id in the file).
- **Own fonts are not in the file** (passing a font file on is a matter of its licence, which MARIE does not know; the main session's decision).
  The file names a font as `font:<name>`. At import a font of the organization with exactly that name is used; otherwise the base font becomes
  Inter, a heading font is removed, and the result names the font (`replacedFonts`). The match is by name only, not by the file's content.
- `layout.export` (read) and `layout.import` (an ordinary write); the web app uses `GET /api/layouts/<ref>/export` and
  `POST /api/layouts/import` (the file as the body, at most 25 MB).
- The file is untrusted input: format and version first (`layout_file_unsupported`), a strict shape (`layout_file_invalid`), every image
  through the check of an upload (type by content, size, pixels) and its SHA-256, the layout through `checkLayout` with the importing
  organization's required statements, fonts and images. Everything is checked before anything is stored: a refused file leaves nothing behind.
  With errors in the layout nothing is made and the problems are returned; warnings pass.
- The import always makes a new layout with version 1, never the standard, never over an existing one; a taken name gets " (2)", " (3)".
- Limits: only the current version is exported; nothing says whose the images in a file are; the import route has no test against PostgreSQL;
  never tried between two real installations; the dialog and notices were not seen by eye.

Open in slice 6: other paper sizes.

## As built (type sizes per block and the information block, 2026-12-15)

The owner's first look at the editor: the block with the invoice number could not be changed at all, and every block should have a type size.
This widens section 2 (free position "in the letterhead and the footer only") and section 4 ("per element only larger/smaller").

- `type.sizes.<block>` (optional, points as printed): business name, contact, return address, recipient, information block, title, text, table,
  totals, payment, footer. A block without one follows the base size as before. Smaller type inside a block and its line distances scale with it.
  Ranges per block in `LAYOUT_RANGES.blockSizePt`, offered by `layout.options` (`blockSizes`). A table with a size of its own above 9 pt gets
  wider columns; a table that follows the base size keeps the old widths, because issued documents must not change.
- `infoBlock` (optional): `arrangement` (`above`, `beside`) and a free frame. The facts fill the height of the frame and go on in further
  columns side by side, as few as needed. **Nothing is left out**, unlike in the other free frames: these statements are required. When the most
  columns do not hold them the block grows and the preview warns (`content_grows`); issuing a document does not ask.
- The title still stands below the block, at the earliest where it always stood.
- `checkLayout` refuses a free information block that overlaps another element, that lies in the envelope window, or above the window within its
  width (it could grow into it), and one outside the upper 160 mm of the page.
- A text extra may carry `sizePt`; the editor offers the number in place of smaller, normal and larger. A stored `size` is still read.
- The renderer reports frames for the title, the texts, the totals and the payment details too, so a click on them leads to their size.
- Same bytes as before for a layout without the new keys (golden test untouched), and for one that names every block's standard size.
- Mustang: 30 cases valid, one of them (`layout-block-sizes-info-strip`) with every block at a size of its own and the facts as a strip, on a final
  invoice of two advances.
- Limits: a block that grows may run over a logo or a contact block that stands below it in the letterhead (the window is safe); the width of
  the totals' columns does not follow their size; title, texts, totals and payment details have a size, but no position; the order and the choice of
  the facts cannot be set; a document with more facts than the sample wraps differently than the preview showed; no size per document kind.

## Merge with the work of 2026-12-12 to 2026-12-15 (2026-12-15)

Slice 6 and the block sizes were built beside the review fixes, ADR-0054 and others, and merged afterwards. What had to be joined by hand:

- The migrations of slice 6 are 0094 to 0097 (they were 0080 to 0083 on the branch and never applied anywhere else).
- The mark of migration 0085 ("stored as a logo") holds for the letter paper, the further images and the font files too: all are stored through
  `organization_logo.store`, and only a marked file can be named or served.
- The pixel check of a logo (4096 a side, 16 million) is also the check of a further image. A letter paper has its own: 8192 a side, 25 million
  pixels, the code `letter_paper_too_large`. Both inflate a PNG with the limit its header promises, when it is stored and at every render. Font
  files pass through no image check.
- Unknown keys are refused in `infoBlock`, `extras` and `letterPaper` as well; copying and restoring a stored layout lets them through.
- The formatted description of a line follows the type size of the table. A description with a character its font lacks is set in Inter as a
  whole; the italic files of an own font are drawn there.

## As built (editor panes, 2026-12-15)

The layout editor screen was rebuilt as the owner decided. From 56 rem the page takes the full width of the browser (`data-wide` on its
root element, read by `.main:has(> [data-wide])` of the shell): the preview stands on the left and takes all the width that is left, its
height reaching the bottom of the window; the panel stands on the right at a fixed 28 rem and scrolls on its own, and the bar with the state,
"Verwerfen" and "Übernehmen" is the last element of that column, so it is always visible. A toolbar above the preview holds the sample
document, the document kind (moved out of the panel) and "Rahmen zeigen"; choosing a kind other than "Alle" opens the table section.
Below 56 rem the order is the old one (settings, then preview), without frames.

The panel is an accordion in solo mode: every section heading is a button (`aria-expanded`, `aria-controls`) and at most one section is
open. Today's groups "Briefkopf" and "Texte" were split by element: Seite, Schrift und Farbe, Briefpapier, Folgeseiten, Logo (called
"Firmenname" while the layout has no logo file), Kontaktblock, Anschriftfeld (return line and address field), Belegdaten, Titel, Texte,
Positionstabelle, Summen, Zahlung (payment text size and the place of the code), Fußzeile, one section per further element, "Element
hinzufügen" and Versionen. Every control and its disabling (letter paper, kind mode, read-only) is unchanged; bodies stay in the document
while closed, so typed values survive. `sections.ts` holds the mapping from frames and from the server's problem paths to sections.

Preview and panel share one selection in the editor (open section, and the chosen frame if any; not in the URL). A click on a frame (or
the start of a drag) selects it and opens its section (the focus goes to the heading on a click); the frame stays highlighted, and a footer
column is marked inside the footer section. A section opened by its heading highlights its frames, closing it clears the selection;
Escape and a click on a free spot of the page (a press that began on a free spot, so the click that ends a drag does not count) clear it
as well. A section whose path prefix has a server problem carries a red (error) or yellow (hint) dot with a text for screen readers, also
when collapsed; each entry of the error and hint lists is a button that opens its section.

Limits: not seen by the owner, on a real phone, in dark mode (seen in the e2e screenshots, German and English, light and dark, at 1280 px
only) or with a screen reader; the panel scrolls its open section to the top by itself (a window shorter than the toolbar leaves a small
preview); the selection of an element with two frames (Anschriftfeld, Zahlung) highlights both when it comes from the heading; the
panel is a plain list of disclosures, not a landmark per section; a drag selects before it moves, so a drag of a frame always opens its
section.

Changed on 2026-12-16 after the owner's first look: what stood above the preview took a fifth of the window. The lead sentence is gone, the
note "Dies ist das Standard-Layout" is the mark "Standard" beside the title, the toolbar is one row (from 100 rem its
labels stand beside their fields), and the state of the preview stands in the title row, so the page no longer moves when it comes and goes.

## As built (corners and captions, 2026-12-16)

- Handles: every resizable frame (logo with an image, the information block, a free contact block, footer column or letterhead/footer
  extra) has four, one at each corner (`frame-logo-resize-<corner>`, `frame-free-resize-<corner>`, corners `nw ne sw se`). The dragged corner
  follows the pointer and the opposite one stays. `resizeRect` in `frameGeometry.ts` (pure; replaces `resizeFree`) keeps width and height inside
  their ranges and the room between the fixed edge and the area's edge (0.5 mm steps; with `keepAspect` `clampResize` in 0.1 mm steps with the
  maxima limited to that room), `pointOfRect` turns the rectangle back into a free position that keeps the anchor (0.1 mm).
- A placed logo stays placed when the dragged corner can follow the pointer without moving the place (left: `se`; right: `sw`; centre: `se` or
  `sw`, counting the pointer's move twice); any other corner makes it free (`startBox`, then the free resize). A free logo can change its point.
- The handles are invisible (opacity 0) until the frame is hovered, focused within, selected or dragged; on a frame below 24 px they sit outside
  the corners. Not seen on a touch screen (no dragging on a phone, as before).
- Information block: third arrangement `spread` (caption left in grey, value right-aligned, both at 9 pt times the block's scale; a value
  that does not fit beside its caption goes to the line below, still right-aligned, so that a number is never broken to make room), and `infoBlock.captionSizePt` (points as printed, 5 to 14,
  `layout.options` `ranges.infoCaptionSizePt` and `infoCaptionStandardPt` 7.5) for the small caption of `above` and `beside`; ignored for `spread`.
  Without the key the arithmetic is the old one (the golden hashes did not change); `beside` is untouched. With an own size the distance from the
  caption to the value in `above` is the caption's own height, and in `beside` caption and value share a baseline also when the caption is larger.
- Known limits: a large caption of `beside` in a narrow column wraps in the middle of a word (55 % cap); the baseline offset of `beside` with an own size is
  proportional (ascent difference of the old 1.4 pt at 1.5 pt), not measured from the font; the reported height of the block in its place
  now subtracts the gap of its arrangement (before always 3 pt times the scale); no test with a touch screen; the `spread` layout was looked at in
  PDFs (one invoice) and an e2e screenshot, not on a real phone or with a very long caption in English.

## As built (guides, 2026-12-16)

- Data: the optional key `guides` of the layout, a list of `{ axis: 'vertical' | 'horizontal', atMm }` (`vertical` measured from the left page edge,
  `horizontal` from the top; 0.1 mm steps, inside the A4 page, at most 50). `checkLayout` validates it (`LAYOUT_RANGES.guidesMax`, `guideXMm`,
  `guideYMm`, exposed by `layout.options`; a place that is not a multiple of 0.1, outside the page, a third direction or a further key is
  `value_out_of_range` or `unknown_value`). No key means no guides: an existing layout keeps its data, and the editor's `withGuides` drops the key for an
  empty list, so removing the last guide is `sameWorking` again. No migration: the layout data is JSON, and versions, copy and restore carry the key as any other;
  `layout.export` and `layout.import` pass the layout object through, and the importing organization's `checkLayout` checks it.
- Never printed: the renderer reads named fields only. A test shows equal PDF bytes with and without guides; the golden hashes did not change. A document
  that is issued freezes its layout with the guides in it (they have no effect on its bytes).
- The editor leaves guides out of the preview request and of the key that triggers it, so moving or deleting a guide renders nothing anew.
- Page: the viewer got a `gutter` (px, the overlay's room outside the page at the top and on the left: the page is fitted and placed without it) and the
  layer got rulers (`GuideLayer.tsx`: mm marks every 1 to 100 mm depending on the zoom, labelled at least 40 px apart) outside the page, 16 px wide, only in a wide
  window with "Rahmen zeigen" on. A guide is a 1 px line in `--guide` (`shared-ui/tokens.css`, 4.2:1 against white; the page is white in both themes, so one value) with a 9 px
  invisible hit area. The hit areas lie under the frames (z-index 0, DOM order), the visible lines above them without pointer events, the chosen guide's hit area above the frames.
- Interaction as in the brief: drag from a ruler makes a guide (released outside the page or on the ruler: nothing), a double click on a ruler sets one at that
  place, a click chooses (`Selection.guide`, section `guides`, the heading takes the focus as for frames), a drag moves, off the page or back to the ruler deletes (with
  a note while it is off), Escape cancels, Delete/Backspace delete and the arrows move by 0.5 mm (Shift 5 mm) while a guide is chosen and the focus is not in an input, textarea or select.
  A read-only layout (and a chosen document kind) shows the guides and changes none.
- Snapping, all pure in `guides.ts` and used by `outcomeOf`, so the outline and the release agree: a guide being dragged takes the corner of a frame only within 12 px in both
  directions (`nearestCorner`, nearest wins, locked frames count, 0.1 mm, a mark on the corner), else 0.5 mm steps; a free element that is moved takes a guide with its left or right
  edge (vertical) and top or bottom edge (horizontal) within 6 px, per axis, nearest wins (`snapMoved`: exactly 0.1 mm, inside the area, the anchor kept, a guide that would
  leave the area is not taken); a corner that is resized takes a guide per axis (`snapSize`, also a placed logo's natural corner; the opposite corner stays; with a kept ratio the
  nearer axis leads and the other size follows, and a snap whose sizes leave their ranges, or the room of the area, is not taken). Thresholds are screen pixels. Hidden guides do not snap.
  Choosing a place, reordering footer columns and the arrow keys on an element do not snap.
- Panel: the section "Hilfslinien" (`GuidesSection.tsx`, before the versions): add vertical/horizontal (in the page's middle, moved on by 5 mm), the list with a number field
  (a real label) and Delete per row, "Alle löschen" from two, the check box "Hilfslinien zeigen" (view state of the editor, on by default, not saved, adding switches it on), the hint on the rulers in a wide
  window. A guide chosen on the page opens the section and highlights its row; a row that gets the focus chooses its guide (the panel does not scroll to the heading then). After a delete the focus
  goes to the next row's delete button or to the add button of its direction.
- Limits: the rulers are part of the page and scroll with it (not fixed to the pane's edge); a guide's hit area under a frame cannot be grabbed inside that frame (the panel and the
  selection by click outside frames do); a guide takes the corner of a frame as drawn in the last preview (a page with problems keeps the old frames); the snapping distances use the
  scale of the width for both axes; no guides on a phone (the list in the panel works); guides are per layout, not per document kind; the label shows millimetres in the viewer's number format;
  not tried on a touch screen, with a screen reader on the page (the guides and rulers are `aria-hidden`; the panel is the way), in dark mode by eye beyond the e2e screenshot, or in English.

## As built (three columns for the numbers, 2026-12-16)

The owner's decision: five number columns were too many. The line table prints **Menge** (the quantity with its unit behind it), **Einzelpreis** and
**Gesamtpreis**; the tax stands with the totals only.

- Columns of a layout: `position` (optional), `description`, `quantityUnit`, `unitPrice`, `amount` (always there). The heading of the last one is the new label
  `lineTotal` of the country module; `amount` ("Betrag") stays for the old table. No switch brings the unit column or the tax column back.
- Several tax rates on one document: each line says its own below its text in small grey type ("USt 10 %"), because the totals cannot tell which line is which.
  This is for the reader, not a duty: § 11 Abs 5 UStG asks to separate considerations and tax amounts by rate, which the totals do; a rate per item is the
  condition of the exception with one tax sum, which MARIE does not use (RIS, read 2026-12-16; § 11 Abs 1 Z 3 lit e asks for the rate, lit c for the quantity).
- **Issued documents do not change.** A frozen layout keeps its columns and the renderer still draws `quantity`, `unit` and `vatRate` (`LEGACY_TABLE_COLUMNS`); a
  snapshot without a layout is drawn with `LEGACY_PAGE_LAYOUT`. The golden hashes and the byte hashes of slices 4 and 6 hold. A reopened invoice and the
  cancellation document of an old invoice keep the old table with their frozen layout.
- **Stored layouts** need no migration: a version is read through `withCurrentColumns` (base and deviations), the row stays as written; an imported layout
  file goes the same way. `layout.update` and `layout.preview` refuse the old names (`unknown_value`, `column_missing`).
- The column is 82 pt wide and grows with the type size of the table; a quantity that is wider wraps and the row becomes higher.
- Web: the pages of an issued invoice and estimate show the same three columns (`IssuedLines.tsx`), net or gross as the document states its prices, with the
  discount of a line and, with several rates, its rate. The editors keep unit and tax as input fields of their own: they are where the two are chosen.
- Limits: numbers of different units do not stand below each other digit by digit; the amounts on the page of a document with a discount on the whole document are
  after their share, in the PDF before it (as before); the unit words differ between page ("Stunde") and PDF ("Std.").

## As built (fast preview, 2026-12-16)

The owner's wish: the editor flickered while one edited, and the PDF preview took 0.4 s plus the time of pdf.js. A second check box "PDF-Vorschau" (off
by default, remembered per browser in `marie.layouts.pdfPreview`) chooses between the real PDF and a fast preview.

- **Why this is not "drawing the page in the browser".** The alternative rejected above was a second layout engine in the browser: its own line breaks,
  fonts and spacing, which drift from the PDF. The fast preview has none. `renderInvoicePdf` runs as always, on the server, with the same fonts, the same
  measuring and the same code for every position; only its drawing calls are recorded (`packages/einvoice/src/draw-list.ts`: a recorder attached to the PDFKit
  document instance wraps `save`, `restore`, `transform`, the path calls, `fill`, `stroke`, the colours, `image`, `addPage`, `switchToPage` and the internal `_fragment`
  of text) and the document is dropped without being ended. The browser (`receipts/viewer/drawing.ts`) only replays the list on a canvas; it decides
  nothing about the page. A text run is the start of its baseline (read from the text matrix pdfkit wrote, so alignment is pdfkit's) and the glyph ids with their
  x offsets (from the font's layout, so kerning is the PDF's); the outline of each glyph is sent once per drawing as SVG path data (1000 units to the
  em), so no font file reaches the browser, an own font of the organization included. Images are sent once by their sha256; the browser lists the ones it holds
  (`knownImages`, at most 32) and their bytes are left out, so a letter paper of several MB is sent once.
- **Command.** `layout.preview` has `output: 'pdf' | 'drawing'` (default `pdf`; agents use that) and `knownImages`; the output has `drawing` (null for `pdf`).
  Problems, frames, warnings, the page size and the count come from the same code path in both. The port `InvoiceRenderer` has an optional `draw`; test spies that only
  implement `render` are unchanged (`drawing` then fails with `render_failed`). The same code means the page cannot drift in content; what can differ is how
  the browser paints it, which an e2e test guards: for the samples short and several_pages the canvas of the fast preview and the canvas of the PDF at the same size
  are compared (mean difference of the grey values below 3 of 255 and no spot above 70 on a 160 px wide reduction; measured 0.3 to 0.7 and at most 25).
- **Draft mark.** "ENTWURF" at 96 pt was 485 pt wide in a 475 pt box and broke into two lines. A page with a layout now draws it on one line, the largest size up
  to 72 pt at which the word is 380 pt wide, centred on the middle of the page and turned as before; a page without a layout keeps its old path (the golden hashes).
- **Viewer.** `DocumentViewer` takes `drawn` (the list, the decoded images, a callback that fetches the real PDF for the download button) and shows it in the same
  canvas with the same page turning, zoom, fit, rotation and overlay; it paints in a layout effect, in one go, with the canvas size set in the same step. For PDFs
  the page is now drawn on a canvas that is not shown and copied when finished, so no viewer goes blank while a page is drawn again. Images are decoded
  (`createImageBitmap`; the content security policy allows `blob:` for images) before the picture is swapped. Switching the check box keeps the page and zoom;
  the old picture stays until the first answer of the new kind.
- **Calm texts.** The bar beside "Übernehmen" no longer says "Wird geprüft …" and "Übernehmen" does not depend on a running check (`layout.update` checks again
  and its refusal is shown); "Die Vorschau wird neu gezeichnet …" is a small turning circle (after 0.3 s only; still, with `prefers-reduced-motion`) with the sentence
  as hidden text for screen readers; it floats over the page and takes no room.
- **Measured** (e2e, a developer laptop, load average about 4): from the change to the changed picture on the canvas about 130 to 147 ms in the fast
  preview (80 ms wait, the request, painting) and about 515 ms for the PDF (400 ms wait, the request, pdf.js).
- **Limits.** The fast preview is a picture: no text selection, no search. Justified text and extra word spacing are not recorded as pdfkit sets them (the product
  uses none). A glyph with a y offset is drawn, not tested with a font that has one. Own fonts are parsed per drawing (about 50 ms of the time; fonts of the
  product are kept parsed in a small cache, up to 48). Image decoding needs `createImageBitmap` or `Image`; an image that cannot be decoded is left out of the
  fast picture only. A JPEG is sent without its EXIF segments, because pdfkit turns it by them already and the browser would turn it again. The canvas anti-aliases text differently from pdf.js (see the tolerance above). Not seen on a phone, in dark mode by eye, in English or by the owner.

## As built (2026-12-21, no duplicate ids in the information block)

The owner's decision: the business's own VAT id and tax number stood in the information block and in the footer. Now the block prints `sellerVatId` and
`sellerTaxNumber` only when the footer does not show that field; the customer's VAT id always stays. The VAT id is a duty on an invoice (§ 11 Abs 1 Z 3
lit i UStG), so a layout whose footer lacks it keeps it in the block.

- One decision: `infoBlockShowsSellerId` in `layout.ts`, called by the renderer where it builds the facts (the only place; metrics and the fast preview
  take the facts from the renderer's report). A footer shows a field when any footer column holds `{ field: 'vatId' }` / `{ field: 'taxNumber' }`; a letter
  paper prints no footer, so there the block keeps both.
- The layout carries the optional `infoBlock.sellerIdsOnce`. **Absent or false means the old behaviour**, so issued documents (frozen layout, or no layout:
  `LEGACY_PAGE_LAYOUT` has none) draw as before; golden and byte hashes are untouched. `MARIE_STANDARD_LAYOUT` and so every new layout and copy has it `true`. The
  validator, layout files and the 64 KB and unknown-key checks accept it; no switch in the editor.
- **Stored layouts: no migration.** A version row is read through `withCurrentColumns` (the repository, the in-memory store and a layout file on import),
  which now sets `sellerIdsOnce: true` where it is absent (only for `schemaVersion` 1 data). A migration would rewrite append-only version rows; the read
  default needs none and, like the three columns of 2026-12-16, never reaches the copy an issued document froze. An explicit `false` is kept.
- Limits: the footer counts as showing the field even when it is cut off by the footer limit or a free frame drops the line; a layout sent by an agent
  to `layout.preview` without the field draws the old block until it is stored; a draft reopened after the layout changed shows the new block; the
  database test of `layouts.db.test.ts` was not run (no Docker daemon in the session); not seen by eye.

## As built (2026-12-23, alignment of a footer column)

The owner's wish: left column left, middle column centred, right column right. `footer.columnAlign` is an optional list with one entry per column
(`left`, `center`, `right` or null), with the shape rules of `columnFrames`. Null or no entry draws as before (left in its place, the anchor side in a
free frame); a set value wins in both cases, the frame stays where it is. No migration and no new schema version: a layout without the field gives the
same bytes. The editor has a select "Ausrichtung" per column that shows the effective value and writes only the column that was chosen; the alignment
travels with its column. The fast preview needs nothing of its own (it replays the renderer's calls). The height of the footer is measured as before.

One thing beyond the field: the page number stands at the right edge, about three lines below the top of the footer. When the **last** column is set to
`right`, keeps its place and reaches further down, the page number moves below it.

Limits: the footer text below the columns (when no column holds it) stays left across the page; a right-aligned column in a free frame, or a wide
centred column, can still meet the page number; an older MARIE refuses a layout file with this field; no e2e; the editor and a printed page were not
looked at by eye, on a phone, in dark mode or in English; the sentences were not read by the owner.

## As built (2026-12-23, the information block at the top or the bottom)

The owner wants to choose whether the information block sticks to the top of its room, as before, or to the bottom and grows upwards.
`infoBlock.verticalAlign` is `top` or `bottom`; absent is `top` and gives the same bytes. No migration and no new schema version.

- Free frame, `bottom`: the facts end at the lower edge of the frame; with several columns each column ends there. A block that does not fit the frame
  grows upwards, up to the top of the page; a frame below the address field (and beside it horizontally) stops at its lower edge. From that limit on the
  block grows down as with `top`. The reported frame stays the frame.
- In its place, `bottom`: the last fact ends at the lower edge of the address field (the envelope window, 90 mm in form B, 72 mm in form A). A block
  higher than the room between its start with `top` and that edge starts where it starts with `top` and grows down.

Changed the same day (the owner: switching the alignment made the title and the table jump): the alignment never moves what follows. The title
stands where it stands with `top` (below the facts as `top` places them, at least at its usual place), and with `bottom` the facts end at the lower edge
or, where that edge lies lower, 4 points (at base size 9) above the title. So a frame that is nearly full moves its facts by less than its empty room,
and a frame that reaches below the title does not hold its facts at its lower edge.

The editor has a select "Vertikale Ausrichtung" and, in its place, a sentence about the room. The fast preview needs nothing of its own.

Limits: in its place the room is about 39 mm (form B), so with "untereinander" and five or six facts `bottom` changes nothing; it shows with the lower
arrangements, with few facts or in a free frame. A block growing upwards can meet the logo, the contact block or another element above its frame, and
reaches into the unprintable top edge when it is very high; `checkLayout` checks the frame only. An older MARIE refuses a layout file with this field;
no e2e; the editor and a printed page were not looked at by eye, on a phone, in dark mode or in English; the sentences were not read by the owner.

## As built (2026-12-30, the closing text)

The body of section 2 names a closing text, and the documents have had one since the start (`footerText`, "Schlusstext"), but it was never drawn:
`printableOf` filled the printable's `footerText` from the profile only (the footer of the page) and dropped the document's own. The history gives no
reason; the two share a name. Meanwhile `AT:estimate.consumer_without_non_binding` counted it as printed.

- The printable has a field of its own, `closingText`. It stands after the totals (of a final invoice: after the deductions) and the legal notes, and
  before the payment details, in the type size of the block `text`, on every page with and without a layout. No switch, no schema version, no migration.
- Page breaks: a text of at most a quarter of the body stays together and moves to the next page; a longer one goes on over the following pages, cut
  between words, never with a single line left at the bottom of a page. The payment details stay together below it. The totals do not make room for it.
- E-invoice: it is a note of the invoice (BT-22, `IncludedNote`), after the legal notes. The standard defines the element as unstructured information
  relevant to the invoice as a whole ([Peppol, BT-22](https://docs.peppol.eu/tdd/sk/tdd-sk/trn-tdd/semantic-model/bt-022/), read as a search excerpt on
  2026-12-30, not in the standard itself). A recipient who reads only the data would miss it otherwise.
- A cancellation document no longer copies the closing text of its invoice (it is stored as null, like the payment terms).
- Issued documents keep their stored PDF; nothing renders them again. A page without a closing text gives the same bytes (golden hashes unchanged). The
  frozen rendering says `closingText: true` when it was printed. An invoice issued before, reopened and issued again without another change is therefore
  not refused with `nothing_changed`: its new revision carries the text.

Limits: the introduction (`headerText`) is not in the e-invoice; an estimate turned into an invoice takes its closing text along, also a sentence that
fits only the estimate; nothing in the app marks the issued documents whose closing text was not printed; a single last line may stand alone on the next
page; Peppol allows one note per document (rule PEPPOL-EN16931-R002, outside Germany), which matters once MARIE writes for Peppol. The sentences of the
handbook were not read by the owner.
