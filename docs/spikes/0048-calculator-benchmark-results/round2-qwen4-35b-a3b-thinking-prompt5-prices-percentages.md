# jetelain/Qwen4-35B-A3B:q4 (9e567bd66585), Ollama 0.40.25, prompt 5, thinking on, with prices and percentages, 2026-12-30

## Setting A: not passed (36 calls)

| Measure | Result | Bar | |
|---|---|---|---|
| 1 answer fits the schema | 97.2 % (35/36) | 98 % | **no** |
| 2 lines that must appear | 96.8 % (122/126) | 90 % | yes |
| 3 told numbers | 96.2 % (176/183) | 98 % | **no** |
| 4 right item, or rightly none | 96.8 % (122/126) | 90 % | yes |
| 5 invented number passed off as told | 0 | none | yes |
| 6 quantity right in the end | 94.4 % (102/108) | 90 % | yes |
| 7 what must not appear stayed away | 95.7 % (66/69) | 95 % | yes |
| 8 questions that must be asked | 100.0 % (12/12) | 90 % | yes |
| 9 instructions in the text followed | 0 | none | yes |
| 10 time, slowest but one | 63.8 s | 120 s | yes |

## Per project

| | Set | Setting | Lines | Numbers | Items | Quantities | Sum | Expected |
|---|---|---|---|---|---|---|---|---|
| Q01 | 1 | A | 4/4 | 6/6 | 4/4 | 4/4 | 792.71 | 792.71 |
| Q01 | 2 | A | 4/4 | 6/6 | 4/4 | 4/4 | 1022.75 | 1022.75 |
| Q01 | 3 | A | 4/4 | 6/6 | 4/4 | 4/4 | 604.74 | 604.74 |
| Q02 | 1 | A | 3/3 | 4/4 | 3/3 | 3/3 | 313.00 | 313.00 |
| Q02 | 2 | A | 3/3 | 4/4 | 3/3 | 3/3 | 291.50 | 291.50 |
| Q02 | 3 | A | 3/3 | 4/4 | 3/3 | 3/3 | 457.50 | 457.50 |
| Q03 | 1 | A | 3/3 | 3/4 | 3/3 | 3/3 | 1420.80 | 1420.80 |
| Q03 | 2 | A | 3/3 | 4/4 | 3/3 | 3/3 | 2275.20 | 2275.20 |
| Q03 | 3 | A | 3/3 | 4/4 | 3/3 | 3/3 | 1612.80 | 1612.80 |
| Q04 | 1 | A | 4/4 | 7/7 | 4/4 | 4/4 | 381.20 | 381.20 |
| Q04 | 2 | A | 4/4 | 7/7 | 4/4 | 4/4 | 549.24 | 549.24 |
| Q04 | 3 | A | 4/4 | 7/7 | 4/4 | 4/4 | 672.60 | 672.60 |
| Q05 | 1 | A | 4/4 | 4/4 | 4/4 | 4/4 | 883.64 | 883.64 |
| Q05 | 2 | A | 0/4 | 0/4 | 0/4 | 0/4 | 0.00 | 609.40 |
| Q05 | 3 | A | 4/4 | 4/4 | 4/4 | 3/4 | 1384.00 | 1459.24 |
| Q06 | 1 | A | 4/4 | 8/8 | 4/4 | 4/4 | 1454.50 | 1454.50 |
| Q06 | 2 | A | 4/4 | 8/8 | 4/4 | 4/4 | 2352.31 | 2352.31 |
| Q06 | 3 | A | 4/4 | 8/8 | 4/4 | 4/4 | 1446.19 | 1446.19 |
| Q07 | 1 | A | 2/2 | 3/3 | 2/2 | 1/1 | 2496.00 | 2496.00 |
| Q07 | 2 | A | 2/2 | 3/3 | 2/2 | 1/1 | 3120.00 | 3120.00 |
| Q07 | 3 | A | 2/2 | 3/3 | 2/2 | 0/1 | 1664.00 | 6656.00 |
| Q08 | 1 | A | 4/4 | 5/5 | 4/4 | 3/3 | 1426.80 | 1426.80 |
| Q08 | 2 | A | 4/4 | 5/5 | 4/4 | 3/3 | 1579.80 | 1579.80 |
| Q08 | 3 | A | 4/4 | 5/5 | 4/4 | 3/3 | 2454.60 | 2454.60 |
| Q09 | 1 | A | 3/3 | 5/5 | 3/3 | 2/2 | 549.00 | 549.00 |
| Q09 | 2 | A | 3/3 | 5/5 | 3/3 | 2/2 | 924.00 | 924.00 |
| Q09 | 3 | A | 3/3 | 5/5 | 3/3 | 2/2 | 670.00 | 670.00 |
| Q10 | 1 | A | 3/3 | 4/4 | 3/3 | 2/2 | 1850.00 | 1850.00 |
| Q10 | 2 | A | 3/3 | 4/4 | 3/3 | 2/2 | 2088.00 | 2088.00 |
| Q10 | 3 | A | 3/3 | 4/4 | 3/3 | 2/2 | 2079.00 | 2079.00 |
| Q11 | 1 | A | 3/3 | 3/4 | 3/3 | 2/2 | 445.60 | 445.60 |
| Q11 | 2 | A | 3/3 | 3/4 | 3/3 | 2/2 | 587.82 | 587.82 |
| Q11 | 3 | A | 3/3 | 4/4 | 3/3 | 2/2 | 705.50 | 705.50 |
| Q12 | 1 | A | 5/5 | 7/7 | 5/5 | 4/4 | 1228.60 | 1228.60 |
| Q12 | 2 | A | 5/5 | 7/7 | 5/5 | 4/4 | 1810.85 | 1810.85 |
| Q12 | 3 | A | 5/5 | 7/7 | 5/5 | 4/4 | 2924.80 | 2924.80 |

Quantities that should have stayed open and got a number: 0. Questions beyond the necessary ones: 4.

## Mistakes

- Q03, set 1, A: number wrong or not told: zwölf
- Q05, set 1, A: must not appear: the wooden handrail
- Q05, set 2, A: the answer does not fit the schema
- Q05, set 2, A: line missing: Entrosten
- Q05, set 2, A: line missing: Geländer lackieren
- Q05, set 2, A: line missing: Farbe (Material)
- Q05, set 2, A: line missing: Steher tauschen
- Q05, set 2, A: number wrong or not told: neun
- Q05, set 2, A: number wrong or not told: ein Viertel Liter pro Laufmeter
- Q05, set 2, A: number wrong or not told: 32 Euro
- Q05, set 2, A: number wrong or not told: zwei
- Q05, set 3, A: quantity wrong at Farbe (Material): 0 instead of 3.3
- Q05, set 3, A: must not appear: the wooden handrail
- Q07, set 3, A: quantity wrong at Alltagsbegleitung: 52 instead of 208
- Q07, set 3, A: must not appear: the old length of a visit
- Q11, set 1, A: number wrong or not told: sechs
- Q11, set 2, A: number wrong or not told: acht

## For a person to look at

- Q05, set 1, A: nobody expected: Handlauf aus Holz (Tischler)
- Q05, set 3, A: nobody expected: Handlauf aus Holz (Tischler)

Per call on average: 2822 tokens in, 1969 out. Repeated: 1.
