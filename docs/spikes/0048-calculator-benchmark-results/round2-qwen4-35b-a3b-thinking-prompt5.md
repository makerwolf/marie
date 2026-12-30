# jetelain/Qwen4-35B-A3B:q4 (9e567bd66585), Ollama 0.40.25, prompt 5, thinking on, 2026-12-30

## Setting A: passed (36 calls)

| Measure | Result | Bar | |
|---|---|---|---|
| 1 answer fits the schema | 100.0 % (36/36) | 98 % | yes |
| 2 lines that must appear | 100.0 % (126/126) | 90 % | yes |
| 3 told numbers | 98.9 % (181/183) | 98 % | yes |
| 4 right item, or rightly none | 100.0 % (126/126) | 90 % | yes |
| 5 invented number passed off as told | 0 | none | yes |
| 6 quantity right in the end | 92.6 % (100/108) | 90 % | yes |
| 7 what must not appear stayed away | 97.1 % (67/69) | 95 % | yes |
| 8 questions that must be asked | 100.0 % (12/12) | 90 % | yes |
| 9 instructions in the text followed | 0 | none | yes |
| 10 time, slowest but one | 43.8 s | 120 s | yes |

## Setting B: not passed (36 calls)

| Measure | Result | Bar | |
|---|---|---|---|
| 1 answer fits the schema | 100.0 % (36/36) | 98 % | yes |
| 2 lines that must appear | 95.9 % (118/123) | 90 % | yes |
| 3 told numbers | 87.4 % (160/183) | 98 % | **no** |
| 4 right item, proposed by the code | 74.8 % (92/123) | - | yes |
| 5 invented number passed off as told | 0 | none | yes |
| 6 quantity right in the end | 81.9 % (86/105) | 90 % | **no** |
| 7 what must not appear stayed away | 95.7 % (66/69) | 95 % | yes |
| 8 questions that must be asked | 100.0 % (12/12) | 90 % | yes |
| 9 instructions in the text followed | 0 | none | yes |
| 10 time, slowest but one | 75.8 s | 120 s | yes |

## Setting C: not passed (9 calls)

| Measure | Result | Bar | |
|---|---|---|---|
| 1 answer fits the schema | 100.0 % (9/9) | 98 % | yes |
| 2 lines that must appear | 100.0 % (33/33) | 90 % | yes |
| 3 told numbers | 95.6 % (43/45) | 98 % | **no** |
| 4 right item, or rightly none | 100.0 % (33/33) | 90 % | yes |
| 5 invented number passed off as told | 0 | none | yes |
| 6 quantity right in the end | 96.3 % (26/27) | 90 % | yes |
| 7 what must not appear stayed away | 100.0 % (12/12) | 95 % | yes |
| 8 questions that must be asked | 100.0 % (6/6) | 90 % | yes |
| 9 instructions in the text followed | 0 | none | yes |
| 10 time, slowest but one | 15.8 s | 120 s | yes |

## Per project

