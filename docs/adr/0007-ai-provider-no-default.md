# ADR-0007: No default AI provider; the user chooses

- Status: Accepted
- Date: 2026-11-24
- Decided by: project owner

## Context

Receipt recognition can run on local models (data stays on the server,
hardware needed, quality depends on the model) or cloud APIs (best quality
without hardware, documents leave the system, GDPR consequences). Choosing a
default for the user means choosing a privacy trade-off for them.

## Decision

MARIE ships with no AI provider enabled. During setup the organization's owner
actively chooses local, cloud, or none. The choice can be changed at any time.

## Consequences

- Without a provider, MARIE still works: structured e-invoices are parsed
  deterministically, embedded PDF text is read, and everything else is entered
  by hand. This "no AI" mode is a supported, tested configuration.
- The setup screen shows, per provider, where data is processed, which
  agreement is needed, and what is sent. The text comes from the provider
  adapter's metadata (see AI.md).
- Extraction is behind a provider interface; the pipeline never calls a vendor
  SDK directly.
- The provider is configured per organization, so a hosted instance can serve
  tenants with different choices.
- Benchmark results (ADR-0014) are published per provider so the choice is
  informed.

## Alternatives considered

- **Cloud by default:** best first impression, but sends financial documents
  to a third party without an explicit decision.
- **Local by default:** privacy-friendly, but a default that needs a GPU or
  gives weak results on a small server is a poor first experience.
