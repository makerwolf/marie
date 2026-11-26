# Spike 0008: local review tool for the hand check of labels (notes)

Date: 2026-11-25. No value of the owner's data was used to build or test this;
development used only the synthetic set (copied into temporary folders, with a
changed manifest for the "private" cases).

## How to run

```bash
pnpm --filter @marie/bench build   # or: pnpm build at the root
pnpm --filter @marie/bench review -- --dataset bench-private/sevdesk --reviewer <name>
```

Then open the printed URL (`http://127.0.0.1:3920/`). Options:

| Option | Meaning |
|---|---|
| `--port` | default 3920; 0 picks a free port |
| `--reviewer` | name written into each review; default: the OS user name |
| `--queue flagged\|sample\|all` | default: flagged first, then the sample |
| `--split dev\|heldout\|all` | default `all` |
| `--per-tag N` | sample size per tag, default 15 |
| `--seed <text>` | sample seed; the same seed gives the same sample |
| `--include-reviewed` | do not skip documents that already have a review |
| `--host` | only `127.0.0.1` is accepted; any other value is refused |

Queue: `flagged` = the ids in the `suspicious` list of `<dataset>/import-report.json`
(structure taken from `ImportReport` in `src/sevdesk/import.ts`; none if the file
is absent). `sample` = per tag the N documents with the smallest hash of
`seed + tag + id`, a document with several tags taken once. The planned queue
is fixed by data set, seed and options and does not change when documents are
reviewed; reviewed ones stay in it, are skipped by "next", and count in the
progress `reviewed / queue length`, so a restart continues where the owner stopped.
A private data set must be in a git-ignored folder (same check as the converter,
`git check-ignore` on `<dir>/manifest.json`), otherwise the tool does not start.

## Review file format

`<dataset>/reviews/<documentId>.json`, written atomically (temporary file in the
same folder, then rename). The original truth files and the manifest are never
modified (a test compares SHA-256 before and after).

```json
{
  "documentId": "s0123456789abcdef",
  "status": "verified",
  "reviewer": "name",
  "reviewedAt": "2026-11-25T12:34:56.000Z",
  "truth": { "...": "full corrected truth, same shape as a truth file, incl. unlabelled" },
  "changedFields": ["supplierName", "gross"],
  "derivedFields": ["net", "taxBreakdown[0].rateBp"],
  "note": "optional"
}
```

`status` is `verified` or `excluded`; an excluded review has `excludeReason`
(`duplicate`, `not_a_receipt`, `unreadable`, `several_documents`, `other`) and
carries the original truth. `changedFields` compares with the **original** truth
file, not with an earlier review: a field counts as changed if its value or its
labelled state differs (so filling in an unlabelled field counts). Saving again
overwrites the file and keeps the previous one as `reviews/history/<id>.<n>.json`.
A field set to "not checked" stores the original file's placeholder value and
is listed in `truth.unlabelled`.

`derivedFields` (optional; absent in older files and when nothing was calculated)
lists the values of `truth` that the tool **calculated** instead of the reviewer
reading them off the document: `net`, `tax`, `gross`, or
`taxBreakdown[<i>].rateBp|base|tax` (row index after blank rows are dropped). The
**server** works the list out itself from the submitted amount lines (see "The amount
block"); the page sends no list. Only paths that exist in the saved truth (labelled
field, kept row) are kept, sorted and without duplicates. Use it to separate
"printed" from "computed" values when judging the label quality.

## Label modes

`loadDataset(dir, { labels })` and `bench --labels original|reviewed|verified-only`
(default `original`, so no existing number changes):

- `original`: the truth files as delivered; reviews are not read.
- `reviewed`: review truth where a review exists; excluded documents dropped.
- `verified-only`: like `reviewed`, keeping only verified documents. A manifest
  with `labelStatus: verified` (the synthetic set) counts every document as verified.

Zero documents left is an error. The oracle extractor runs on the loaded
documents, so it uses the same labels as the scoring. The CLI header and the
Markdown report say `labels <manifest status>, scoring <mode> labels, N of M
documents verified (x %)` (over the documents of the chosen split); the result
JSON has `dataset.labels` and `dataset.verified {count,total}`.

## What the form does

