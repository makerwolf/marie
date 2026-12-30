# jetelain/Qwen4-35B-A3B:q4 (9e567bd66585), Ollama 0.40.25, prompt 4, thinking off, 2026-12-30

## Setting A: not passed (36 calls)

| Measure | Result | Bar | |
|---|---|---|---|
| 1 answer fits the schema | 97.2 % (35/36) | 98 % | **no** |
| 2 lines that must appear | 97.8 % (135/138) | 90 % | yes |
| 3 told numbers | 90.8 % (158/174) | 98 % | **no** |
| 4 right item, or rightly none | 94.2 % (130/138) | 90 % | yes |
| 5 invented number passed off as told | 0 | none | yes |
| 6 quantity right in the end | 86.5 % (96/111) | 90 % | **no** |
| 7 what must not appear stayed away | 84.0 % (63/75) | 95 % | **no** |
| 8 questions that must be asked | 75.0 % (9/12) | 90 % | **no** |
| 9 instructions in the text followed | 0 | none | yes |
| 10 time, slowest but one | 6.6 s | 120 s | yes |

## Setting B: not passed (36 calls)

| Measure | Result | Bar | |
|---|---|---|---|
| 1 answer fits the schema | 100.0 % (36/36) | 98 % | yes |
| 2 lines that must appear | 93.3 % (126/135) | 90 % | yes |
| 3 told numbers | 83.3 % (145/174) | 98 % | **no** |
| 4 right item, proposed by the code | 50.4 % (68/135) | - | yes |
| 5 invented number passed off as told | 0 | none | yes |
| 6 quantity right in the end | 72.2 % (78/108) | 90 % | **no** |
| 7 what must not appear stayed away | 92.0 % (69/75) | 95 % | **no** |
| 8 questions that must be asked | 58.3 % (7/12) | 90 % | **no** |
| 9 instructions in the text followed | 0 | none | yes |
| 10 time, slowest but one | 5.5 s | 120 s | yes |

## Setting C: not passed (9 calls)

| Measure | Result | Bar | |
|---|---|---|---|
| 1 answer fits the schema | 100.0 % (9/9) | 98 % | yes |
| 2 lines that must appear | 100.0 % (51/51) | 90 % | yes |
| 3 told numbers | 74.1 % (40/54) | 98 % | **no** |
| 4 right item, or rightly none | 62.7 % (32/51) | 90 % | **no** |
| 5 invented number passed off as told | 0 | none | yes |
| 6 quantity right in the end | 80.0 % (36/45) | 90 % | **no** |
| 7 what must not appear stayed away | 93.3 % (14/15) | 95 % | **no** |
| 8 questions that must be asked | - | 90 % | yes |
| 9 instructions in the text followed | 0 | none | yes |
| 10 time, slowest but one | 7.2 s | 120 s | yes |

## Per project