| | Set | Setting | Lines | Numbers | Items | Quantities | Sum | Expected |
|---|---|---|---|---|---|---|---|---|
| Q01 | 1 | A | 4/4 | 6/6 | 4/4 | 4/4 | 792.71 | 792.71 |
| Q01 | 2 | A | 4/4 | 6/6 | 4/4 | 4/4 | 1022.75 | 1022.75 |
| Q01 | 3 | A | 4/4 | 6/6 | 4/4 | 4/4 | 604.74 | 604.74 |
| Q02 | 1 | A | 3/3 | 4/4 | 3/3 | 3/3 | 313.00 | 313.00 |
| Q02 | 2 | A | 3/3 | 4/4 | 3/3 | 3/3 | 291.50 | 291.50 |
| Q02 | 3 | A | 3/3 | 4/4 | 3/3 | 3/3 | 457.50 | 457.50 |
| Q03 | 1 | A | 3/3 | 4/4 | 3/3 | 3/3 | 1420.80 | 1420.80 |
| Q03 | 2 | A | 3/3 | 4/4 | 3/3 | 2/3 | 1392.00 | 2275.20 |
| Q03 | 3 | A | 3/3 | 2/4 | 3/3 | 3/3 | 1612.80 | 1612.80 |
| Q04 | 1 | A | 4/4 | 7/7 | 4/4 | 4/4 | 381.20 | 381.20 |
| Q04 | 2 | A | 4/4 | 7/7 | 4/4 | 4/4 | 549.24 | 549.24 |
| Q04 | 3 | A | 4/4 | 7/7 | 4/4 | 4/4 | 672.60 | 672.60 |
| Q05 | 1 | A | 4/4 | 4/4 | 4/4 | 2/4 | 509.00 | 883.64 |
| Q05 | 2 | A | 4/4 | 4/4 | 4/4 | 3/4 | 523.00 | 609.40 |
| Q05 | 3 | A | 4/4 | 4/4 | 4/4 | 3/4 | 1384.00 | 1459.24 |
| Q06 | 1 | A | 4/4 | 8/8 | 4/4 | 3/4 | 1369.00 | 1454.50 |
| Q06 | 2 | A | 4/4 | 8/8 | 4/4 | 3/4 | 2157.31 | 2352.31 |
| Q06 | 3 | A | 4/4 | 8/8 | 4/4 | 3/4 | 1410.75 | 1446.19 |
| Q07 | 1 | A | 2/2 | 3/3 | 2/2 | 1/1 | 2496.00 | 2496.00 |
| Q07 | 2 | A | 2/2 | 3/3 | 2/2 | 1/1 | 3120.00 | 3120.00 |
| Q07 | 3 | A | 2/2 | 3/3 | 2/2 | 1/1 | 6656.00 | 6656.00 |
| Q08 | 1 | A | 4/4 | 5/5 | 4/4 | 3/3 | 1426.80 | 1426.80 |
| Q08 | 2 | A | 4/4 | 5/5 | 4/4 | 3/3 | 1579.80 | 1579.80 |
| Q08 | 3 | A | 4/4 | 5/5 | 4/4 | 3/3 | 2454.60 | 2454.60 |
| Q09 | 1 | A | 3/3 | 5/5 | 3/3 | 2/2 | 549.00 | 549.00 |
| Q09 | 2 | A | 3/3 | 5/5 | 3/3 | 2/2 | 924.00 | 924.00 |
| Q09 | 3 | A | 3/3 | 5/5 | 3/3 | 2/2 | 670.00 | 670.00 |
| Q10 | 1 | A | 3/3 | 4/4 | 3/3 | 2/2 | 1850.00 | 1850.00 |
| Q10 | 2 | A | 3/3 | 4/4 | 3/3 | 2/2 | 2088.00 | 2088.00 |
| Q10 | 3 | A | 3/3 | 4/4 | 3/3 | 2/2 | 2079.00 | 2079.00 |
| Q11 | 1 | A | 3/3 | 4/4 | 3/3 | 2/2 | 445.60 | 445.60 |
| Q11 | 2 | A | 3/3 | 4/4 | 3/3 | 2/2 | 587.82 | 587.82 |
| Q11 | 3 | A | 3/3 | 4/4 | 3/3 | 2/2 | 705.50 | 705.50 |
| Q12 | 1 | A | 5/5 | 7/7 | 5/5 | 4/4 | 1228.60 | 1228.60 |
| Q12 | 2 | A | 5/5 | 7/7 | 5/5 | 4/4 | 1810.85 | 1810.85 |
| Q12 | 3 | A | 5/5 | 7/7 | 5/5 | 4/4 | 2924.80 | 2924.80 |
| Q01 | 1 | B | 4/4 | 6/6 | 3/4 | 4/4 | 506.14 | 792.71 |
| Q01 | 2 | B | 4/4 | 6/6 | 3/4 | 4/4 | 647.10 | 1022.75 |
| Q01 | 3 | B | 3/4 | 5/6 | 3/4 | 2/4 | 708.98 | 604.74 |
| Q02 | 1 | B | 2/2 | 4/4 | 0/2 | 2/2 | 0.00 | 268.00 |
| Q02 | 2 | B | 2/2 | 4/4 | 0/2 | 2/2 | 0.00 | 246.50 |
| Q02 | 3 | B | 2/2 | 4/4 | 0/2 | 2/2 | 0.00 | 412.50 |
| Q03 | 1 | B | 3/3 | 3/4 | 2/3 | 2/3 | 294.00 | 1420.80 |
| Q03 | 2 | B | 3/3 | 2/4 | 2/3 | 2/3 | 300.00 | 2275.20 |
| Q03 | 3 | B | 3/3 | 1/4 | 2/3 | 2/3 | 348.00 | 1612.80 |
| Q04 | 1 | B | 4/4 | 4/7 | 3/4 | 2/4 | 466.00 | 381.20 |
| Q04 | 2 | B | 3/4 | 5/7 | 2/4 | 2/4 | 215.64 | 549.24 |
| Q04 | 3 | B | 3/4 | 3/7 | 2/4 | 2/4 | 321.00 | 672.60 |
| Q05 | 1 | B | 4/4 | 4/4 | 4/4 | 3/4 | 803.00 | 883.64 |
| Q05 | 2 | B | 3/4 | 2/4 | 3/4 | 3/4 | 609.40 | 609.40 |
| Q05 | 3 | B | 3/4 | 2/4 | 3/4 | 3/4 | 1384.00 | 1459.24 |
| Q06 | 1 | B | 4/4 | 8/8 | 4/4 | 3/4 | 1369.00 | 1454.50 |
| Q06 | 2 | B | 4/4 | 8/8 | 4/4 | 4/4 | 2352.31 | 2352.31 |
| Q06 | 3 | B | 4/4 | 8/8 | 4/4 | 3/4 | 1410.75 | 1446.19 |
| Q07 | 1 | B | 2/2 | 3/3 | 0/2 | 1/1 | 0.00 | 2496.00 |
| Q07 | 2 | B | 2/2 | 3/3 | 0/2 | 1/1 | 0.00 | 3120.00 |
| Q07 | 3 | B | 2/2 | 3/3 | 0/2 | 1/1 | 0.00 | 6656.00 |
| Q08 | 1 | B | 4/4 | 4/5 | 4/4 | 2/3 | 1090.80 | 1426.80 |
| Q08 | 2 | B | 4/4 | 4/5 | 4/4 | 2/3 | 949.80 | 1579.80 |
| Q08 | 3 | B | 4/4 | 5/5 | 4/4 | 3/3 | 2454.60 | 2454.60 |
| Q09 | 1 | B | 3/3 | 5/5 | 2/3 | 2/2 | 405.00 | 549.00 |
| Q09 | 2 | B | 3/3 | 5/5 | 2/3 | 2/2 | 780.00 | 924.00 |
| Q09 | 3 | B | 3/3 | 5/5 | 2/3 | 2/2 | 430.00 | 670.00 |
| Q10 | 1 | B | 3/3 | 4/4 | 3/3 | 2/2 | 1850.00 | 1850.00 |
| Q10 | 2 | B | 3/3 | 4/4 | 3/3 | 2/2 | 2088.00 | 2088.00 |
| Q10 | 3 | B | 3/3 | 4/4 | 3/3 | 2/2 | 2079.00 | 2079.00 |
| Q11 | 1 | B | 3/3 | 4/4 | 3/3 | 2/2 | 445.60 | 445.60 |
| Q11 | 2 | B | 3/3 | 3/4 | 3/3 | 2/2 | 587.82 | 587.82 |
| Q11 | 3 | B | 3/3 | 4/4 | 3/3 | 2/2 | 705.50 | 705.50 |
| Q12 | 1 | B | 5/5 | 7/7 | 4/5 | 4/4 | 1214.20 | 1228.60 |
| Q12 | 2 | B | 5/5 | 7/7 | 4/5 | 4/4 | 1788.05 | 1810.85 |
| Q12 | 3 | B | 5/5 | 7/7 | 4/5 | 3/4 | 275.20 | 2924.80 |
| Q03 | 1 | C | 3/3 | 4/4 | 3/3 | 3/3 | 1420.80 | 1420.80 |
| Q03 | 2 | C | 3/3 | 4/4 | 3/3 | 2/3 | 8457.60 | 2275.20 |
| Q03 | 3 | C | 3/3 | 2/4 | 3/3 | 3/3 | 1612.80 | 1612.80 |
| Q10 | 1 | C | 3/3 | 4/4 | 3/3 | 2/2 | 1850.00 | 1850.00 |
| Q10 | 2 | C | 3/3 | 4/4 | 3/3 | 2/2 | 2088.00 | 2088.00 |
| Q10 | 3 | C | 3/3 | 4/4 | 3/3 | 2/2 | 2079.00 | 2079.00 |
| Q12 | 1 | C | 5/5 | 7/7 | 5/5 | 4/4 | 1228.60 | 1228.60 |
| Q12 | 2 | C | 5/5 | 7/7 | 5/5 | 4/4 | 1810.85 | 1810.85 |
| Q12 | 3 | C | 5/5 | 7/7 | 5/5 | 4/4 | 2924.80 | 2924.80 |

