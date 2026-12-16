# Spike 0006 – Benchmark seed

Date: 2026-11-25. Status: **harness and synthetic seed set exist; no real
extraction pipeline measured yet.**

Question: can the receipt benchmark of [ADR-0014](../adr/0014-receipt-benchmark.md)
start before any pipeline exists, so that the first pipeline is measured from
its first day?

## Result

`packages/bench` holds the receipt schema, the metrics of AI.md section 6.5,
a data-set format, a runner with a command-line tool, a generator for
synthetic receipts and a first set of 20 generated documents. Two built-in
extractors prove the harness end to end: an oracle (scores 100 %) and a
text-heuristic baseline that marks the floor.

Definitions, edge-case decisions and the full result tables are in
[0006-bench-seed-notes.md](0006-bench-seed-notes.md).

## How to run

```bash
pnpm --filter @marie/bench bench -- --dataset packages/bench/fixtures/synthetic --extractor pdf-text-baseline
```

The reader by rules of ADR-0060 runs without a model and has its own options:

```bash
pnpm --filter @marie/bench bench -- --dataset <dir> --extractor text-rules [--own-vat <id>]... [--own-vat-from-set] [--no-company-name]
```

`--own-vat` names an own VAT id (repeatable) so that it is not taken for the
supplier's; `--own-vat-from-set` takes the id that occurs in most PDFs of the
chosen split (in memory, never printed or stored); `--no-company-name`
leaves the supplier's name out, to measure it apart.

`pnpm --filter @marie/bench generate` rebuilds the synthetic set from its
seed. Result files go to the ignored folder `packages/bench/results/`.

## The floor

The baseline reads the embedded text of the PDF and applies regular
expressions. On the synthetic set (20 documents, measured 2026-11-25):

| Metric | Baseline |
|---|---|
| Field accuracy (weighted) | 84.1 % |
| Document accuracy (all booking-critical fields right) | 60.0 % |
| Tax breakdown accuracy | 85.0 % |
| Calibration error | 0.325 |
| Fields accepted automatically at 99.5 % precision | 16.6 % |

These numbers say little about real receipts: the documents are clean digital
PDFs that the baseline's author could see. They show that the harness
discriminates (till receipts score clearly worse than invoices) and that
confidence quality, not only accuracy, decides the automation rate.

## Privacy guard

A data set declares `privacy: 'synthetic' | 'private'`; an extractor declares
`location: 'local' | 'cloud'`. The runner refuses a cloud extractor on a
private set before reading any document, with no override. For a private set
the result file holds outcomes per field but no values. Limit: the guard
trusts the declared location; it cannot prove that a "local" extractor makes
no network call. Adapters need review for that.

Checked by the main session: `pnpm check` (216 tests), the benchmark run, the
guard code, and three rendered fixtures by eye.

## What the seed is not

- **Not derived from real receipts.** AI.md 6.3 asks for dummy receipts that
  mirror the owner's real ones. These are generic layouts in seven families.
  Deriving layouts requires someone to look at the real receipts, which no
  cloud model may do; this needs the owner or a local model.
- **Digital PDFs only.** No scans, no phone photos, no thermal paper.
- **Too small** for a held-out split to mean anything (6 documents).
- **Single labeller:** the truth comes from the generator; the two-person
  labelling process for real documents does not exist yet.
- The meaning of the "booking-relevant line split" is a first guess (printed
  lines with amount and rate) and must be settled with the pipeline design.
- Not built: private data set from the sevdesk export, cost and latency
  reporting per provider, suggestion accuracy, failure report with
  thumbnails, CI job, release gate.

## Next steps

1. Build the private data set locally from the sevdesk export (vouchers with
   files and booked values), without any model reading it.
2. Decide how real layouts become dummy receipts (owner describes or redacts
   them, or a local model does).
3. First real extractor behind the interface: a local profile via Ollama.
