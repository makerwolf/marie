# Spike 0004 – UVA file for FinanzOnline

Date: 2026-11-25. Status: **file generation passed; acceptance by
FinanzOnline not yet tested.**

Question: can MARIE produce the VAT pre-return (form U 30) as an XML file
that FinanzOnline accepts by file upload?

## Result

The Austrian country module writes a U 30 XML file for periods from 07/2026
that is valid against the XSD published by the BMF (Stand 24.04.2026). Three
made-up sample returns validate with `xmllint`: a monthly return with 20 % and
10 % turnover, a quarterly return with reverse charge (lines 057/066) and a
refund case. A file with all 45 lines of the XSD validates as well; a
deliberately broken file is rejected.

Not tested: an upload to FinanzOnline. It needs the first user's account and
is his step, first as a test transmission.

Research details, the full line table and all sources with locators are in
[0004-finanzonline-uva-notes.md](0004-finanzonline-uva-notes.md).

## How to run

```bash
pnpm --filter @marie/country-at validate:uva
```

The script needs `/usr/bin/xmllint` and the XSD in
`.tools/finanzonline/` (not in the repository; the script prints the download
URL if it is missing). Output goes to `.tools/finanzonline/out/`.

## What was settled

- **Line labels.** Read in the official form U 30 for 2026: 006 is the 13 %
  base, 008 the 13 % base of intra-community acquisitions, 012
  Lohnveredelungen, 015 further exempt supplies with deduction, 016
  Kleinunternehmer, 018 supplies of new vehicles; 124 and 125 are the 4,9 %
  lines. The gap in REQUIREMENTS_AT.md section 4.3 is closed.
- **What the file contains.** Bases and a few tax amounts only. The tax per
  rate line and the payable amount (line 095) are not in the XSD; FinanzOnline
  computes them.
- **Number format.** Dot as decimal separator, two decimals, zero lines
  omitted; only line 000 is mandatory and may be zero.
- **Validation rules.** The BMF rules that depend only on the return itself
  are implemented as checks (for example: the sum of the rate bases equals
  000 + 001 − 021 minus the exempt lines; 066 only with 057 and not higher).
- **No producer field.** The XML has no software or producer identifier. The
  open `herstellerid` question only concerns the web service, which is not in
  the MVP.

Checked by the main session at the source: the line labels in the form text
and the validation rules PDF; `pnpm check` (142 tests) and the validation run
were repeated.

## Open and inferred

| Point | State |
|---|---|
| Quarter in `ZRVON`/`ZRBIS` | inferred: first month to last month of the quarter. Not stated in any document read |
| Character encoding | XSD and BMF sample declare ISO-8859-1; the web-service document asks for UTF-8. The writer emits ASCII only and declares ISO-8859-1, which is valid under both readings |
| Payable amount (095) | no document read defines the formula or the rounding. MARIE's figure is an estimate shown to the user, never written to the file; it refuses when lines 063, 067 or 090 are used |
| Corrected return | how a correction is marked in the XML was not found |
| Upload menu path | not documented in the sources read |
| 4,9 % lines | the BMF version note calls the 124/125 change a preliminary publication; re-check XSD and rules before a release |
| Rules needing FinanzOnline state | not checkable locally (already filed, already assessed, VAT signal) |

## Shortcuts that must not reach production

- The function takes bases per rate; the mapping from ledger tax codes to
  lines does not exist yet.
- Periods before 07/2026 are refused (older XSD version not implemented).
- One return per file.
- Nothing here is reviewed by a tax advisor (`reviewedByTaxAdvisor: false`
  on every line).

## Next step

The first user uploads one of his own periods as a test transmission in
FinanzOnline. That settles the quarter encoding and the character encoding.
Compare FinanzOnline's computed payable amount with MARIE's estimate.
