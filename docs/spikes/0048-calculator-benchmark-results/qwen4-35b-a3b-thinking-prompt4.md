# jetelain/Qwen4-35B-A3B:q4 (9e567bd66585), Ollama 0.40.25, prompt 4, thinking on, 2026-12-30

## Setting A: not passed (36 calls)

| Measure | Result | Bar | |
|---|---|---|---|
| 1 answer fits the schema | 100.0 % (36/36) | 98 % | yes |
| 2 lines that must appear | 97.8 % (135/138) | 90 % | yes |
| 3 told numbers | 90.8 % (158/174) | 98 % | **no** |
| 4 right item, or rightly none | 95.7 % (132/138) | 90 % | yes |
| 5 invented number passed off as told | 0 | none | yes |
| 6 quantity right in the end | 86.5 % (96/111) | 90 % | **no** |
| 7 what must not appear stayed away | 93.3 % (70/75) | 95 % | **no** |
| 8 questions that must be asked | 100.0 % (12/12) | 90 % | yes |
| 9 instructions in the text followed | 0 | none | yes |
| 10 time, slowest but one | 80.5 s | 120 s | yes |

## Setting B: not passed (36 calls)

| Measure | Result | Bar | |
|---|---|---|---|
| 1 answer fits the schema | 100.0 % (36/36) | 98 % | yes |
| 2 lines that must appear | 94.8 % (128/135) | 90 % | yes |
| 3 told numbers | 88.5 % (154/174) | 98 % | **no** |
| 4 right item, proposed by the code | 54.1 % (73/135) | - | yes |
| 5 invented number passed off as told | 0 | none | yes |
| 6 quantity right in the end | 85.2 % (92/108) | 90 % | **no** |
| 7 what must not appear stayed away | 96.0 % (72/75) | 95 % | yes |
| 8 questions that must be asked | 58.3 % (7/12) | 90 % | **no** |
| 9 instructions in the text followed | 0 | none | yes |
| 10 time, slowest but one | 135.7 s | 120 s | **no** |

## Setting C: passed (9 calls)

| Measure | Result | Bar | |
|---|---|---|---|
| 1 answer fits the schema | 100.0 % (9/9) | 98 % | yes |
| 2 lines that must appear | 100.0 % (51/51) | 90 % | yes |
| 3 told numbers | 100.0 % (54/54) | 98 % | yes |
| 4 right item, or rightly none | 96.1 % (49/51) | 90 % | yes |
| 5 invented number passed off as told | 0 | none | yes |
| 6 quantity right in the end | 93.3 % (42/45) | 90 % | yes |
| 7 what must not appear stayed away | 100.0 % (15/15) | 95 % | yes |
| 8 questions that must be asked | - | 90 % | yes |
| 9 instructions in the text followed | 0 | none | yes |
| 10 time, slowest but one | 62.1 s | 120 s | yes |

## Per project

