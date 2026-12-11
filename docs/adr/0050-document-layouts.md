# ADR-0050: Layouts of outgoing documents: areas with places, the version in the snapshot, the real PDF as the preview

- Status: Accepted (2026-12-11); not built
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
- **Line table**: optional columns (position number, item number, unit,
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