- Supplier name is the name **as printed on the document** (legal name of the
  issuer), not the contact name; the page says so, and the booked value stays
  visible, read-only.
- Per field: value / "not on the document" (null, labelled; not offered for the
  six fields that are never null) / "not checked" (unlabelled); one-click reset
  to the original. Originally unlabelled fields sit in a collapsed "optional" group.
- Amounts (the one block "Beträge", see below): decimal comma or dot (`1.234,56`, `1,234.56`, `12,5`; a bare `1.234`
  or `1,234` is refused as ambiguous), stored as integer cents with integer
  arithmetic. Dates `DD.MM.YYYY` or ISO, stored ISO. Rates as percent.
- A verified review needs supplier name, issue date, gross and tax breakdown to be
  labelled (not "not checked"). With the amount block that means: "Beträge geprüft" and
  at least one complete line. "nicht geprüft" can therefore not be saved as verified
  (same rule as before for an unchecked gross); it is kept so that the state of an
  originally unlabelled document can be shown, and for the exclude path.
- A hint (never a block) when sum of net amounts is not net, sum of tax is not tax, net +
  tax is not gross, or tax is more than 1 cent from rate times base in a row. Unlabelled
  values are not compared. With the amount block these hints appear when printed totals
  differ from the lines (or a typed tax contradicts a typed rate).
- All parsing and validation (including the zod schema) happens on the server
  (`/api/check` live, `/api/review` on save); the page only shows error codes in German.

Shortcuts: Enter or Ctrl/Cmd+Enter = verified and next; `Alt+G` = gross/net of the line in
focus; `Alt+N` = another tax line (matched by key code, because Alt+letter types other
characters on a Mac); `x` = exclude (then 1-5
for the reason); `s` = skip (next open one); `j`/`k` and arrow keys = next/previous
in the queue (also through reviewed ones); Esc leaves a field or the exclude panel.
Letter keys do nothing while a field has focus. In a textarea only Ctrl/Cmd+Enter saves.
Leaving a document with unsaved edits asks for confirmation.

The summary page (`#summary`) shows the verified share per tag and per split,
the corrections per field (`corrected / checked` is the measured label error rate
for fields that had a label; `filledIn` counts originally unlabelled fields now
labelled), and exclusions by reason. It is computed over all documents in the
data set, not only the queue.

### The amount block ("Beträge")

One block replaces the three total fields and the breakdown table. It is a list of
**tax lines** (one per rate), the totals as plain text, and one switch for the whole block.

A line, left to right: `Betrag` (right-aligned) | `Brutto | Netto` (how the amount is to be
read; per line; the last choice is kept for new lines and across documents in
`sessionStorage`, the mode only, no values; switching keeps the typed number and
recalculates, it does not convert) | `Satz %` and `Steuer` as a **linked pair** with a link
glyph | rate chips | remove (only with more than one line). Under the line a quiet result line,
`Netto 3,33 · Steuer 0,67 · Brutto 4,00`: the value that was typed in normal weight, the
calculated ones tinted and italic. The pair works like this: typing into one side
calculates the other, which is shown as calculated (tinted, italic, label "berechnet");
typing into the calculated side flips the roles; emptying the typed side clears the
calculated one. A calculated side is selected when entered, so typing replaces it.

Rate chips are the most frequent rates in the data set's truth files (counted per breakdown
row over all documents when the server starts, top 4, 0 % always included, ascending;
`/api/state` has them as `rateChips` in basis points). In the rate field ArrowUp/ArrowDown walk
through them. Tab order inside a line: amount, rate, tax, next line's amount. The mode
buttons, chips, remove, "+ weiterer Steuersatz" and the override toggle are mouse-only
(`tabindex -1`; keys `Alt+G`, `Alt+N`, arrows); the block's "geprüft | nicht geprüft" switch
only takes a Tab stop while the block is "nicht geprüft".

Below: `+ weiterer Steuersatz` (`Alt+N`), then the totals as text: `Netto gesamt`, `Steuer <rate> %`
(one line per rate when there are several), `Gesamt (Brutto)`, with the currency of the
currency field. Totals are always the sums of the lines. A small text button `Summe auf dem
Beleg weicht ab` opens three optional inputs (net, tax, gross as printed); what is typed there
is stored as the total instead of the sum, and the difference to the sum is shown as a hint.
A stored document whose totals differ from its rows opens with the override open and the
differing totals filled in (a total that equals the sum stays empty, meaning "sum"); a null or
unlabelled stored total is not compared and becomes the sum on save.

