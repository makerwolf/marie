# ADR-0017: Rules by date, form mappings by form version, earlier years imported as booked

- Status: Accepted
- Date: 2026-11-26
- Decided by: project owner

## Context

Tax rules change a little every year: rates, thresholds, form lines. MARIE
must follow them without rewriting what was booked before. The first user
also brings several closed years from sevdesk. Recomputing those years would
need verified rules for every one of them, while the country module answers
for 2026 only ([ADR-0008](0008-country-modules.md)). The records of those
years must still be kept for the retention period
([REQUIREMENTS_AT 7.2](../REQUIREMENTS_AT.md)).

## Decision

1. **Rules are data with a validity period.** Every question to a country
   module takes a date. Outside its verified range the module refuses to
   answer. A new year is added as new data with its own sources, never by
   changing the data of an earlier year.
2. **What was booked keeps what applied.** Lines store the tax code together
   with the rate applied; posted entries are immutable
   ([ADR-0010](0010-immutability-and-audit-log.md)). A rule change never
   alters an existing entry.
3. **The chart of categories is stable across years.** Categories are added
   or archived when needed; there is no new chart per year, so comparisons
   between years and learned supplier rules survive.
4. **Mappings to official forms belong to a form version.** A report line
   names the form and its version. A module may carry lines over from the
   previous version before the new form is published; such a version is
   marked `assumed`, and reports built on it say so.
5. **Closed years from another system are imported as booked.** Their
   accounts come in as archived accounts under their original names, their
   entries are marked as imported, and the years are closed at once. MARIE
   shows and searches them with their documents and computes no filings for
   them.
6. **The switch happens at a year boundary.** What runs across it is taken
   over explicitly: fixed assets with cost, date and remaining value; open
   items at the cut-over date; the VAT of the last period of the old year
   that is paid in the new one.
7. **The original export of the old system is kept unchanged** next to the
   import, as the record of what the old system held.

## Consequences

- No rules for years before the first year in MARIE have to be researched,
  verified or maintained.
- Imported years are for inspection only. A correction to such a year is made
  where it was filed, not in MARIE.
- Imported accounts and MARIE's categories live side by side. Reports across
  the cut-over need a mapping from old accounts to categories; it is
  optional and not part of the import.
- Each new year costs module work: new data, sources, conformance fixtures,
  and the switch of `assumed` form versions to `published`.
- Whether the import alone satisfies the retention duty is not established.
  Point 7 is the safe side until the tax advisor has answered.

## Alternatives considered

- **Recompute imported years with MARIE's rules:** would give filings for
  old years, at the cost of verified rules for each of them and differences
  to what was actually filed.
- **A new chart per year:** follows form changes directly; breaks
  comparisons, rules and habits every January.
- **Import only documents, no entries:** simplest; loses the link between a
  receipt and how it was booked.
- **Switch during the year:** possible; two systems would feed the same VAT
  periods and the same annual return.

## Status of implementation

Points 1 and 2 exist. Point 4 is built for the Austrian module (E 1a for
2026 is `assumed` from 2025). Points 5 to 7 are the design for the sevdesk
import, which is not built.

The Austrian module answers for 2027 since 2026-12-06: the U 30 of 2027
is `assumed` from 2026 and the E 1a of 2027 from 2025, both shown as such
where a VAT return is computed; the end of the range is one constant
(`packages/country-at/src/knowledge.ts`), a test turns red from 1 October
and the overview warns from 1 November of its year (spike notes 0041).
