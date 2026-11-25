# ADR-0003: Licence: EUPL-1.2

- Status: Accepted
- Date: 2026-11-24
- Decided by: project owner

## Context

MARIE is open source and will later also be offered as a hosted service. The
options considered were AGPL-3.0, Apache-2.0, MIT and EUPL-1.2.

## Decision

MARIE is licensed under the European Union Public Licence, version 1.2
(EUPL-1.2).

## Consequences

- The EUPL is a copyleft licence that also covers making the software
  available over a network, and exists in official versions in the EU's
  languages. It fits the project's European scope.
- **Dependencies must be checked against it.** The licence's compatibility
  clause (Article 5) and its appendix list the licences under which a
  combined work may be distributed: GPL v2 and v3, AGPL v3, OSL 2.1/3.0,
  EPL 1.0, CeCILL 2.0/2.1, MPL 2, LGPL 2.1 and 3, EUPL 1.1/1.2 and others.
  Source: <https://www.eupl.eu/1.2/en/>, Article 5 and Appendix. Read on
  2026-11-24.
- Working rules for dependencies (planning assumption, not legal advice):
  - Permissive licences (MIT, BSD, Apache-2.0) are used freely.
  - LGPL libraries are used as ordinary linked dependencies.
  - GPL/AGPL code is not linked into MARIE without an explicit decision,
    because the combined work might then have to be distributed under that
    licence.
  - Source-available and proprietary licences are not bundled (examples found
    in research: OCR models with revenue-restricted weights, the Python
    `fintech` package).
- A licence check runs in CI from the first commit.
- Contributions use a Developer Certificate of Origin sign-off, not a
  contributor licence agreement (decided 2026-11-25). A later licence change
  would therefore need the consent of all contributors.
- The validation artefacts for EN 16931 published by the European Commission
  are themselves under EUPL-1.2 according to their repository README, which
  makes reuse straightforward.

## Alternatives considered

- **AGPL-3.0:** the best-known network copyleft, larger ecosystem
  familiarity; not chosen.
- **Apache-2.0 / MIT:** maximal adoption, but allow closed hosted forks.