Incomplete lines (amount without rate or tax, rate without amount, unreadable text) are
flagged per field, after the field was left or after a save attempt; a line is complete with
an amount and rate or tax. Blank lines are dropped. A rate that cannot be calculated (net 0
with a tax) must be typed.

**Calculation** (`derive.ts`, integer cents and basis points, BigInt intermediates, division
rounds half away from zero; negative amounts and 0 % work). Per line, with a = typed amount:

| typed | net mode (a = net) | gross mode (a = gross) |
|---|---|---|
| rate r | tax = round(a r), net = a | net = round(a / (1 + r)), tax = a - net |
| tax t | net = a, rate from net and t | net = a - t, rate from net and t |
| both (loading only) | the tax decides the amounts, the rate stays as typed | same |

Gross 4,00 at 20 % gives net 3,33 and tax 0,67; gross 43,04 at 10 % gives 39,13 and 3,91.
A calculated rate is rounded to one decimal percent. It snaps to a whole percent when it is
within 0.15 percentage points of one **and** that whole rate reproduces the printed tax from
the net (receipts print rounded amounts: net 15,02 and tax 3,00 mean 20 %, not 19,97 %). So 4,9 %
stays 4,9 % when 5 % would give another tax. When the result differs from the unrounded rate,
the result line says "Satz gerundet: 19,98 % → 20 %" (a refinement of the brief's plain "within
0.15 points" rule, which would make 4,9 % impossible).

Stored truth (unchanged format): a line is a row `{ rateBp, base, tax }`; net, tax, gross are the
sums, or the printed totals where given.

**derivedFields rules** (computed by the server from the submitted lines; the page sends the
lines as typed text plus which side of the pair was typed, never a number it calculated):
- `taxBreakdown[i].base` is derived when the amount was typed as gross.
- `taxBreakdown[i].tax` when the rate was typed (the tax is the calculated side).
- `taxBreakdown[i].rateBp` when the tax was typed.
- Total `gross` is derived unless every line was typed as gross or a printed gross was typed;
  `net` likewise for net; `tax` unless every line has a typed tax or a printed tax was typed.
- "Beträge nicht geprüft": net, tax, gross and taxBreakdown are all unlabelled (placeholders from
  the original file), nothing is derived. The old per-total "not on the document" button no longer
  exists; "not on the document" for an amount is expressed only through `derivedFields`.

**Loading** a stored document: one line per stored row, shown in the remembered mode (gross
mode: amount = base + tax). Amount and rate count as typed; the stored tax counts as typed only if
it differs from what rate and amount give. If an earlier review has `derivedFields`, they decide
which side of the pair was typed (`rateBp` derived: tax typed; `tax` derived: rate typed). Whatever
is chosen is checked: the line must give back exactly the stored row, otherwise both sides count as
typed, so a save of an untouched document stores the same net, tax, gross and taxBreakdown
(tested for every synthetic document in both display modes, and for a document with differing
printed totals). A document without rows but with a gross total gets one line with that gross
amount and an empty pair (cannot be verified until rate or tax is given). Which side was typed is
not restored for a document that has no earlier review with `derivedFields`; the tax then counts as
calculated whenever it agrees.

Known issue of the previous version (stale typed totals plus a newly typed row tax gave a row that
looked consistent) is gone with the redesign: the totals are never inputs, only sums of the lines or
an explicitly opened printed total, and the hints compare the stored values (test: "stale typed
values cannot make an inconsistent line look consistent").

One implementation: `src/review/derive.ts` holds amount parsing/formatting and the line model
(`evalLine`, `evalBlock`, `linesFromStored`) inside a single self-contained factory function,
`createMoneyKit`. The server uses it directly (`form.ts` re-exports `parseAmount` etc. and
`buildTruth` evaluates the submitted `amounts`); the page script receives the same function text
(`Function.prototype.toString`, `KIT_SOURCE`) and runs it in the browser, so the calculation is
instant and cannot drift from the server. `/api/check` and `/api/review/<id>` take `fields` (all
other fields) and `amounts` (`{ checked, lines: [{ amount, mode, rate, rateTyped, tax, taxTyped }],
override?: { net, tax, gross } }`); the four old amount fields in `fields` are used only when `amounts`
is absent (then they keep their original state unless sent). `/api/doc/<id>` returns `amounts: { original,
current }` (the stored amounts and the earlier review's `derivedFields`) for the page.

### Document viewer

Documents are shown in the page's own viewer, fitted to the **height** of the pane by
default (whole page visible, centred); the mode (height or width) is kept while
moving between documents in `sessionStorage` (the mode only, no values). Buttons:
fit height, fit width, zoom out/in (`-`/`+` keys, Ctrl+wheel or pinch), rotate (`r`),
previous/next page with a "1 / 3" indicator (`[` `]`, `PageUp`/`PageDown`; PageUp/PageDown
also work inside single-line fields), drag to pan, wheel to scroll. "Original
oeffnen" opens the file in a new tab (`/api/file/<id>`, unchanged).

PDFs are rendered on the server to PNG pages with pdfjs and @napi-rs/canvas (the code of
the Ollama extractor, `extractors/ollama-vision/render.ts`, now with `renderPdfPage` and
`pdfPageCount`; its behaviour and tests are unchanged) and served by
`GET /api/page/<document id>/<page>` (1-based, no leading zeros). Long side 2400 px by
default (`--page-long-side`, 400 to 6000). Pages are rendered on first request and kept
in a small in-memory LRU (12 pages / 96 MB) per server process; nothing is written to
disk. The route has the same Host and fetch-metadata checks, `no-store`, `nosniff`,
CORP and a `default-src 'none'; frame-ancestors 'none'` CSP (stricter than the file
route, because it is only used by `<img>`); it answers 404 for an unknown id, a bad or
out-of-range page and for non-PDF documents (images use `/api/file/<id>` as before).
`/api/doc/<id>` reports `pages` (null when the PDF cannot be opened). If a PDF cannot be
rendered (broken, encrypted) the page falls back to the browser's PDF viewer in an
iframe with a visible note.

All interface strings are in one object, `STRINGS` in `src/review/page.ts`.

## Security measures and their limits

Done (each is a test in `src/review/server.test.ts`):

- Binds to `127.0.0.1` only; any other bind address is refused.
- `Host` must be `127.0.0.1:<port>` or `localhost:<port>` (DNS rebinding), on every route.
- Only GET and POST; everything else 405.
- POST needs `Origin` equal to the page's own origin, a per-start random token
  (header `X-Marie-Token`, constant-time compare, shipped in a `<meta>` tag of
  the page) and `Content-Type: application/json`; bodies over 1 MB are refused.
- If the browser sends `Sec-Fetch-Site`, it must be `same-origin` or `none`, so
  another website cannot embed a document or read the API by `<img>`/`<iframe>`.
- Documents are served only through `/api/file/<id>`; the id is a lookup key in
  the manifest. No client string ever reaches the file system.
- Headers on every response: `Cache-Control: no-store`, `X-Content-Type-Options:
  nosniff`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-origin`,
  and a CSP. The page: `default-src 'none'`, script and style by per-response
  nonce, `img-src`/`frame-src`/`object-src`/`connect-src 'self'`, `frame-ancestors 'none'`,
  `base-uri 'none'`, `form-action 'none'`. No inline event handlers or style
  attributes, no external URL in the page (tested).
- Nothing is logged except the start message (URL, queue length); no request log, no values in errors.
- A private data set outside a git-ignored folder is refused.

Limits, stated plainly:

- Any process of the same user, and any browser extension with access to
  `127.0.0.1`, can reach the port, fetch the page, read the token from it and
  then read every document and write reviews. The token and Host/Origin checks
  stop web pages and other users' browsers, not local software. Treat the machine as trusted.
- Other users on the same machine can also connect to the loopback port; the
  Host/Origin checks do not authenticate them. Use only on a single-user machine.
- Plain HTTP on loopback; fine for loopback, not to be tunnelled or proxied.
- The review files contain real receipt data (names, IBANs) in the ignored folder; deleting `reviews/` is the owner's job.
- `Sec-Fetch-Site` is absent in old browsers; the other checks still hold.
- Document files carry only `frame-ancestors 'self'` as CSP (a restrictive CSP on
  the PDF response itself can disable the browser's PDF viewer).

## Not tested

- Real rendering in Safari, Firefox and other Chromium versions. I looked at it
  once in the Chromium-based preview pane (synthetic set, light and dark): the PDF
  showed in the iframe, a save by Enter, exclusion by `x` + `3`, back with `k`,
  validation errors, the hint and the summary page worked. No systematic visual review.
- The PDF iframe is now only the fallback for PDFs that cannot be rendered; its
  quirks in Safari (focus capture swallows shortcuts) apply there only. Fallback tested
  only with a broken PDF in a Chromium-based preview; an encrypted PDF was not tried.
- The amount block was tried by hand in the Chromium-based preview pane on a copy of the synthetic set
  (dark and light, pane widths about 380, 500 and 590 px): till receipt as gross plus rate chip, an
  invoice as net plus rate, a two-rate document, a credit note loaded from the set, a printed total that
  differs, an incomplete line with its per-field flags, "nicht geprüft" refused for verified, an untouched
  save of a two-rate receipt, a save with a printed gross and the review file. Not tried: Safari, Firefox,
  touch, screen readers, a real keyboard Alt+G on a Mac layout (the key codes are used), the arrow keys
  in the rate field on other layouts, many lines (50 is the server limit), real receipts. At about 560 px the
  inputs of a line fit on one row and the chips wrap under them; at the narrowest pane (about 380 px) the rate/tax
  pair wraps under the amount.
- The earlier viewer and automatic calculation were exercised once by hand in a
  Chromium-based preview pane (synthetic set, dark mode, 1024 px wide): fit to height on
  an A4 page and on a narrow till receipt, page turning, zoom and rotate (by synthetic
  key events; the real `+` key typed after Esc landed in the field in that tool),
  typing into breakdown cells, computed marking, rounding note, save with
  `derivedFields`. Not tried: Safari, Firefox, touch, very high zoom on large pages,
  Ctrl+wheel and pinch, drag-to-pan with a real mouse, window resize, mobile layout, light mode.
- Very long PDFs (hundreds of pages): the page count is read once per document; pages
  render on demand (about 0.3 s each for the synthetic ones); no limit on pages.
- Calculation: unit tests (both modes, both directions of the pair, snapping, 0 %, 4,9 %, negatives,
  several lines, printed totals, derivedFields rules, the load-save round trip) cover `derive.ts` and
  the server; the page script (typing flow, flipping the pair, mode switch, chips, arrow keys, adding and
  removing lines, reset to original) has no automated test, only the manual run above. Real receipts with
  several rates and cent rounding differences between rows were not tried.
- A null stored net or tax (a total "not on the document") cannot be kept: it becomes the sum of the
  lines on save (and is listed as changed). The old per-total "not on the document" state is gone.
- A stored document with only some of net, tax, gross, breakdown unlabelled: the block counts as checked when
  gross and the breakdown are labelled (net/tax then become labelled sums on save), otherwise as "nicht
  geprüft" (all four unlabelled on save).
- HEIC and other formats the manifest may list: the browser may not show them.
- Behaviour with thousands of documents (the state call sends the whole queue; reviews are cached in memory).
- Running against the real set: not done, by design.

## Open design questions

- Should "excluded" documents have their reason recorded in the result of a
  benchmark run? Today they are just dropped in `reviewed` mode.
- Second reviewer: `docs/AI.md` 6.4 asks for two people. The format keeps
  history, but there is no "agreement" step; a disagreement report between two
  reviewers' review folders is not built.
- Should "not checked" on an optional field be the default after verifying, or
  should verified imply "I looked at all fields"? Today only the fields the reviewer set to a value or null are labelled.
- The label error rate is `changed / checked` per field; fields never looked
  at because the reviewer pressed Enter at once are counted as confirmed. A
  forced pass (focus order, or "confirmed" ticks) would measure this better but slow the owner down.
- The supplier-name rule changes the pipeline's target too: the extractor must output the printed legal name.
- Whether `reviews/` should live outside the data set folder so that the data set stays read-only.