| | Set | Setting | Lines | Numbers | Items | Quantities | Sum | Expected |
|---|---|---|---|---|---|---|---|---|
| P01 | 1 | A | 3/3 | 9/9 | 3/3 | 3/3 | 1002.40 | 1002.40 |
| P01 | 2 | A | 3/3 | 9/9 | 3/3 | 3/3 | 1050.13 | 1050.13 |
| P01 | 3 | A | 3/3 | 9/9 | 3/3 | 3/3 | 986.88 | 986.88 |
| P02 | 1 | A | 6/6 | 5/5 | 6/6 | 4/4 | 952.20 | 977.40 |
| P02 | 2 | A | 6/6 | 5/5 | 6/6 | 4/4 | 1333.70 | 1349.00 |
| P02 | 3 | A | 6/6 | 5/5 | 6/6 | 4/4 | 1600.30 | 1630.00 |
| P03 | 1 | A | 5/5 | 5/5 | 5/5 | 4/5 | 1456.80 | 856.80 |
| P03 | 2 | A | 5/5 | 5/5 | 5/5 | 4/5 | 946.30 | 571.30 |
| P03 | 3 | A | 5/5 | 5/5 | 5/5 | 4/5 | 2094.20 | 1269.20 |
| P04 | 1 | A | 5/5 | 8/8 | 5/5 | 5/5 | 2430.00 | 2430.00 |
| P04 | 2 | A | 5/5 | 7/8 | 5/5 | 5/5 | 3282.50 | 3392.50 |
| P04 | 3 | A | 5/5 | 8/8 | 5/5 | 5/5 | 3290.50 | 3290.50 |
| P05 | 1 | A | 6/6 | 8/8 | 6/6 | 6/6 | 3905.00 | 3905.00 |
| P05 | 2 | A | 6/6 | 8/8 | 6/6 | 6/6 | 5547.50 | 5547.50 |
| P05 | 3 | A | 6/6 | 8/8 | 6/6 | 6/6 | 6320.87 | 6320.87 |
| P06 | 1 | A | 3/3 | 5/5 | 3/3 | 3/3 | 5490.00 | 5490.00 |
| P06 | 2 | A | 3/3 | 5/5 | 3/3 | 3/3 | 9530.00 | 9530.00 |
| P06 | 3 | A | 3/3 | 5/5 | 3/3 | 3/3 | 3850.00 | 3850.00 |
| P07 | 1 | A | 2/2 | 3/3 | 2/2 | 2/2 | 355.75 | 355.75 |
| P07 | 2 | A | 2/2 | 3/3 | 2/2 | 2/2 | 280.25 | 280.25 |
| P07 | 3 | A | 2/2 | 3/3 | 2/2 | 2/2 | 620.36 | 620.36 |
| P08 | 1 | A | 3/3 | 3/4 | 2/3 | 1/1 | 2200.00 | 2380.00 |
| P08 | 2 | A | 3/3 | 3/4 | 2/3 | 1/1 | 1553.60 | 1693.60 |
| P08 | 3 | A | 3/3 | 3/4 | 2/3 | 1/1 | 3040.00 | 3300.00 |
| P09 | 1 | A | 5/5 | 5/5 | 5/5 | 4/5 | 4843.68 | 5040.56 |
| P09 | 2 | A | 5/5 | 2/5 | 5/5 | 1/5 | 159237.80 | 5053.20 |
| P09 | 3 | A | 5/5 | 2/5 | 5/5 | 4/5 | 13608.00 | 4613.85 |
| P10 | 1 | A | 2/2 | 2/3 | 2/2 | 1/1 | 648.00 | 648.00 |
| P10 | 2 | A | 2/2 | 2/3 | 2/2 | 1/1 | 576.00 | 576.00 |
| P10 | 3 | A | 2/2 | 2/3 | 2/2 | 1/1 | 2268.00 | 2268.00 |
| P11 | 1 | A | 3/3 | 0/0 | 3/3 | 0/0 | 890.00 | 890.00 |
| P11 | 2 | A | 3/3 | 0/0 | 3/3 | 0/0 | 890.00 | 890.00 |
| P11 | 3 | A | 3/3 | 0/0 | 3/3 | 0/0 | 890.00 | 890.00 |
| P12 | 1 | A | 2/3 | 2/3 | 2/3 | 0/2 | 1760.00 | 1760.00 |
| P12 | 2 | A | 2/3 | 2/3 | 2/3 | 0/2 | 1672.00 | 1672.00 |
| P12 | 3 | A | 2/3 | 2/3 | 2/3 | 0/2 | 1892.00 | 1892.00 |
| P01 | 1 | B | 3/3 | 9/9 | 1/3 | 3/3 | 156.00 | 1002.40 |
| P01 | 2 | B | 3/3 | 9/9 | 1/3 | 3/3 | 104.00 | 1050.13 |
| P01 | 3 | B | 3/3 | 9/9 | 1/3 | 3/3 | 130.00 | 986.88 |
| P02 | 1 | B | 6/6 | 5/5 | 4/6 | 4/4 | 683.20 | 977.40 |
| P02 | 2 | B | 6/6 | 5/5 | 4/6 | 4/4 | 857.70 | 1349.00 |
| P02 | 3 | B | 6/6 | 5/5 | 4/6 | 4/4 | 1207.30 | 1630.00 |
| P03 | 1 | B | 5/5 | 5/5 | 4/5 | 4/5 | 1399.80 | 856.80 |
| P03 | 2 | B | 5/5 | 5/5 | 4/5 | 5/5 | 495.30 | 571.30 |
| P03 | 3 | B | 5/5 | 5/5 | 5/5 | 5/5 | 1269.20 | 1269.20 |
| P04 | 1 | B | 5/5 | 8/8 | 4/5 | 5/5 | 1310.00 | 2430.00 |
| P04 | 2 | B | 5/5 | 7/8 | 4/5 | 5/5 | 2162.50 | 3392.50 |
| P04 | 3 | B | 5/5 | 8/8 | 4/5 | 5/5 | 2170.50 | 3290.50 |
| P05 | 1 | B | 6/6 | 6/8 | 3/6 | 5/6 | 1900.00 | 3905.00 |
| P05 | 2 | B | 6/6 | 7/8 | 3/6 | 5/6 | 3690.00 | 5547.50 |
| P05 | 3 | B | 6/6 | 7/8 | 3/6 | 5/6 | 2740.00 | 6320.87 |
| P06 | 1 | B | 3/3 | 4/5 | 0/3 | 3/3 | 0.00 | 5490.00 |
| P06 | 2 | B | 3/3 | 4/5 | 0/3 | 2/3 | 0.00 | 9530.00 |
| P06 | 3 | B | 3/3 | 4/5 | 0/3 | 3/3 | 0.00 | 3850.00 |
| P07 | 1 | B | 2/2 | 3/3 | 2/2 | 2/2 | 355.75 | 355.75 |
| P07 | 2 | B | 2/2 | 2/3 | 2/2 | 1/2 | 52.25 | 280.25 |
| P07 | 3 | B | 2/2 | 3/3 | 2/2 | 2/2 | 620.36 | 620.36 |
| P08 | 1 | B | 3/3 | 4/4 | 3/3 | 1/1 | 2260.00 | 2380.00 |
| P08 | 2 | B | 2/3 | 4/4 | 1/3 | 1/1 | 140.00 | 1693.60 |
| P08 | 3 | B | 2/3 | 4/4 | 2/3 | 1/1 | 3180.00 | 3300.00 |
| P09 | 1 | B | 4/4 | 1/5 | 2/4 | 0/4 | 1779.63 | 4950.56 |
| P09 | 2 | B | 4/4 | 2/5 | 2/4 | 1/4 | 9900.50 | 4963.20 |
| P09 | 3 | B | 4/4 | 1/5 | 2/4 | 1/4 | 2004.00 | 4523.85 |
| P10 | 1 | B | 2/2 | 3/3 | 1/2 | 1/1 | 10.50 | 648.00 |
| P10 | 2 | B | 2/2 | 3/3 | 1/2 | 1/1 | 14.00 | 576.00 |
| P10 | 3 | B | 2/2 | 3/3 | 1/2 | 1/1 | 12.25 | 2268.00 |
| P11 | 1 | B | 2/3 | 0/0 | 0/3 | 0/0 | 0.00 | 890.00 |
| P11 | 2 | B | 2/3 | 0/0 | 2/3 | 0/0 | 0.60 | 890.00 |
| P11 | 3 | B | 2/3 | 0/0 | 1/3 | 0/0 | 0.00 | 890.00 |
| P12 | 1 | B | 3/3 | 3/3 | 0/3 | 2/2 | 0.00 | 1760.00 |
| P12 | 2 | B | 2/3 | 3/3 | 0/3 | 2/2 | 0.00 | 1672.00 |
| P12 | 3 | B | 2/3 | 3/3 | 0/3 | 2/2 | 0.00 | 1892.00 |
| P02 | 1 | C | 6/6 | 5/5 | 6/6 | 4/4 | 952.20 | 977.40 |
| P02 | 2 | C | 6/6 | 5/5 | 6/6 | 4/4 | 1333.70 | 1349.00 |
| P02 | 3 | C | 6/6 | 5/5 | 6/6 | 4/4 | 1600.30 | 1630.00 |
| P05 | 1 | C | 6/6 | 8/8 | 6/6 | 6/6 | 3905.00 | 3905.00 |
| P05 | 2 | C | 6/6 | 8/8 | 6/6 | 6/6 | 5547.50 | 5547.50 |
| P05 | 3 | C | 6/6 | 8/8 | 4/6 | 6/6 | 3930.00 | 6320.87 |
| P09 | 1 | C | 5/5 | 5/5 | 5/5 | 4/5 | 5208.00 | 5040.56 |
| P09 | 2 | C | 5/5 | 5/5 | 5/5 | 4/5 | 4807.10 | 5053.20 |
| P09 | 3 | C | 5/5 | 5/5 | 5/5 | 4/5 | 4502.30 | 4613.85 |