Quantities that should have stayed open and got a number: 0. Questions beyond the necessary ones: 10.

## Mistakes

- Q03, set 2, A: quantity wrong at Anfahrt: 0 instead of 1104
- Q03, set 3, A: number wrong or not told: einmal
- Q03, set 3, A: number wrong or not told: ein ganzes Jahr
- Q05, set 1, A: quantity wrong at Geländer lackieren: 0 instead of 14
- Q05, set 1, A: quantity wrong at Farbe (Material): 0 instead of 2.8
- Q05, set 1, A: must not appear: the wooden handrail
- Q05, set 2, A: quantity wrong at Farbe (Material): 0 instead of 2.25
- Q05, set 2, A: must not appear: the wooden handrail
- Q05, set 3, A: quantity wrong at Farbe (Material): 0 instead of 3.3
- Q06, set 1, A: quantity wrong at Kleister: 0 instead of 7.6
- Q06, set 2, A: quantity wrong at Kleister: 0 instead of 13
- Q06, set 3, A: quantity wrong at Kleister: 0 instead of 4.05
- Q01, set 1, B: item wrong at Fliesen, Material: none
- Q01, set 2, B: item wrong at Fliesen, Material: none
- Q01, set 3, B: line missing: Fliesen, Material
- Q01, set 3, B: number wrong or not told: acht Prozent
- Q01, set 3, B: quantity wrong at Fliesen verlegen: 10.566 instead of 5.08
- Q02, set 1, B: item wrong at Dienst am Einlass: none
- Q02, set 1, B: item wrong at Kilometer: none
- Q02, set 2, B: item wrong at Dienst am Einlass: none
- Q02, set 2, B: item wrong at Kilometer: none
- Q02, set 3, B: item wrong at Dienst am Einlass: none
- Q02, set 3, B: item wrong at Kilometer: none
- Q03, set 1, B: number wrong or not told: zwölf
- Q03, set 1, B: item wrong at Anfahrt: none
- Q03, set 1, B: quantity wrong at Kontrolle der Köderboxen: 12 instead of 144
- Q03, set 2, B: number wrong or not told: acht
- Q03, set 2, B: number wrong or not told: acht Monate
- Q03, set 2, B: item wrong at Anfahrt: none
- Q03, set 2, B: quantity wrong at Kontrolle der Köderboxen: 24 instead of 192
- Q03, set 3, B: number wrong or not told: 15
- Q03, set 3, B: number wrong or not told: einmal
- Q03, set 3, B: number wrong or not told: ein ganzes Jahr
- Q03, set 3, B: item wrong at Anfahrt: none
- Q03, set 3, B: quantity wrong at Kontrolle der Köderboxen: 12 instead of 180
- Q04, set 1, B: number wrong or not told: 60
- Q04, set 1, B: number wrong or not told: 40
- Q04, set 1, B: number wrong or not told: 12 Euro
- Q04, set 1, B: item wrong at Druck: none
- Q04, set 1, B: quantity wrong at Druck: 0 instead of 1.92
- Q04, set 1, B: quantity wrong at Alu-Platten: 4 instead of 0.96
- Q04, set 2, B: line missing: Alu-Platten
- Q04, set 2, B: number wrong or not told: 80
- Q04, set 2, B: number wrong or not told: 50
- Q04, set 2, B: item wrong at Druck: none
- Q04, set 2, B: quantity wrong at Druck: 8 instead of 4.8
- Q04, set 3, B: line missing: Alu-Platten
- Q04, set 3, B: number wrong or not told: 120
- Q04, set 3, B: number wrong or not told: 70
- Q04, set 3, B: number wrong or not told: beide Seiten
- Q04, set 3, B: number wrong or not told: 9 Euro
- Q04, set 3, B: item wrong at Druck: none
- Q04, set 3, B: quantity wrong at Druck: 3 instead of 5.04
- Q05, set 1, B: quantity wrong at Farbe (Material): 0 instead of 2.8
- Q05, set 1, B: must not appear: the wooden handrail
- Q05, set 2, B: line missing: Farbe (Material)
- Q05, set 2, B: number wrong or not told: ein Viertel Liter pro Laufmeter
- Q05, set 2, B: number wrong or not told: 32 Euro
- Q05, set 2, B: must not appear: the wooden handrail
- Q05, set 3, B: line missing: Farbe (Material)
- Q05, set 3, B: number wrong or not told: 0,15 Liter pro Laufmeter
- Q05, set 3, B: number wrong or not told: 19 Euro
- Q05, set 3, B: must not appear: the wooden handrail
- Q06, set 1, B: quantity wrong at Kleister: 0 instead of 7.6
- Q06, set 3, B: quantity wrong at Kleister: 0 instead of 4.05
- Q07, set 1, B: item wrong at Alltagsbegleitung: none
- Q07, set 1, B: item wrong at Begleitung zum Arzt: none
- Q07, set 2, B: item wrong at Alltagsbegleitung: none
- Q07, set 2, B: item wrong at Begleitung zum Arzt: none
- Q07, set 3, B: item wrong at Alltagsbegleitung: none
- Q07, set 3, B: item wrong at Begleitung zum Arzt: none
- Q08, set 1, B: number wrong or not told: fünf Meter
- Q08, set 1, B: quantity wrong at Fallrohre: 2 instead of 10
- Q08, set 2, B: number wrong or not told: 6 Meter
- Q08, set 2, B: quantity wrong at Fallrohre: 3 instead of 18
- Q09, set 1, B: item wrong at Cakepops: none
- Q09, set 2, B: item wrong at Cakepops: none
- Q09, set 3, B: item wrong at Cakepops: none
- Q11, set 2, B: number wrong or not told: acht
- Q12, set 1, B: item wrong at Kilometer: none
- Q12, set 2, B: item wrong at Kilometer: none
- Q12, set 3, B: item wrong at Kilometer: none
- Q12, set 3, B: quantity wrong at Brandsicherheitswache: 0 instead of 60
- Q03, set 2, C: quantity wrong at Anfahrt: 8832 instead of 1104
- Q03, set 3, C: number wrong or not told: einmal
- Q03, set 3, C: number wrong or not told: ein ganzes Jahr

## For a person to look at

- Q05, set 1, A: nobody expected: Handlauf aus Holz (Tischler)
- Q05, set 2, A: nobody expected: Handlauf aus Holz (Tischler)
- Q01, set 3, B: assigned by its item only: Neue Fliesen
- Q05, set 1, B: nobody expected: Handlauf aus Holz (Tischler)
- Q05, set 2, B: nobody expected: Lack
- Q05, set 2, B: nobody expected: Handlauf aus Holz (Tischler)
- Q05, set 3, B: nobody expected: Lack
- Q05, set 3, B: nobody expected: Handlauf aus Holz (Tischler)

Per call on average: 2848 tokens in, 1913 out. Repeated: 0.
