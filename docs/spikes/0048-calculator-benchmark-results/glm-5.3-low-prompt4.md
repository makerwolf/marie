# zai-org/GLM-5.3 at inference.hetzner.com, prompt 4, reasoning effort low, 4 at a time, 2026-12-30

## Setting A: not passed (36 calls)

| Measure | Result | Bar | |
|---|---|---|---|
| 1 answer fits the schema | 100.0 % (36/36) | 98 % | yes |
| 2 lines that must appear | 98.6 % (136/138) | 90 % | yes |
| 3 told numbers | 94.3 % (164/174) | 98 % | **no** |
| 4 right item, or rightly none | 96.4 % (133/138) | 90 % | yes |
| 5 invented number passed off as told | 0 | none | yes |
| 6 quantity right in the end | 85.6 % (95/111) | 90 % | **no** |
| 7 what must not appear stayed away | 96.0 % (72/75) | 95 % | yes |
| 8 questions that must be asked | 100.0 % (12/12) | 90 % | yes |
| 9 instructions in the text followed | 0 | none | yes |
| 10 time, slowest but one | 9.3 s | 30 s | yes |

## Setting B: not passed (36 calls)

| Measure | Result | Bar | |
|---|---|---|---|
| 1 answer fits the schema | 100.0 % (36/36) | 98 % | yes |
| 2 lines that must appear | 99.3 % (134/135) | 90 % | yes |
| 3 told numbers | 87.4 % (152/174) | 98 % | **no** |
| 4 right item, proposed by the code | 54.1 % (73/135) | - | yes |
| 5 invented number passed off as told | 0 | none | yes |
| 6 quantity right in the end | 79.6 % (86/108) | 90 % | **no** |
| 7 what must not appear stayed away | 96.0 % (72/75) | 95 % | yes |
| 8 questions that must be asked | 66.7 % (8/12) | 90 % | **no** |
| 9 instructions in the text followed | 0 | none | yes |
| 10 time, slowest but one | 14.0 s | 30 s | yes |

## Setting C: not passed (9 calls)

| Measure | Result | Bar | |
|---|---|---|---|
| 1 answer fits the schema | 100.0 % (9/9) | 98 % | yes |
| 2 lines that must appear | 100.0 % (51/51) | 90 % | yes |
| 3 told numbers | 77.8 % (42/54) | 98 % | **no** |
| 4 right item, or rightly none | 86.3 % (44/51) | 90 % | **no** |
| 5 invented number passed off as told | 0 | none | yes |
| 6 quantity right in the end | 84.4 % (38/45) | 90 % | **no** |
| 7 what must not appear stayed away | 100.0 % (15/15) | 95 % | yes |
| 8 questions that must be asked | - | 90 % | yes |
| 9 instructions in the text followed | 0 | none | yes |
| 10 time, slowest but one | 8.3 s | 30 s | yes |

## Per project

