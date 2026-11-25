# ADR-0014: Receipt benchmark as release gate

- Status: Accepted
- Date: 2026-11-24
- Decided by: project owner (accepted 2026-11-25)

## Context

"Best receipt recognition on the market" has to be measurable. Public
benchmarks contain few or no German-language invoices and receipts, and the
published numbers for current models are mostly vendor-reported (see
[AI.md](../AI.md)).

## Decision

MARIE maintains its own benchmark ("MARIE-Bench") of real Austrian and German
receipts with hand-checked ground truth. Field-level accuracy on this
benchmark is the metric by which pipeline variants and providers are compared.
A pipeline change that lowers the headline metric on the held-out set does not
ship without an explicit decision.

- Primary metric: field-level exact match after normalisation, per field and
  as a weighted total.
- Secondary metrics: line-item (tax split) accuracy, calibration of the
  confidence score, automation rate at a fixed precision, cost and time per
  document.
- The harness and the schema are open source. The real-document set is
  private, evaluated locally only and never stored in the repository. A set
  of dummy receipts derived from it is kept in the repository and is the
  only set sent to cloud providers (owner's decision, 2026-11-25).

## Consequences

- The benchmark harness is built before the second extraction provider, since
  it is the tool for choosing between them.
- Ground-truth labelling is real work and needs a labelling UI (the review
  screen can double as one).
- Documents contain personal data. Collection needs consent from the
  contributing users and a documented anonymisation process; until that is
  settled the set stays private and local.
- Commercial tools can only be compared where their terms allow benchmarking;
  this must be checked per vendor.

## Alternatives considered

- **Rely on public benchmarks:** wrong language and document types.
- **Rely on vendor numbers:** not comparable across vendors.
- **No benchmark, judge by feel:** makes the product claim unprovable.