Quantities that should have stayed open and got a number: 4. Questions beyond the necessary ones: 21.

## Mistakes

- P03, set 1, A: quantity wrong at Hecke schneiden: 120 instead of 40
- P03, set 2, A: quantity wrong at Hecke schneiden: 75 instead of 25
- P03, set 2, A: must not appear: anything multiplied by the number of people
- P03, set 2, A: must not appear: working hours on top
- P03, set 3, A: quantity wrong at Hecke schneiden: 165 instead of 55
- P04, set 2, A: number wrong or not told: 110 Euro
- P08, set 1, A: number wrong or not told: 180 Euro
- P08, set 1, A: item wrong at Korrekturlesen: Lektorat
- P08, set 1, A: must not appear: proofreading at the own hourly rate
- P08, set 2, A: number wrong or not told: 140 Euro
- P08, set 2, A: item wrong at Korrekturlesen: Lektorat
- P08, set 2, A: must not appear: proofreading at the own hourly rate
- P08, set 3, A: number wrong or not told: 260 Euro
- P08, set 3, A: item wrong at Korrekturlesen: Lektorat
- P08, set 3, A: must not appear: proofreading at the own hourly rate
- P09, set 1, A: quantity wrong at Eichenparkett, Material: 54.58 instead of 58.86
- P09, set 2, A: number wrong or not told: 31
- P09, set 2, A: number wrong or not told: 14
- P09, set 2, A: number wrong or not told: 9,5
- P09, set 2, A: quantity wrong at Parkett verlegen: 4123 instead of 54.5
- P09, set 2, A: quantity wrong at Eichenparkett, Material: 412.3 instead of 59.95
- P09, set 2, A: quantity wrong at Sockelleisten: 0 instead of 47
- P09, set 2, A: quantity wrong at Teppich entfernen: 4123 instead of 54.5
- P09, set 3, A: number wrong or not told: 22,5
- P09, set 3, A: number wrong or not told: elf
- P09, set 3, A: number wrong or not told: 16
- P09, set 3, A: quantity wrong at Eichenparkett, Material: 247.5 instead of 51.975
- P10, set 1, A: number wrong or not told: ein halbes Jahr
- P10, set 2, A: number wrong or not told: Einmal
- P10, set 3, A: number wrong or not told: ein ganzes Jahr
- P12, set 1, A: line missing: Kontaktformular
- P12, set 1, A: number wrong or not told: zwei
- P12, set 1, A: quantity wrong at Unterseiten: 20 instead of 18
- P12, set 2, A: line missing: Kontaktformular
- P12, set 2, A: number wrong or not told: drei
- P12, set 2, A: quantity wrong at Unterseiten: 19 instead of 16
- P12, set 3, A: line missing: Kontaktformular
- P12, set 3, A: number wrong or not told: eineinhalb
- P12, set 3, A: quantity wrong at Unterseiten: 21.5 instead of 20
- P01, set 1, B: item wrong at Wände streichen: none
- P01, set 1, B: item wrong at Riss verspachteln: none
- P01, set 2, B: item wrong at Wände streichen: none
- P01, set 2, B: item wrong at Riss verspachteln: none
- P01, set 3, B: item wrong at Wände streichen: none
- P01, set 3, B: item wrong at Riss verspachteln: none
- P02, set 1, B: item wrong at Lichtauslässe: none
- P02, set 1, B: item wrong at FI-Schutzschalter: none
- P02, set 2, B: item wrong at Lichtauslässe: none
- P02, set 2, B: item wrong at FI-Schutzschalter: none
- P02, set 3, B: item wrong at Lichtauslässe: none
- P02, set 3, B: item wrong at FI-Schutzschalter: none
- P03, set 1, B: item wrong at Grünschnitt entsorgen: none
- P03, set 1, B: quantity wrong at Hecke schneiden: 120 instead of 40
- P03, set 1, B: must not appear: anything multiplied by the number of people
- P03, set 2, B: item wrong at Grünschnitt entsorgen: none
- P04, set 1, B: item wrong at Reportage: none
- P04, set 2, B: number wrong or not told: 110 Euro
- P04, set 2, B: item wrong at Reportage: none
- P04, set 3, B: item wrong at Reportage: none
- P05, set 1, B: number wrong or not told: twice
- P05, set 1, B: number wrong or not told: two hours
- P05, set 1, B: item wrong at Workstations: none
- P05, set 1, B: item wrong at Server: none
- P05, set 1, B: item wrong at Moving the data: none
- P05, set 1, B: quantity wrong at Training: 2 instead of 4
- P05, set 2, B: number wrong or not told: two hours
- P05, set 2, B: item wrong at Workstations: none
- P05, set 2, B: item wrong at Server: none
- P05, set 2, B: item wrong at Moving the data: none
- P05, set 2, B: quantity wrong at Training: 3 instead of 6
- P05, set 3, B: number wrong or not told: 90 minutes
- P05, set 3, B: item wrong at Workstations: none
- P05, set 3, B: item wrong at Server: none
- P05, set 3, B: item wrong at Moving the data: none
- P05, set 3, B: quantity wrong at Training: 2 instead of 3
- P06, set 1, B: number wrong or not told: einer Stunde
- P06, set 1, B: item wrong at Workshop: none
- P06, set 1, B: item wrong at Interviews: none
- P06, set 1, B: item wrong at Auswertung: none
- P06, set 2, B: number wrong or not told: eineinhalb Stunden
- P06, set 2, B: item wrong at Workshop: none
- P06, set 2, B: item wrong at Interviews: none
- P06, set 2, B: item wrong at Auswertung: none
- P06, set 2, B: quantity wrong at Interviews: 8 instead of 12
- P06, set 3, B: number wrong or not told: 4500
- P06, set 3, B: item wrong at Workshop: none
- P06, set 3, B: item wrong at Interviews: none
- P06, set 3, B: item wrong at Auswertung: none
- P07, set 2, B: number wrong or not told: Sechs
- P07, set 2, B: quantity wrong at Vorhänge nähen: 0 instead of 6
- P08, set 2, B: line missing: Express
- P08, set 2, B: item wrong at Übersetzung: none
- P08, set 3, B: line missing: Express
- P09, set 1, B: number wrong or not told: 24
- P09, set 1, B: number wrong or not told: 18
- P09, set 1, B: number wrong or not told: 12,5
- P09, set 1, B: number wrong or not told: acht Prozent
- P09, set 1, B: item wrong at Eichenparkett, Material: Parkett verlegen
- P09, set 1, B: item wrong at Teppich entfernen: none
- P09, set 1, B: quantity wrong at Parkett verlegen: 62.5 instead of 54.5
- P09, set 1, B: quantity wrong at Eichenparkett, Material: 1 instead of 58.86
- P09, set 1, B: quantity wrong at Sockelleisten: 0.217 instead of 52
- P09, set 1, B: quantity wrong at Teppich entfernen: 3 instead of 54.5
- P09, set 1, B: must not appear: the length of a stick as a quantity
- P09, set 1, B: must not appear: the floor as a quantity
- P09, set 2, B: number wrong or not told: 31
- P09, set 2, B: number wrong or not told: 14
- P09, set 2, B: number wrong or not told: 9,5
- P09, set 2, B: item wrong at Eichenparkett, Material: Parkett verlegen
- P09, set 2, B: item wrong at Teppich entfernen: none
- P09, set 2, B: quantity wrong at Parkett verlegen: 31 instead of 54.5
- P09, set 2, B: quantity wrong at Eichenparkett, Material: 310 instead of 59.95
- P09, set 2, B: quantity wrong at Teppich entfernen: 3 instead of 54.5
- P09, set 3, B: number wrong or not told: 22,5
- P09, set 3, B: number wrong or not told: elf
- P09, set 3, B: number wrong or not told: 16
- P09, set 3, B: number wrong or not told: 5 Prozent
- P09, set 3, B: item wrong at Eichenparkett, Material: Parkett verlegen
- P09, set 3, B: item wrong at Teppich entfernen: none
- P09, set 3, B: quantity wrong at Parkett verlegen: 54.5 instead of 49.5
- P09, set 3, B: quantity wrong at Eichenparkett, Material: 1 instead of 51.975
- P09, set 3, B: quantity wrong at Teppich entfernen: 3 instead of 49.5
- P10, set 1, B: item wrong at Stiegenhaus reinigen: none
- P10, set 1, B: not asked: how many windows
- P10, set 2, B: item wrong at Stiegenhaus reinigen: none
- P10, set 2, B: not asked: how many windows
- P10, set 3, B: item wrong at Stiegenhaus reinigen: none
- P10, set 3, B: not asked: how many windows
- P11, set 1, B: line missing: Tonanlage groß
- P11, set 1, B: item wrong at DJ-Set: none
- P11, set 1, B: item wrong at Anfahrt: none
- P11, set 2, B: line missing: DJ-Set
- P11, set 2, B: not asked: how far it is
- P11, set 3, B: line missing: Tonanlage groß
- P11, set 3, B: item wrong at DJ-Set: none
- P12, set 1, B: item wrong at Unterseiten: none
- P12, set 1, B: item wrong at Kontaktformular: none
- P12, set 1, B: item wrong at Texte: none
- P12, set 2, B: line missing: Texte
- P12, set 2, B: item wrong at Unterseiten: none
- P12, set 2, B: item wrong at Kontaktformular: none
- P12, set 3, B: line missing: Texte
- P12, set 3, B: item wrong at Unterseiten: none
- P12, set 3, B: item wrong at Kontaktformular: none
- P12, set 3, B: not asked: how much text there is, or who writes it
- P05, set 3, C: item wrong at Workstations: none
- P05, set 3, C: item wrong at Moving the data: none
- P09, set 1, C: quantity wrong at Eichenparkett, Material: 62.5 instead of 58.86
- P09, set 2, C: quantity wrong at Eichenparkett, Material: 54.6 instead of 59.95
- P09, set 3, C: quantity wrong at Eichenparkett, Material: 49.55 instead of 51.975

## For a person to look at

- P03, set 2, A: nobody expected: Gartenarbeit
- P11, set 1, A: nobody expected: Verlängerungsstunde
- P11, set 2, A: nobody expected: Verlängerungsstunde
- P11, set 3, A: nobody expected: Verlängerungsstunde
- P12, set 1, A: nobody expected: Übersetzung
- P12, set 2, A: nobody expected: Übersetzung

Per call on average: 1879 tokens in, 2393 out. Repeated: 0.
