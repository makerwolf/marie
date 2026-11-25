# ADR-0005: MVP covers small-business exemption and standard VAT

- Status: Accepted
- Date: 2026-11-24
- Decided by: project owner

## Context

Austrian sole proprietors are either VAT-exempt small businesses
(Kleinunternehmer) or subject to standard VAT. The status changes over a
business's life, sometimes in the middle of a year. The MVP could support one
status or both.

## Decision

The MVP supports both statuses and the switch between them.

## Consequences

- VAT status is not a flag on the organization but a **dated history**
  ("tax profile periods"). Every invoice and entry is evaluated against the
  profile valid on its relevant date.
- Invoice templates, mandatory notes, tax-code choices and reports depend on
  the profile valid at that date; the country module supplies the rules.
- The VAT return (UVA) preparation is part of the MVP.
- The small-business turnover threshold is monitored and the user is warned
  before and when it is exceeded. The exact legal consequences of exceeding it
  come from the country module (see REQUIREMENTS_AT.md).
- The profit calculation must handle both the gross and the net method for
  VAT in cash-basis accounting.

## Alternatives considered

- **Small business only:** smallest MVP, but excludes every user who charges
  VAT and makes the later addition a data-model change.
- **Standard VAT only:** excludes many freelancers at the start of their
  business.