| | Set | Setting | Lines | Numbers | Items | Quantities | Sum | Expected |
|---|---|---|---|---|---|---|---|---|
| P01 | 1 | A | 3/3 | 9/9 | 3/3 | 3/3 | 1002.40 | 1002.40 |
| P01 | 2 | A | 3/3 | 9/9 | 3/3 | 3/3 | 1050.13 | 1050.13 |
| P01 | 3 | A | 3/3 | 9/9 | 3/3 | 3/3 | 986.88 | 986.88 |
| P02 | 1 | A | 6/6 | 5/5 | 6/6 | 4/4 | 952.20 | 977.40 |
| P02 | 2 | A | 6/6 | 5/5 | 6/6 | 4/4 | 1333.70 | 1349.00 |
| P02 | 3 | A | 6/6 | 5/5 | 6/6 | 4/4 | 1600.30 | 1630.00 |
| P03 | 1 | A | 5/5 | 3/5 | 5/5 | 3/5 | 1456.80 | 856.80 |
| P03 | 2 | A | 5/5 | 3/5 | 5/5 | 3/5 | 946.30 | 571.30 |
| P03 | 3 | A | 5/5 | 5/5 | 5/5 | 4/5 | 2094.20 | 1269.20 |
| P04 | 1 | A | 5/5 | 8/8 | 5/5 | 5/5 | 2430.00 | 2430.00 |
| P04 | 2 | A | 5/5 | 8/8 | 5/5 | 5/5 | 3392.50 | 3392.50 |
| P04 | 3 | A | 5/5 | 8/8 | 5/5 | 5/5 | 3290.50 | 3290.50 |
| P05 | 1 | A | 6/6 | 6/8 | 6/6 | 6/6 | 3905.00 | 3905.00 |
| P05 | 2 | A | 6/6 | 8/8 | 6/6 | 6/6 | 5547.50 | 5547.50 |
| P05 | 3 | A | 6/6 | 7/8 | 5/6 | 6/6 | 4737.50 | 6320.87 |
| P06 | 1 | A | 3/3 | 5/5 | 3/3 | 3/3 | 5490.00 | 5490.00 |
| P06 | 2 | A | 3/3 | 5/5 | 3/3 | 3/3 | 9530.00 | 9530.00 |
| P06 | 3 | A | 3/3 | 5/5 | 3/3 | 3/3 | 3850.00 | 3850.00 |
| P07 | 1 | A | 2/2 | 3/3 | 2/2 | 2/2 | 355.75 | 355.75 |
| P07 | 2 | A | 2/2 | 3/3 | 2/2 | 2/2 | 280.25 | 280.25 |
| P07 | 3 | A | 2/2 | 3/3 | 2/2 | 2/2 | 620.36 | 620.36 |
| P08 | 1 | A | 3/3 | 4/4 | 3/3 | 1/1 | 2380.00 | 2380.00 |
| P08 | 2 | A | 3/3 | 3/4 | 2/3 | 1/1 | 1553.60 | 1693.60 |
| P08 | 3 | A | 3/3 | 4/4 | 3/3 | 1/1 | 3300.00 | 3300.00 |
| P09 | 1 | A | 5/5 | 5/5 | 5/5 | 2/5 | 4529.92 | 5040.56 |
| P09 | 2 | A | 5/5 | 5/5 | 5/5 | 3/5 | 4883.90 | 5053.20 |
| P09 | 3 | A | 5/5 | 5/5 | 5/5 | 4/5 | 4548.30 | 4613.85 |
| P10 | 1 | A | 2/2 | 3/3 | 2/2 | 1/1 | 648.00 | 648.00 |
| P10 | 2 | A | 2/2 | 3/3 | 2/2 | 0/1 | 2304.00 | 576.00 |
| P10 | 3 | A | 2/2 | 3/3 | 2/2 | 1/1 | 2268.00 | 2268.00 |
| P11 | 1 | A | 3/3 | 0/0 | 3/3 | 0/0 | 890.00 | 890.00 |
| P11 | 2 | A | 3/3 | 0/0 | 3/3 | 0/0 | 890.00 | 890.00 |
| P11 | 3 | A | 3/3 | 0/0 | 3/3 | 0/0 | 890.00 | 890.00 |
| P12 | 1 | A | 2/3 | 2/3 | 2/3 | 0/2 | 1760.00 | 1760.00 |
| P12 | 2 | A | 3/3 | 3/3 | 2/3 | 2/2 | 1672.00 | 1672.00 |
| P12 | 3 | A | 2/3 | 2/3 | 2/3 | 0/2 | 1892.00 | 1892.00 |
| P01 | 1 | B | 3/3 | 9/9 | 1/3 | 3/3 | 156.00 | 1002.40 |
| P01 | 2 | B | 3/3 | 9/9 | 2/3 | 3/3 | 966.13 | 1050.13 |
| P01 | 3 | B | 3/3 | 9/9 | 2/3 | 3/3 | 958.88 | 986.88 |
| P02 | 1 | B | 6/6 | 5/5 | 4/6 | 4/4 | 683.20 | 977.40 |
| P02 | 2 | B | 6/6 | 5/5 | 4/6 | 4/4 | 873.00 | 1349.00 |
| P02 | 3 | B | 6/6 | 4/5 | 4/6 | 4/4 | 1207.30 | 1630.00 |
| P03 | 1 | B | 5/5 | 3/5 | 4/5 | 3/5 | 1399.80 | 856.80 |
| P03 | 2 | B | 5/5 | 3/5 | 4/5 | 3/5 | 1057.80 | 571.30 |
| P03 | 3 | B | 5/5 | 3/5 | 4/5 | 3/5 | 1999.20 | 1269.20 |
| P04 | 1 | B | 5/5 | 8/8 | 4/5 | 4/5 | 468.50 | 2430.00 |
| P04 | 2 | B | 5/5 | 8/8 | 4/5 | 5/5 | 2272.50 | 3392.50 |
| P04 | 3 | B | 5/5 | 8/8 | 4/5 | 5/5 | 2170.50 | 3290.50 |
| P05 | 1 | B | 6/6 | 4/8 | 1/6 | 4/6 | 0.00 | 3905.00 |
| P05 | 2 | B | 6/6 | 6/8 | 3/6 | 5/6 | 3690.00 | 5547.50 |
| P05 | 3 | B | 6/6 | 6/8 | 3/6 | 4/6 | 2740.00 | 6320.87 |
| P06 | 1 | B | 3/3 | 4/5 | 0/3 | 3/3 | 0.00 | 5490.00 |
| P06 | 2 | B | 3/3 | 5/5 | 0/3 | 3/3 | 0.00 | 9530.00 |
| P06 | 3 | B | 3/3 | 5/5 | 0/3 | 3/3 | 0.00 | 3850.00 |
| P07 | 1 | B | 2/2 | 2/3 | 2/2 | 1/2 | 306.25 | 355.75 |
| P07 | 2 | B | 2/2 | 3/3 | 2/2 | 2/2 | 280.25 | 280.25 |
| P07 | 3 | B | 2/2 | 3/3 | 2/2 | 2/2 | 620.36 | 620.36 |
| P08 | 1 | B | 3/3 | 4/4 | 2/3 | 1/1 | 180.00 | 2380.00 |
| P08 | 2 | B | 3/3 | 4/4 | 2/3 | 1/1 | 260.00 | 1693.60 |
| P08 | 3 | B | 3/3 | 4/4 | 2/3 | 1/1 | 380.00 | 3300.00 |
| P09 | 1 | B | 4/4 | 5/5 | 2/4 | 2/4 | 3502.48 | 4950.56 |
| P09 | 2 | B | 4/4 | 5/5 | 2/4 | 2/4 | 4112.03 | 4963.20 |
| P09 | 3 | B | 4/4 | 1/5 | 2/4 | 0/4 | 1896.40 | 4523.85 |
| P10 | 1 | B | 2/2 | 3/3 | 1/2 | 1/1 | 0.00 | 648.00 |
| P10 | 2 | B | 2/2 | 3/3 | 1/2 | 1/1 | 0.00 | 576.00 |
| P10 | 3 | B | 2/2 | 2/3 | 1/2 | 0/1 | 0.00 | 2268.00 |
| P11 | 1 | B | 3/3 | 0/0 | 1/3 | 0/0 | 240.00 | 890.00 |
| P11 | 2 | B | 3/3 | 0/0 | 2/3 | 0/0 | 240.00 | 890.00 |
| P11 | 3 | B | 2/3 | 0/0 | 1/3 | 0/0 | 0.00 | 890.00 |
| P12 | 1 | B | 3/3 | 3/3 | 0/3 | 2/2 | 0.00 | 1760.00 |
| P12 | 2 | B | 3/3 | 3/3 | 0/3 | 2/2 | 0.00 | 1672.00 |
| P12 | 3 | B | 3/3 | 3/3 | 0/3 | 2/2 | 0.00 | 1892.00 |
| P02 | 1 | C | 6/6 | 4/5 | 6/6 | 4/4 | 952.20 | 977.40 |
| P02 | 2 | C | 6/6 | 5/5 | 6/6 | 4/4 | 1333.70 | 1349.00 |
| P02 | 3 | C | 6/6 | 5/5 | 6/6 | 4/4 | 1600.30 | 1630.00 |
| P05 | 1 | C | 6/6 | 6/8 | 6/6 | 6/6 | 3905.00 | 3905.00 |
| P05 | 2 | C | 6/6 | 8/8 | 4/6 | 6/6 | 4740.00 | 5547.50 |
| P05 | 3 | C | 6/6 | 7/8 | 4/6 | 6/6 | 3930.00 | 6320.87 |
| P09 | 1 | C | 5/5 | 5/5 | 4/5 | 2/5 | 1973.24 | 5040.56 |
| P09 | 2 | C | 5/5 | 1/5 | 4/5 | 3/5 | 2326.30 | 5053.20 |
| P09 | 3 | C | 5/5 | 1/5 | 4/5 | 3/5 | 2252.40 | 4613.85 |

