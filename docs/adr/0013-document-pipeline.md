# ADR-0013: Document pipeline: structured data first, then OCR and model extraction

- Status: Accepted
- Date: 2026-11-24
- Decided by: project owner (accepted 2026-11-25)

## Context

Receipts arrive as structured e-invoices, digital PDFs with a text layer,
scans and phone photos. No provider returns calibrated per-field confidence
out of the box (research and sources in [AI.md](../AI.md)). The AI provider
must be replaceable and optional ([ADR-0007](0007-ai-provider-no-default.md)).

## Decision

One pipeline for every intake channel, built as ordered stages with a fixed
intermediate format:

1. **Intake and dedupe** (hash, store original unchanged).
2. **Structured path:** if the file is or contains an EN 16931 e-invoice,
   parse it deterministically. No OCR, no model. Confidence is 1.0 for parsed
   fields.
3. **Text path:** embedded PDF text if present, otherwise an OCR provider.
4. **Extraction:** an extraction provider (local or cloud model) produces the
   MARIE receipt schema from page images plus text, with a location for each
   value where the provider supports it.
5. **Confidence:** computed by MARIE, not taken from the model's own claim.
   Signals are combined: agreement between independent passes, agreement with
   OCR text, arithmetic and rule checks, supplier history.
6. **Checks:** sums, tax rates valid for the country and date, VAT ID,
   IBAN, duplicate detection, mandatory invoice contents.
7. **Suggestions:** supplier, category, tax code from rules and history;
   payment match against bank transactions.
8. **Review routing:** fields under their threshold go to a human; a receipt
   with all fields above threshold is `ready`, never auto-booked by the
   pipeline itself.

OCR and extraction are two separate provider interfaces. Only components with
licences compatible with redistribution in an EUPL-1.2 project are bundled;
others can be configured by the user but are not shipped.

## Consequences

- Stages 1, 2, 6, 7 and 8 work with no AI provider at all.
- Every run is stored (`extraction_run`), so providers can be compared on the
  same documents and the benchmark can replay them.
- Thresholds are per field and are calibrated from benchmark data, not
  guessed.
- Two extraction passes cost more than one. The second pass is only run where
  it changes the review decision (configurable).
- Booking stays a human or explicitly confirmed agent action
  ([ADR-0011](0011-one-command-layer-for-ui-and-mcp.md)).

## Alternatives considered

- **Single cloud document-AI service as the pipeline:** quick, but locks in
  one vendor and removes the local option.
- **One multimodal model call, trust its confidence output:** simplest, but
  self-reported confidence is documented as unreliable.
- **OCR text only into a text model:** loses layout; available evidence
  favours giving the model the page image.
