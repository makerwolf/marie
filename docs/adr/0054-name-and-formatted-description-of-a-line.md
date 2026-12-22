# ADR-0054: A line has a name and a formatted description

- Status: Accepted (2026-12-13); built 2026-12-13 in four slices (see "As built")
- Decided by: the owner (2026-12-13, eighteen questions in two rounds; the
  second round was accepted as recommended), written by the main session
- Date: 2026-12-13

Terms: **line**, **name**, **description** and **item** as in
[CONTEXT.md](../../CONTEXT.md) ("Outgoing documents").

Replaces the last sentence of decision 5 of
[ADR-0036](0036-items-catalogue.md) ("The description of the line is the
item's name, and its description on the following lines").

## Context

Read from the code on 2026-12-13:

- A line of an invoice or estimate has one text field, `description` (1 to
  2000 characters, `document_line`, shared by invoices and estimates).
  Choosing an item copies `name`, a line break and the item's description
  into it.
- The e-invoice already splits that text at the first line break: the first
  line is the name (BT-153), the rest the description (BT-154).
- The PDF draws a line's text in one font, size and colour. No text with
  mixed styles exists in the renderer; italic font files exist for every
  family. A layout (ADR-0050) has one base font and one accent colour.
- A revision stores the lines as the JSON of the whole row, and triggers
  compare it with the live lines. `item_id` was added by leaving the key
  out when it is null (migration 0055).
- The golden test of the PDF never changes its hashes: an issued document
  must be drawn as on its day.
- The sevdesk import reads `name` and `text` of a position and joins them.
- The repository has no rich-text editor and no sanitiser.

The owner asked for a second, larger text field below the name, with
typography (size, bold, italic, colour), that belongs to the item.

## Decision

### 1. Two texts

A line has a **name** (Bezeichnung: one line, required, at most 300
characters) and a **description** (Beschreibung: optional, formatted, at
most 4000 characters of text). An item has the same two. The field the
application called "Beschreibung" until now is the name.

This holds for every outgoing document with lines: invoices, estimates,
advance and final invoices, cancellation documents. Converting an estimate,
duplicating a document and cancelling copy both texts. Receipts and receipt
series have lines of their own and are not touched.

### 2. Item and line

Choosing an item copies its name and description into the line. The line
can then be changed for this one document. A later change of the item
changes no document. A line without an item has a description too.

### 3. What formatting there is

- Blocks: paragraph, bulleted list, numbered list.
- On a run of text: bold, italic, underline, one of three sizes (small,
  normal, large), a colour.
- The colour is free; the editor offers the colours of the layout first. A
  colour with too little contrast to the page gets a warning in the editor
  and is not refused (an imported text must not block issuing).
- Not there: links, fonts (the font comes from the layout), tables, images.

### 4. The stored format

The description is stored as MARIE's own small structure (JSON): a list of
blocks, each with runs of text that carry the marks of section 3. A schema
checks it on every write; what the structure does not know cannot be
stored. No HTML and no Markdown is stored.

Considered and not chosen: sanitised HTML (every output would have to trust
or clean it again, and the PDF would need an HTML reader) and Markdown
(knows neither colour nor size).

The PDF, the plain text of the e-invoice and the editor read this one
structure.

### 5. Agents

A command takes the description as the structure or as a plain string. A
plain string becomes paragraphs at its line breaks. Markdown is not read.

### 6. The PDF

- The description stands below the name in the name's column; the number
  columns stay as they are.
- The name is drawn as today (regular). Whether it is bold is a setting of
  the layout, off by default, so a line without a description looks as
  before.
- The name stays together with the first line of the description; the rest
  may run over a page break.
- The three sizes are steps from the layout's size of the line text.
- A line without a description must be drawn byte for byte as before (the
  golden test).

### 7. The e-invoice

BT-153 is the name, BT-154 the description as plain text: formatting is
dropped, a paragraph and a list entry each become a line (a list entry
with its bullet or number). The standard allows nothing else.

### 8. What exists already

- A draft is split at the first line break: the first line becomes the
  name, the rest an unformatted description. A first line above 300
  characters is cut at the last word end before the limit, and what is
  left goes to the start of the description.
- An issued document stays as it is: its lines, its revision and its PDF.
  Its text is split only when it is duplicated or reopened for editing.
- The description of an item becomes unformatted paragraphs.
- The new field must not make an old revision differ from its document
  (as for `item_id`: the key is left out when there is no description).

### 9. The sevdesk import

`name` becomes the name, `text` the description, for positions of invoices
and estimates and for items. HTML in `text` is translated into the
structure of section 4 and never stored as HTML:

- bold, italic, underline, paragraphs, line breaks, bulleted and numbered
  lists are taken over;
- a font size falls to the nearest of the three steps; a colour is kept;
- a link becomes its text; images are dropped; a table becomes one line
  per cell; fonts are dropped;
- anything else becomes its text.

The dry-run report counts the positions where something was dropped. Text
pasted into the editor from another program goes through the same
translation.

### 10. Outside the document

Where lines show outside their document (the item search of the editor,
the lists of the handover package, the history), only the name shows. The
item search also searches the text of the item's description.

### 11. The editor

The web app uses Tiptap (on ProseMirror, MIT licence), limited to the
formats of section 3; the controls and the look are MARIE's own
(ADR-0018). It must work with the keyboard alone and pass the
accessibility checks. An own editor was not chosen: selection, pasting and
input methods are a long source of faults.

## Consequences

- A migration adds the description to `document_line` and `item`, splits
  the drafts and rewrites `document_lines_json()` and the restore path.
- The PDF renderer learns text with mixed styles and lists; it is the
  largest part of the work.
- The import mapping of positions changes, and with it the clipping at
  2000 characters.
- The command reference, the API client and the handbook pages of
  invoices, estimates and items change.
- A new dependency in the web app; its licence goes through the licence
  check.

## As built (2026-12-13)

Four slices: model and storage (migration 0090, package `@marie/richtext`),
PDF, editor, sevdesk HTML. Names: `document_line.name`,
`document_line.description_rich` (jsonb), `document_line.description`
holds the one text of a legacy line only; `item.description` is jsonb.
A command takes `name` and an optional `description`; a call that sends
only the old `description` is refused.

Chosen while building:

- The structure: at most 4000 characters of text, 200 blocks and list
  entries together, 32 KB serialised. Lists are flat.
- PDF sizes: normal 9 pt, small 7.5 pt, large 11 pt, times the layout's
  scale. The discount text stands below the description. The layout
  setting is `type.nameBold`.
- Import: a font size below 13 px is small, from 18 px large. The reason
  `position_text_formatting_dropped` counts positions and items.
- Editor: Tiptap 3.35.2, loaded on demand; pasted sizes below 12 px are
  small, above 16 px large (not the import's thresholds).

Limits:

- A legacy line is read out split (first line, rest), but PDF and
  e-invoice use its stored text; a first line above 300 characters is cut
  only when the line is entered again. Cancellation copies of legacy
  lines stay legacy.
- The editor offers a fixed palette and a free colour, not the layout's
  colours. Pasted text goes through the editor's own reduction, not
  through `richTextFromHtml`; a colour survives an outside paste only
  from hex or rgb values. The server's refusal of a too long description
  is not shown at the field (the browser checks 4000 characters, not the
  32 KB or the 200 blocks). No undo buttons. The toolbar of a line shows
  only while the focus is in the field.
- PDF: no hyphenation; a glyph the font lacks is not checked; no contrast
  check of a description's colour.
- Import: no real sevdesk HTML was seen; strikethrough and formatting in a
  `name` are lost without a count; documents that fall out are not
  counted; `<pre>` white space collapses; a planned item of an earlier
  plan shows as changed once.
- `rich_text_search_text` joins runs with blanks: a word that is split
  over two runs (half bold) is not found whole.
- Not seen by the owner; the editor not on a real phone or in dark mode
  by eye; the new sentences were not read by the owner.

## Open

- What formatting a real sevdesk export holds in `text` is not known.
- The limit of 4000 counts the text; a limit for the stored structure as
  a whole (marks included) is set when it is built.
- A received e-invoice's BT-154 is not part of this decision.

## As built (2026-12-22, the name is bold unless the layout says otherwise)

The owner's decision: the name of a line is bold on new documents. `MARIE_STANDARD_LAYOUT` has `type.nameBold: true`, and a
stored layout or a layout file without the field is read with `true` (`withCurrentColumns`, no migration, as for
`sellerIdsOnce` in ADR-0050). An explicit `false` is kept. The renderer still takes an absent field as regular, so a layout
an issued document froze, and `LEGACY_PAGE_LAYOUT`, draw as before. It holds for every kind of document, estimates too.
Limits: a legacy line (one text) stays regular; an own font without a bold file prints the name regular.