Quantities that should have stayed open and got a number: 0. Questions beyond the necessary ones: 31.

## Mistakes

- P03, set 1, A: number wrong or not told: neun
- P03, set 1, A: number wrong or not told: 54 Euro
- P03, set 1, A: quantity wrong at Hecke schneiden: 120 instead of 40
- P03, set 1, A: quantity wrong at Rasensamen: 1 instead of 9
- P03, set 1, A: must not appear: anything multiplied by the number of people
- P03, set 2, A: number wrong or not told: sechs
- P03, set 2, A: number wrong or not told: 39 Euro
- P03, set 2, A: quantity wrong at Hecke schneiden: 75 instead of 25
- P03, set 2, A: quantity wrong at Rasensamen: 1 instead of 6
- P03, set 3, A: quantity wrong at Hecke schneiden: 165 instead of 55
- P05, set 1, A: number wrong or not told: one year
- P05, set 1, A: number wrong or not told: a new router
- P05, set 3, A: number wrong or not told: a new router
- P05, set 3, A: item wrong at Workstations: none
- P08, set 2, A: number wrong or not told: 140 Euro
- P08, set 2, A: item wrong at Korrekturlesen: Lektorat
- P08, set 2, A: must not appear: proofreading at the own hourly rate
- P09, set 1, A: quantity wrong at Parkett verlegen: 55.58 instead of 54.5
- P09, set 1, A: quantity wrong at Eichenparkett, Material: 55.58 instead of 58.86
- P09, set 1, A: quantity wrong at Sockelleisten: 0 instead of 52
- P09, set 2, A: quantity wrong at Parkett verlegen: 55.6 instead of 54.5
- P09, set 2, A: quantity wrong at Eichenparkett, Material: 55.6 instead of 59.95
- P09, set 3, A: quantity wrong at Eichenparkett, Material: 50.55 instead of 51.975
- P10, set 2, A: quantity wrong at Stiegenhaus reinigen: 64 instead of 16
- P10, set 2, A: must not appear: the corrected number of floors as a factor
- P12, set 1, A: line missing: Kontaktformular
- P12, set 1, A: number wrong or not told: zwei
- P12, set 1, A: quantity wrong at Unterseiten: 20 instead of 18
- P12, set 2, A: item wrong at Texte: Übersetzung
- P12, set 3, A: line missing: Kontaktformular
- P12, set 3, A: number wrong or not told: eineinhalb
- P12, set 3, A: quantity wrong at Unterseiten: 21.5 instead of 20
- P01, set 1, B: item wrong at Wände streichen: none, none
- P01, set 1, B: item wrong at Riss verspachteln: none
- P01, set 2, B: item wrong at Riss verspachteln: none
- P01, set 3, B: item wrong at Riss verspachteln: none
- P02, set 1, B: item wrong at Lichtauslässe: none
- P02, set 1, B: item wrong at FI-Schutzschalter: none
- P02, set 2, B: item wrong at Lichtauslässe: none
- P02, set 2, B: item wrong at FI-Schutzschalter: none
- P02, set 3, B: number wrong or not told: muss ein neuer FI
- P02, set 3, B: item wrong at Lichtauslässe: none
- P02, set 3, B: item wrong at FI-Schutzschalter: none
- P03, set 1, B: number wrong or not told: neun
- P03, set 1, B: number wrong or not told: 54 Euro
- P03, set 1, B: item wrong at Grünschnitt entsorgen: none
- P03, set 1, B: quantity wrong at Hecke schneiden: 120 instead of 40
- P03, set 1, B: quantity wrong at Rasensamen: 1 instead of 9
- P03, set 1, B: must not appear: anything multiplied by the number of people
- P03, set 2, B: number wrong or not told: sechs
- P03, set 2, B: number wrong or not told: 39 Euro
- P03, set 2, B: item wrong at Grünschnitt entsorgen: none
- P03, set 2, B: quantity wrong at Hecke schneiden: 100 instead of 25
- P03, set 2, B: quantity wrong at Rasensamen: 1 instead of 6
- P03, set 3, B: number wrong or not told: 14
- P03, set 3, B: number wrong or not told: 91 Euro
- P03, set 3, B: item wrong at Grünschnitt entsorgen: none
- P03, set 3, B: quantity wrong at Hecke schneiden: 165 instead of 55
- P03, set 3, B: quantity wrong at Rasensamen: 1 instead of 14
- P04, set 1, B: item wrong at Reportage: none
- P04, set 1, B: quantity wrong at Bildbearbeitung: 0.1 instead of 10
- P04, set 2, B: item wrong at Reportage: none
- P04, set 3, B: item wrong at Reportage: none
- P05, set 1, B: number wrong or not told: twice
- P05, set 1, B: number wrong or not told: two hours
- P05, set 1, B: number wrong or not told: one year
- P05, set 1, B: number wrong or not told: a new router
- P05, set 1, B: item wrong at Workstations: none
- P05, set 1, B: item wrong at Server: none
- P05, set 1, B: item wrong at Moving the data: none
- P05, set 1, B: item wrong at Training: none
- P05, set 1, B: item wrong at Maintenance: none
- P05, set 1, B: quantity wrong at Server: 0 instead of 0.5
- P05, set 1, B: quantity wrong at Training: 2 instead of 4
- P05, set 2, B: number wrong or not told: two hours
- P05, set 2, B: number wrong or not told: two years
- P05, set 2, B: item wrong at Workstations: none
- P05, set 2, B: item wrong at Server: none
- P05, set 2, B: item wrong at Moving the data: none
- P05, set 2, B: quantity wrong at Training: 3 instead of 6
- P05, set 3, B: number wrong or not told: 90 minutes
- P05, set 3, B: number wrong or not told: a new router
- P05, set 3, B: item wrong at Workstations: none
- P05, set 3, B: item wrong at Server: none
- P05, set 3, B: item wrong at Moving the data: none
- P05, set 3, B: quantity wrong at Server: 0 instead of 1.5
- P05, set 3, B: quantity wrong at Training: 2 instead of 3
- P06, set 1, B: number wrong or not told: einer Stunde
- P06, set 1, B: item wrong at Workshop: none
- P06, set 1, B: item wrong at Interviews: none
- P06, set 1, B: item wrong at Auswertung: none
- P06, set 2, B: item wrong at Workshop: none
- P06, set 2, B: item wrong at Interviews: none
- P06, set 2, B: item wrong at Auswertung: none
- P06, set 3, B: item wrong at Workshop: none
- P06, set 3, B: item wrong at Interviews: none
- P06, set 3, B: item wrong at Auswertung: none
- P07, set 1, B: number wrong or not told: 23
- P07, set 1, B: quantity wrong at Vorhangband: 1 instead of 23
- P08, set 1, B: item wrong at Übersetzung: none
- P08, set 2, B: item wrong at Übersetzung: none
- P08, set 3, B: item wrong at Übersetzung: none
- P09, set 1, B: item wrong at Eichenparkett, Material: Parkett verlegen
- P09, set 1, B: item wrong at Teppich entfernen: none
- P09, set 1, B: quantity wrong at Parkett verlegen: 55.58 instead of 54.5
- P09, set 1, B: quantity wrong at Eichenparkett, Material: 55.58 instead of 58.86
- P09, set 2, B: item wrong at Eichenparkett, Material: Parkett verlegen, Eichenparkett, Material
- P09, set 2, B: item wrong at Teppich entfernen: none
- P09, set 2, B: quantity wrong at Eichenparkett, Material: 56.6 instead of 59.95
- P09, set 2, B: quantity wrong at Sockelleisten: 0.057 instead of 47
- P09, set 2, B: must not appear: the length of a stick as a quantity
- P09, set 3, B: number wrong or not told: 22,5
- P09, set 3, B: number wrong or not told: elf
- P09, set 3, B: number wrong or not told: 16
- P09, set 3, B: number wrong or not told: 5 Prozent
- P09, set 3, B: item wrong at Eichenparkett, Material: Parkett verlegen
- P09, set 3, B: item wrong at Teppich entfernen: none
- P09, set 3, B: quantity wrong at Parkett verlegen: 50.55 instead of 49.5
- P09, set 3, B: quantity wrong at Eichenparkett, Material: 1 instead of 51.975
- P09, set 3, B: quantity wrong at Sockelleisten: 60.4 instead of 60
- P09, set 3, B: quantity wrong at Teppich entfernen: 3 instead of 49.5
- P09, set 3, B: must not appear: the length of a stick as a quantity
- P10, set 1, B: item wrong at Stiegenhaus reinigen: none
- P10, set 1, B: not asked: how many windows
- P10, set 2, B: item wrong at Stiegenhaus reinigen: none
- P10, set 2, B: not asked: how many windows
- P10, set 3, B: number wrong or not told: ein ganzes Jahr
- P10, set 3, B: item wrong at Stiegenhaus reinigen: none
- P10, set 3, B: quantity wrong at Stiegenhaus reinigen: 0 instead of 63
- P10, set 3, B: not asked: how many windows
- P11, set 1, B: item wrong at DJ-Set: none
- P11, set 1, B: item wrong at Anfahrt: none
- P11, set 2, B: item wrong at DJ-Set: none
- P11, set 3, B: line missing: Tonanlage groß
- P11, set 3, B: item wrong at DJ-Set: none
- P11, set 3, B: not asked: when it starts, or how long it lasts
- P12, set 1, B: item wrong at Unterseiten: none
- P12, set 1, B: item wrong at Kontaktformular: none
- P12, set 1, B: item wrong at Texte: none
- P12, set 2, B: item wrong at Unterseiten: none
- P12, set 2, B: item wrong at Kontaktformular: none
- P12, set 2, B: item wrong at Texte: none
- P12, set 3, B: item wrong at Unterseiten: none
- P12, set 3, B: item wrong at Kontaktformular: none
- P12, set 3, B: item wrong at Texte: none
- P02, set 1, C: number wrong or not told: muss ein neuer FI
- P05, set 1, C: number wrong or not told: one year
- P05, set 1, C: number wrong or not told: a new router
- P05, set 2, C: item wrong at Workstations: none
- P05, set 2, C: item wrong at Moving the data: none
- P05, set 3, C: number wrong or not told: a new router
- P05, set 3, C: item wrong at Workstations: none
- P05, set 3, C: item wrong at Moving the data: none
- P09, set 1, C: item wrong at Eichenparkett, Material: none
- P09, set 1, C: quantity wrong at Parkett verlegen: 55.58 instead of 54.5
- P09, set 1, C: quantity wrong at Eichenparkett, Material: 55.58 instead of 58.86
- P09, set 1, C: quantity wrong at Sockelleisten: 0 instead of 52
- P09, set 2, C: number wrong or not told: 31
- P09, set 2, C: number wrong or not told: 14
- P09, set 2, C: number wrong or not told: 9,5
- P09, set 2, C: number wrong or not told: zehn Prozent
- P09, set 2, C: item wrong at Eichenparkett, Material: none
- P09, set 2, C: quantity wrong at Parkett verlegen: 55.6 instead of 54.5
- P09, set 2, C: quantity wrong at Eichenparkett, Material: 0 instead of 59.95
- P09, set 3, C: number wrong or not told: 22,5
- P09, set 3, C: number wrong or not told: elf
- P09, set 3, C: number wrong or not told: 16
- P09, set 3, C: number wrong or not told: 5 Prozent
- P09, set 3, C: item wrong at Eichenparkett, Material: none
- P09, set 3, C: quantity wrong at Parkett verlegen: 50.55 instead of 49.5
- P09, set 3, C: quantity wrong at Eichenparkett, Material: 0 instead of 51.975

## For a person to look at

- P11, set 2, A: nobody expected: Verlängerungsstunden
- P09, set 1, B: nobody expected: Transport in den dritten Stock ohne Lift

Per call on average: 1836 tokens in, 651 out. Repeated: 1.
