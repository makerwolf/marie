# ADR-0008: Country modules behind a fixed interface

- Status: Accepted
- Date: 2026-11-24
- Decided by: project owner (accepted 2026-11-25)

## Context

MARIE starts in Austria and must reach Germany, Switzerland and then the rest
of Europe. Tax logic, forms, invoice rules, retention periods, e-invoice
formats and language differ per country and change every year.

## Decision

Everything country-specific is implemented in a country module that implements
one versioned interface. The core contains no country names, rates, form line
codes or legal texts. A module consists of **data** (rates, chart templates,
form definitions, texts; versioned by validity date) and **code** (rules that
cannot be expressed as data). The interface is specified in
[ARCHITECTURE.md](../ARCHITECTURE.md#4-country-modules).

Modules are compiled into the application (in-repo packages), not loaded as
runtime plug-ins from third parties.

## Consequences

- A lint rule and a dependency rule forbid the core from importing a country
  module; the core only sees the interface and a registry.
- A reference test suite ("module conformance tests") runs against every
  module: each module must supply fixtures for invoices, tax periods and
  filings.
- Law changes are data releases with a `valid_from` date; old periods keep
  computing with old rules.
- The interface will be wrong in places until a second country exists. The
  German module is therefore started as a spike before the interface is
  declared stable (see ROADMAP.md).
- Compiled-in modules mean a new country needs a release. That is acceptable
  and avoids a plug-in security and compatibility surface.

## Alternatives considered

- **Configuration only (no code in modules):** too weak for rules like
  threshold monitoring or form generation.
- **Runtime plug-ins:** more open, but tax logic from unknown sources running
  inside a bookkeeping system is a trust problem, and the plug-in API would
  have to be stable from day one.
- **Country logic in the core behind `if country == …`:** fastest for the
  MVP, and the reason most tools never leave their home market.