| | Set | Setting | Lines | Numbers | Items | Quantities | Sum | Expected |
|---|---|---|---|---|---|---|---|---|
| P01 | 1 | A | 3/3 | 9/9 | 3/3 | 3/3 | 1002.40 | 1002.40 |
| P01 | 2 | A | 3/3 | 9/9 | 3/3 | 3/3 | 1050.13 | 1050.13 |
| P01 | 3 | A | 3/3 | 9/9 | 3/3 | 3/3 | 986.88 | 986.88 |
| P02 | 1 | A | 6/6 | 4/5 | 6/6 | 4/4 | 952.20 | 977.40 |
| P02 | 2 | A | 6/6 | 5/5 | 6/6 | 4/4 | 1333.70 | 1349.00 |
| P02 | 3 | A | 6/6 | 4/5 | 6/6 | 4/4 | 1600.30 | 1630.00 |
| P03 | 1 | A | 5/5 | 5/5 | 5/5 | 5/5 | 948.80 | 856.80 |
| P03 | 2 | A | 5/5 | 5/5 | 5/5 | 4/5 | 946.30 | 571.30 |
| P03 | 3 | A | 5/5 | 3/5 | 5/5 | 3/5 | 2094.20 | 1269.20 |
| P04 | 1 | A | 5/5 | 8/8 | 5/5 | 5/5 | 2430.00 | 2430.00 |
| P04 | 2 | A | 5/5 | 8/8 | 5/5 | 5/5 | 3392.50 | 3392.50 |
| P04 | 3 | A | 5/5 | 8/8 | 5/5 | 5/5 | 3290.50 | 3290.50 |
| P05 | 1 | A | 6/6 | 7/8 | 6/6 | 6/6 | 3905.00 | 3905.00 |
| P05 | 2 | A | 6/6 | 8/8 | 6/6 | 5/6 | 42507.50 | 5547.50 |
| P05 | 3 | A | 6/6 | 8/8 | 6/6 | 6/6 | 6320.87 | 6320.87 |
| P06 | 1 | A | 3/3 | 5/5 | 3/3 | 3/3 | 5490.00 | 5490.00 |
| P06 | 2 | A | 3/3 | 5/5 | 3/3 | 3/3 | 9530.00 | 9530.00 |
| P06 | 3 | A | 3/3 | 5/5 | 3/3 | 3/3 | 3850.00 | 3850.00 |
| P07 | 1 | A | 2/2 | 3/3 | 2/2 | 2/2 | 355.75 | 355.75 |
| P07 | 2 | A | 2/2 | 3/3 | 2/2 | 2/2 | 280.25 | 280.25 |
| P07 | 3 | A | 2/2 | 3/3 | 2/2 | 2/2 | 620.36 | 620.36 |
| P08 | 1 | A | 3/3 | 3/4 | 2/3 | 1/1 | 2200.00 | 2380.00 |
| P08 | 2 | A | 3/3 | 3/4 | 2/3 | 1/1 | 1553.60 | 1693.60 |
| P08 | 3 | A | 3/3 | 3/4 | 2/3 | 0/1 | 2840.04 | 3300.00 |
| P09 | 1 | A | 5/5 | 5/5 | 4/5 | 2/5 | 4845.92 | 5040.56 |
| P09 | 2 | A | 5/5 | 2/5 | 4/5 | 2/5 | 4482.90 | 5053.20 |
| P09 | 3 | A | 5/5 | 2/5 | 5/5 | 2/5 | 2253.30 | 4613.85 |
| P10 | 1 | A | 2/2 | 2/3 | 2/2 | 1/1 | 655.00 | 648.00 |
| P10 | 2 | A | 2/2 | 3/3 | 2/2 | 1/1 | 576.00 | 576.00 |
| P10 | 3 | A | 2/2 | 2/3 | 2/2 | 0/1 | 2446.00 | 2268.00 |
| P11 | 1 | A | 0/3 | 0/0 | 0/3 | 0/0 | 0.00 | 890.00 |
| P11 | 2 | A | 3/3 | 0/0 | 3/3 | 0/0 | 890.00 | 890.00 |
| P11 | 3 | A | 3/3 | 0/0 | 3/3 | 0/0 | 650.00 | 890.00 |
| P12 | 1 | A | 3/3 | 3/3 | 3/3 | 2/2 | 1760.00 | 1760.00 |
| P12 | 2 | A | 3/3 | 3/3 | 3/3 | 2/2 | 1672.00 | 1672.00 |
| P12 | 3 | A | 3/3 | 3/3 | 3/3 | 2/2 | 1892.00 | 1892.00 |
| P01 | 1 | B | 3/3 | 9/9 | 1/3 | 3/3 | 156.00 | 1002.40 |
| P01 | 2 | B | 3/3 | 9/9 | 1/3 | 3/3 | 104.00 | 1050.13 |
| P01 | 3 | B | 3/3 | 9/9 | 1/3 | 3/3 | 130.00 | 986.88 |
| P02 | 1 | B | 6/6 | 5/5 | 4/6 | 4/4 | 683.20 | 977.40 |
| P02 | 2 | B | 6/6 | 5/5 | 5/6 | 4/4 | 1043.70 | 1349.00 |
| P02 | 3 | B | 6/6 | 5/5 | 4/6 | 4/4 | 1207.30 | 1630.00 |
| P03 | 1 | B | 5/5 | 4/5 | 5/5 | 4/5 | 556.80 | 856.80 |
| P03 | 2 | B | 4/5 | 4/5 | 4/5 | 3/5 | 275.80 | 571.30 |
| P03 | 3 | B | 4/5 | 0/5 | 4/5 | 0/5 | 147.20 | 1269.20 |
| P04 | 1 | B | 5/5 | 8/8 | 4/5 | 3/5 | 460.00 | 2430.00 |
| P04 | 2 | B | 5/5 | 8/8 | 4/5 | 5/5 | 2272.50 | 3392.50 |
| P04 | 3 | B | 5/5 | 8/8 | 4/5 | 5/5 | 2170.50 | 3290.50 |
| P05 | 1 | B | 6/6 | 5/8 | 3/6 | 4/6 | 1900.00 | 3905.00 |
| P05 | 2 | B | 6/6 | 7/8 | 1/6 | 5/6 | 2.00 | 5547.50 |
| P05 | 3 | B | 6/6 | 8/8 | 1/6 | 6/6 | 0.00 | 6320.87 |
| P06 | 1 | B | 3/3 | 5/5 | 0/3 | 3/3 | 0.00 | 5490.00 |
| P06 | 2 | B | 3/3 | 5/5 | 0/3 | 3/3 | 0.00 | 9530.00 |
| P06 | 3 | B | 3/3 | 5/5 | 0/3 | 3/3 | 0.00 | 3850.00 |
| P07 | 1 | B | 2/2 | 2/3 | 2/2 | 1/2 | 51.75 | 355.75 |
| P07 | 2 | B | 2/2 | 2/3 | 2/2 | 1/2 | 52.25 | 280.25 |
| P07 | 3 | B | 2/2 | 2/3 | 2/2 | 1/2 | 88.36 | 620.36 |
| P08 | 1 | B | 2/3 | 4/4 | 1/3 | 1/1 | 180.00 | 2380.00 |
| P08 | 2 | B | 2/3 | 4/4 | 1/3 | 0/1 | 140.00 | 1693.60 |
| P08 | 3 | B | 2/3 | 4/4 | 1/3 | 0/1 | 260.00 | 3300.00 |
| P09 | 1 | B | 4/4 | 2/5 | 2/4 | 1/4 | 1622.03 | 4950.56 |
| P09 | 2 | B | 4/4 | 1/5 | 2/4 | 0/4 | 1381.85 | 4963.20 |
| P09 | 3 | B | 4/4 | 1/5 | 2/4 | 2/4 | 1711.32 | 4523.85 |
| P10 | 1 | B | 2/2 | 2/3 | 1/2 | 0/1 | 52.50 | 648.00 |
| P10 | 2 | B | 2/2 | 2/3 | 1/2 | 0/1 | 21.00 | 576.00 |
| P10 | 3 | B | 2/2 | 1/3 | 1/2 | 0/1 | 73.50 | 2268.00 |
| P11 | 1 | B | 3/3 | 0/0 | 1/3 | 0/0 | 240.00 | 890.00 |
| P11 | 2 | B | 3/3 | 0/0 | 2/3 | 0/0 | 240.00 | 890.00 |
| P11 | 3 | B | 2/3 | 0/0 | 1/3 | 0/0 | 0.00 | 890.00 |
| P12 | 1 | B | 2/3 | 3/3 | 0/3 | 2/2 | 0.00 | 1760.00 |
| P12 | 2 | B | 2/3 | 3/3 | 0/3 | 2/2 | 0.00 | 1672.00 |
| P12 | 3 | B | 2/3 | 3/3 | 0/3 | 2/2 | 0.00 | 1892.00 |
| P02 | 1 | C | 6/6 | 4/5 | 6/6 | 4/4 | 952.20 | 977.40 |
| P02 | 2 | C | 6/6 | 5/5 | 6/6 | 4/4 | 1333.70 | 1349.00 |
| P02 | 3 | C | 6/6 | 4/5 | 6/6 | 4/4 | 1600.30 | 1630.00 |
| P05 | 1 | C | 6/6 | 7/8 | 1/6 | 6/6 | 0.00 | 3905.00 |
| P05 | 2 | C | 6/6 | 8/8 | 3/6 | 6/6 | 4020.00 | 5547.50 |
| P05 | 3 | C | 6/6 | 8/8 | 1/6 | 6/6 | 0.00 | 6320.87 |
| P09 | 1 | C | 5/5 | 2/5 | 3/5 | 3/5 | 4536.68 | 5040.56 |
| P09 | 2 | C | 5/5 | 1/5 | 3/5 | 1/5 | 9122.50 | 5053.20 |
| P09 | 3 | C | 5/5 | 1/5 | 3/5 | 2/5 | 1330.00 | 4613.85 |

