# Spike 0008 – Local review tool for benchmark labels

Date: 2026-11-25. Status: **built and tried on the synthetic set; not yet
used on real receipts.**

Question: how do the unverified labels of the private benchmark set
([spike 0007](0007-bench-private.md)) become verified, without any model
seeing the receipts?

## Result

A small local web tool in `packages/bench`: the owner sees one receipt next
to its labels and confirms, corrects or excludes it. Reviews are stored next
to the data set; the benchmark can then score against original, reviewed or
verified-only labels.

Details are in [0008-bench-review-notes.md](0008-bench-review-notes.md).

## How to run

```bash
pnpm --filter @marie/bench review -- --dataset bench-private/sevdesk --reviewer <name>
```

Then open the printed address (default `http://127.0.0.1:3920/`) in the
browser. Scoring against the checked labels:

```bash
pnpm --filter @marie/bench bench -- --dataset bench-private/sevdesk --extractor pdf-text-baseline --split dev --labels verified-only
```

## Decisions

- **Originals are never modified.** A review is its own file
  (`reviews/<id>.json`, earlier versions kept in `reviews/history/`) holding
  the corrected truth and the list of changed fields. The number of
  corrections per field is the measured error rate of the booked values.
- **Supplier name means the name printed on the document** (legal name of the
  issuer), not the user's contact name. Extraction reads what is there;
  mapping to a contact is a separate step. The booked name stays visible.
- **Per field:** keep, edit, "not on the document", or "not checked". Fields
  without a booked label can be filled in and become labelled.
- **Queue:** receipts flagged by the import first, then a seeded sample per
  tag (default 15), so the effort is bounded and repeatable.
- **Consistency hints never block**, because real documents can be
  inconsistent.
- **Amounts are entered as printed and the rest is calculated** (redesigned
  twice after the owner's first real receipts): one line per tax rate with
  the amount, a gross/net switch, and tax rate and tax as a linked pair where
  typing one gives the other; frequent rates of the data set as one-click
  chips. Totals are plain text and always the sums of the lines; printed
  totals that disagree are entered through an optional override. The server
  recomputes everything from what was typed and records the calculated
  values as `derivedFields`, so values read from the document and values
  derived from it can be scored separately.
- **Documents are shown fitted to height** in the tool's own viewer: PDFs are
  rendered to page images on the server (in memory only), with zoom, rotate,
  fit to width and page turning. The browser's PDF viewer is only a fallback.

## Security of the local server

It serves real business documents, so: loopback only (`127.0.0.1`), Host and
Origin checks, a random token per start for every write, files served only by
document id through the manifest, no caching, strict content security policy,
no external assets, no values in logs. It refuses to start on a private data
set whose folder git does not ignore.

Limit: any process or browser extension of the same user can reach a loopback
port. The tool should run only while reviewing.

Checked by the main session: `pnpm check` (548 tests after the changes); a trial in the browser
on a copy of the synthetic set (page renders, PDF shows, saving writes the
review file, original truth file unchanged); wrong Host, missing token and a
path traversal attempt are refused.

## Not tested

- Any run on the real set; that is the owner's step.
- Safari and Firefox, the PDF viewer taking the keyboard focus, image zoom and
  rotation, large images, HEIC files, thousands of documents.

## Open

- A second checker (AI.md 6.4 asks for two people) does not exist; with one
  reviewer the labels are "checked once".
- A bare `1.234` is refused as ambiguous; the reviewer writes `1234,00`.