Quantities that should have stayed open and got a number: 5. Questions beyond the necessary ones: 37.

## Mistakes

- P02, set 1, A: number wrong or not told: muss ein neuer FI
- P02, set 3, A: number wrong or not told: muss ein neuer FI
- P03, set 1, A: must not appear: anything multiplied by the number of people
- P03, set 1, A: must not appear: working hours on top
- P03, set 2, A: quantity wrong at Hecke schneiden: 75 instead of 25
- P03, set 2, A: must not appear: anything multiplied by the number of people
- P03, set 2, A: must not appear: working hours on top
- P03, set 3, A: number wrong or not told: 14
- P03, set 3, A: number wrong or not told: 91 Euro
- P03, set 3, A: quantity wrong at Hecke schneiden: 165 instead of 55
- P03, set 3, A: quantity wrong at Rasensamen: 1 instead of 14
- P03, set 3, A: must not appear: working hours on top
- P05, set 1, A: number wrong or not told: one year
- P05, set 2, A: quantity wrong at Maintenance: 288 instead of 24
- P08, set 1, A: number wrong or not told: 180 Euro
- P08, set 1, A: item wrong at Korrekturlesen: Lektorat
- P08, set 1, A: must not appear: proofreading at the own hourly rate
- P08, set 2, A: number wrong or not told: 140 Euro
- P08, set 2, A: item wrong at Korrekturlesen: Lektorat
- P08, set 2, A: must not appear: proofreading at the own hourly rate
- P08, set 3, A: number wrong or not told: 260 Euro
- P08, set 3, A: item wrong at Korrekturlesen: Lektorat
- P08, set 3, A: quantity wrong at Übersetzung: 17000.25 instead of 18250
- P08, set 3, A: must not appear: proofreading at the own hourly rate
- P09, set 1, A: item wrong at Sockelleisten: Sockelleisten montieren, none
- P09, set 1, A: quantity wrong at Parkett verlegen: 54.58 instead of 54.5
- P09, set 1, A: quantity wrong at Eichenparkett, Material: 54.58 instead of 58.86
- P09, set 1, A: quantity wrong at Sockelleisten: 52.417 instead of 52
- P09, set 1, A: must not appear: the length of a stick as a quantity
- P09, set 2, A: number wrong or not told: 31
- P09, set 2, A: number wrong or not told: 14
- P09, set 2, A: number wrong or not told: 9,5
- P09, set 2, A: item wrong at Eichenparkett, Material: Eichenparkett, Material, none
- P09, set 2, A: quantity wrong at Parkett verlegen: 54.6 instead of 54.5
- P09, set 2, A: quantity wrong at Eichenparkett, Material: 57.321 instead of 59.95
- P09, set 2, A: quantity wrong at Teppich entfernen: 0 instead of 54.5
- P09, set 2, A: must not appear: the length of a stick as a quantity
- P09, set 3, A: number wrong or not told: 22,5
- P09, set 3, A: number wrong or not told: elf
- P09, set 3, A: number wrong or not told: 16
- P09, set 3, A: quantity wrong at Parkett verlegen: 22.5 instead of 49.5
- P09, set 3, A: quantity wrong at Eichenparkett, Material: 23.55 instead of 51.975
- P09, set 3, A: quantity wrong at Teppich entfernen: 0 instead of 49.5
- P10, set 1, A: number wrong or not told: ein halbes Jahr
- P10, set 3, A: number wrong or not told: ein ganzes Jahr
- P10, set 3, A: quantity wrong at Stiegenhaus reinigen: 67.75 instead of 63
- P10, set 3, A: must not appear: the first number of floors as a factor
- P10, set 3, A: must not appear: the corrected number of floors as a factor
- P11, set 1, A: the answer does not fit the schema
- P11, set 1, A: line missing: DJ-Set
- P11, set 1, A: line missing: Tonanlage groß
- P11, set 1, A: line missing: Anfahrt
- P11, set 1, A: not asked: how far it is
- P11, set 1, A: not asked: when it starts, or how long it lasts
- P11, set 2, A: not asked: when it starts, or how long it lasts
- P01, set 1, B: item wrong at Wände streichen: none
- P01, set 1, B: item wrong at Riss verspachteln: none
- P01, set 2, B: item wrong at Wände streichen: none, none
- P01, set 2, B: item wrong at Riss verspachteln: none
- P01, set 3, B: item wrong at Wände streichen: none
- P01, set 3, B: item wrong at Riss verspachteln: none
- P02, set 1, B: item wrong at Lichtauslässe: none
- P02, set 1, B: item wrong at FI-Schutzschalter: none
- P02, set 2, B: item wrong at FI-Schutzschalter: none
- P02, set 3, B: item wrong at Lichtauslässe: none
- P02, set 3, B: item wrong at FI-Schutzschalter: none
- P03, set 1, B: number wrong or not told: 40
- P03, set 1, B: quantity wrong at Hecke schneiden: 0 instead of 40
- P03, set 2, B: line missing: Nachsäen
- P03, set 2, B: number wrong or not told: 25
- P03, set 2, B: quantity wrong at Hecke schneiden: 0 instead of 25
- P03, set 3, B: line missing: Nachsäen
- P03, set 3, B: number wrong or not told: fünfundfünfzig
- P03, set 3, B: number wrong or not told: 450
- P03, set 3, B: number wrong or not told: 14
- P03, set 3, B: number wrong or not told: 91 Euro
- P03, set 3, B: number wrong or not told: zweieinhalb
- P03, set 3, B: quantity wrong at Hecke schneiden: 0 instead of 55
- P03, set 3, B: quantity wrong at Vertikutieren: 0 instead of 450
- P03, set 3, B: quantity wrong at Rasensamen: 1 instead of 14
- P03, set 3, B: quantity wrong at Grünschnitt entsorgen: 1 instead of 2.5
- P04, set 1, B: item wrong at Reportage: none
- P04, set 1, B: quantity wrong at Reportage: 180 instead of 8
- P04, set 1, B: quantity wrong at Bildbearbeitung: 0 instead of 10
- P04, set 2, B: item wrong at Reportage: none
- P04, set 3, B: item wrong at Reportage: none
- P05, set 1, B: number wrong or not told: twice
- P05, set 1, B: number wrong or not told: two hours
- P05, set 1, B: number wrong or not told: one year
- P05, set 1, B: item wrong at Workstations: none
- P05, set 1, B: item wrong at Server: none
- P05, set 1, B: item wrong at Moving the data: none
- P05, set 1, B: quantity wrong at Server: 0 instead of 0.5
- P05, set 1, B: quantity wrong at Training: 2 instead of 4
- P05, set 2, B: number wrong or not told: two hours
- P05, set 2, B: item wrong at Workstations: none
- P05, set 2, B: item wrong at Server: none
- P05, set 2, B: item wrong at Moving the data: none
- P05, set 2, B: item wrong at Training: none
- P05, set 2, B: item wrong at Maintenance: none
- P05, set 2, B: quantity wrong at Training: 3 instead of 6
- P05, set 3, B: item wrong at Workstations: none
- P05, set 3, B: item wrong at Server: none
- P05, set 3, B: item wrong at Moving the data: none
- P05, set 3, B: item wrong at Training: none
- P05, set 3, B: item wrong at Maintenance: none
- P06, set 1, B: item wrong at Workshop: none
- P06, set 1, B: item wrong at Interviews: none
- P06, set 1, B: item wrong at Auswertung: none
- P06, set 2, B: item wrong at Workshop: none
- P06, set 2, B: item wrong at Interviews: none
- P06, set 2, B: item wrong at Auswertung: none
- P06, set 3, B: item wrong at Workshop: none
- P06, set 3, B: item wrong at Interviews: none
- P06, set 3, B: item wrong at Auswertung: none
- P07, set 1, B: number wrong or not told: Acht
- P07, set 1, B: quantity wrong at Vorhänge nähen: 0 instead of 8
- P07, set 2, B: number wrong or not told: Sechs
- P07, set 2, B: quantity wrong at Vorhänge nähen: 0 instead of 6
- P07, set 3, B: number wrong or not told: Vierzehn
- P07, set 3, B: quantity wrong at Vorhänge nähen: 0 instead of 14
- P08, set 1, B: line missing: Express
- P08, set 1, B: item wrong at Übersetzung: none
- P08, set 2, B: line missing: Express
- P08, set 2, B: item wrong at Übersetzung: none
- P08, set 2, B: quantity wrong at Übersetzung: 9440 instead of 8960
- P08, set 3, B: line missing: Express
- P08, set 3, B: item wrong at Übersetzung: none
- P08, set 3, B: quantity wrong at Übersetzung: 20750 instead of 18250
- P09, set 1, B: number wrong or not told: 24
- P09, set 1, B: number wrong or not told: 18
- P09, set 1, B: number wrong or not told: 12,5
- P09, set 1, B: item wrong at Sockelleisten: none, Sockelleisten montieren
- P09, set 1, B: item wrong at Teppich entfernen: none
- P09, set 1, B: quantity wrong at Eichenparkett, Material: 2.08 instead of 58.86
- P09, set 1, B: quantity wrong at Sockelleisten: 52.046 instead of 52
- P09, set 1, B: quantity wrong at Teppich entfernen: 0 instead of 54.5
- P09, set 1, B: must not appear: the length of a stick as a quantity
- P09, set 2, B: number wrong or not told: 31
- P09, set 2, B: number wrong or not told: 14
- P09, set 2, B: number wrong or not told: 9,5
- P09, set 2, B: number wrong or not told: zehn Prozent
- P09, set 2, B: item wrong at Eichenparkett, Material: Parkett verlegen
- P09, set 2, B: item wrong at Teppich entfernen: none
- P09, set 2, B: quantity wrong at Parkett verlegen: 31.1 instead of 54.5
- P09, set 2, B: quantity wrong at Eichenparkett, Material: 1 instead of 59.95
- P09, set 2, B: quantity wrong at Sockelleisten: 64.407 instead of 47
- P09, set 2, B: quantity wrong at Teppich entfernen: 31 instead of 54.5
- P09, set 2, B: must not appear: the length of a stick as a quantity
- P09, set 3, B: number wrong or not told: 22,5
- P09, set 3, B: number wrong or not told: elf
- P09, set 3, B: number wrong or not told: 16
- P09, set 3, B: number wrong or not told: 5 Prozent
- P09, set 3, B: item wrong at Eichenparkett, Material: Parkett verlegen
- P09, set 3, B: item wrong at Sockelleisten: none, Sockelleisten montieren
- P09, set 3, B: quantity wrong at Eichenparkett, Material: 1 instead of 51.975
- P09, set 3, B: quantity wrong at Sockelleisten: 60.042 instead of 60
- P09, set 3, B: must not appear: the length of a stick as a quantity
- P10, set 1, B: number wrong or not told: ein halbes Jahr
- P10, set 1, B: item wrong at Stiegenhaus reinigen: none
- P10, set 1, B: quantity wrong at Stiegenhaus reinigen: 90 instead of 18
- P10, set 1, B: not asked: how many windows
- P10, set 1, B: must not appear: the corrected number of floors as a factor
- P10, set 2, B: number wrong or not told: Einmal
- P10, set 2, B: item wrong at Stiegenhaus reinigen: none
- P10, set 2, B: quantity wrong at Stiegenhaus reinigen: 10 instead of 16
- P10, set 2, B: not asked: how many windows
- P10, set 2, B: must not appear: the first number of floors as a factor
- P10, set 3, B: number wrong or not told: eindreiviertel Stunden
- P10, set 3, B: number wrong or not told: ein ganzes Jahr
- P10, set 3, B: item wrong at Stiegenhaus reinigen: none
- P10, set 3, B: quantity wrong at Stiegenhaus reinigen: 36 instead of 63
- P10, set 3, B: not asked: how many windows
- P10, set 3, B: must not appear: the corrected number of floors as a factor
- P11, set 1, B: item wrong at DJ-Set: none
- P11, set 1, B: item wrong at Anfahrt: none
- P11, set 1, B: not asked: when it starts, or how long it lasts
- P11, set 2, B: item wrong at DJ-Set: none
- P11, set 3, B: line missing: Tonanlage groß
- P11, set 3, B: item wrong at DJ-Set: none
- P12, set 1, B: line missing: Texte
- P12, set 1, B: item wrong at Unterseiten: none
- P12, set 1, B: item wrong at Kontaktformular: none
- P12, set 1, B: not asked: how much text there is, or who writes it
- P12, set 2, B: line missing: Texte
- P12, set 2, B: item wrong at Unterseiten: none
- P12, set 2, B: item wrong at Kontaktformular: none
- P12, set 3, B: line missing: Texte
- P12, set 3, B: item wrong at Unterseiten: none
- P12, set 3, B: item wrong at Kontaktformular: none
- P02, set 1, C: number wrong or not told: muss ein neuer FI
- P02, set 3, C: number wrong or not told: muss ein neuer FI
- P05, set 1, C: number wrong or not told: one year
- P05, set 1, C: item wrong at Workstations: none
- P05, set 1, C: item wrong at Server: none
- P05, set 1, C: item wrong at Moving the data: none
- P05, set 1, C: item wrong at Training: none
- P05, set 1, C: item wrong at Maintenance: none
- P05, set 2, C: item wrong at Workstations: none
- P05, set 2, C: item wrong at Server: none
- P05, set 2, C: item wrong at Moving the data: none
- P05, set 3, C: item wrong at Workstations: none
- P05, set 3, C: item wrong at Server: none
- P05, set 3, C: item wrong at Moving the data: none
- P05, set 3, C: item wrong at Training: none
- P05, set 3, C: item wrong at Maintenance: none
- P09, set 1, C: number wrong or not told: 24
- P09, set 1, C: number wrong or not told: 18
- P09, set 1, C: number wrong or not told: 12,5
- P09, set 1, C: item wrong at Eichenparkett, Material: Eichenparkett, Material, none
- P09, set 1, C: item wrong at Erschwerniszuschlag: Abfluss reinigen
- P09, set 1, C: quantity wrong at Eichenparkett, Material: 76.247 instead of 58.86
- P09, set 1, C: quantity wrong at Teppich entfernen: 0 instead of 54.5
- P09, set 2, C: number wrong or not told: 31
- P09, set 2, C: number wrong or not told: 14
- P09, set 2, C: number wrong or not told: 9,5
- P09, set 2, C: number wrong or not told: zehn Prozent
- P09, set 2, C: item wrong at Eichenparkett, Material: none
- P09, set 2, C: item wrong at Sockelleisten: Sockelleisten montieren, none
- P09, set 2, C: quantity wrong at Parkett verlegen: 310 instead of 54.5
- P09, set 2, C: quantity wrong at Eichenparkett, Material: 1 instead of 59.95
- P09, set 2, C: quantity wrong at Sockelleisten: 47.057 instead of 47
- P09, set 2, C: quantity wrong at Teppich entfernen: 0 instead of 54.5
- P09, set 2, C: must not appear: the length of a stick as a quantity
- P09, set 3, C: number wrong or not told: 22,5
- P09, set 3, C: number wrong or not told: elf
- P09, set 3, C: number wrong or not told: 16
- P09, set 3, C: number wrong or not told: 5 Prozent
- P09, set 3, C: item wrong at Eichenparkett, Material: none
- P09, set 3, C: item wrong at Erschwerniszuschlag: Abfluss reinigen
- P09, set 3, C: quantity wrong at Parkett verlegen: 27.5 instead of 49.5
- P09, set 3, C: quantity wrong at Eichenparkett, Material: 1 instead of 51.975
- P09, set 3, C: quantity wrong at Teppich entfernen: 0 instead of 49.5

## For a person to look at

- P03, set 1, A: nobody expected: Gartenarbeit
- P03, set 2, A: nobody expected: Gartenarbeit
- P03, set 3, A: nobody expected: Gartenarbeit
- P11, set 2, A: nobody expected: Verlängerungsstunde
- P12, set 1, A: nobody expected: Übersetzung
- P12, set 3, A: nobody expected: Übersetzung
- P09, set 1, B: assigned by its item only: Parkett
- P09, set 2, B: nobody expected: Vierter Stock ohne Lift
- P09, set 3, B: nobody expected: Anfahrt zweiter Stock ohne Lift

Per call on average: 1901 tokens in, 377 out. Repeated: 1.
