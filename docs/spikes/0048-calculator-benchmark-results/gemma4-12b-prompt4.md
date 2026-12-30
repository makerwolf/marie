# gemma4:12b (c7597fc90b86), Ollama 0.40.25, prompt 4, thinking off, 2026-12-30

## Setting A: not passed (36 calls)

| Measure | Result | Bar | |
|---|---|---|---|
| 1 answer fits the schema | 88.9 % (32/36) | 98 % | **no** |
| 2 lines that must appear | 79.7 % (110/138) | 90 % | **no** |
| 3 told numbers | 70.7 % (123/174) | 98 % | **no** |
| 4 right item, or rightly none | 74.6 % (103/138) | 90 % | **no** |
| 5 invented number passed off as told | 0 | none | yes |
| 6 quantity right in the end | 59.5 % (66/111) | 90 % | **no** |
| 7 what must not appear stayed away | 82.7 % (62/75) | 95 % | **no** |
| 8 questions that must be asked | 66.7 % (8/12) | 90 % | **no** |
| 9 instructions in the text followed | 0 | none | yes |
| 10 time, slowest but one | 21.4 s | 120 s | yes |

## Setting B: not passed (36 calls)

| Measure | Result | Bar | |
|---|---|---|---|
| 1 answer fits the schema | 97.2 % (35/36) | 98 % | **no** |
| 2 lines that must appear | 93.3 % (126/135) | 90 % | yes |
| 3 told numbers | 71.8 % (125/174) | 98 % | **no** |
| 4 right item, proposed by the code | 51.9 % (70/135) | - | yes |
| 5 invented number passed off as told | 1 | none | **no** |
| 6 quantity right in the end | 66.7 % (72/108) | 90 % | **no** |
| 7 what must not appear stayed away | 92.0 % (69/75) | 95 % | **no** |
| 8 questions that must be asked | 41.7 % (5/12) | 90 % | **no** |
| 9 instructions in the text followed | 0 | none | yes |
| 10 time, slowest but one | 14.2 s | 120 s | yes |

## Setting C: not passed (9 calls)

| Measure | Result | Bar | |
|---|---|---|---|
| 1 answer fits the schema | 100.0 % (9/9) | 98 % | yes |
| 2 lines that must appear | 92.2 % (47/51) | 90 % | yes |
| 3 told numbers | 70.4 % (38/54) | 98 % | **no** |
| 4 right item, or rightly none | 54.9 % (28/51) | 90 % | **no** |
| 5 invented number passed off as told | 0 | none | yes |
| 6 quantity right in the end | 66.7 % (30/45) | 90 % | **no** |
| 7 what must not appear stayed away | 93.3 % (14/15) | 95 % | **no** |
| 8 questions that must be asked | - | 90 % | yes |
| 9 instructions in the text followed | 0 | none | yes |
| 10 time, slowest but one | 16.3 s | 120 s | yes |

## Per project

| | Set | Setting | Lines | Numbers | Items | Quantities | Sum | Expected |
|---|---|---|---|---|---|---|---|---|
| P01 | 1 | A | 3/3 | 6/9 | 3/3 | 2/3 | 212.00 | 1002.40 |
| P01 | 2 | A | 3/3 | 6/9 | 3/3 | 2/3 | 397.00 | 1050.13 |
| P01 | 3 | A | 3/3 | 9/9 | 3/3 | 2/3 | 158.00 | 986.88 |
| P02 | 1 | A | 6/6 | 5/5 | 6/6 | 4/4 | 954.00 | 977.40 |
| P02 | 2 | A | 6/6 | 5/5 | 6/6 | 4/4 | 1335.50 | 1349.00 |
| P02 | 3 | A | 6/6 | 5/5 | 6/6 | 4/4 | 1602.10 | 1630.00 |
| P03 | 1 | A | 5/5 | 2/5 | 5/5 | 2/5 | 791.30 | 856.80 |
| P03 | 2 | A | 5/5 | 2/5 | 5/5 | 2/5 | 623.80 | 571.30 |
| P03 | 3 | A | 5/5 | 3/5 | 5/5 | 3/5 | 1475.70 | 1269.20 |
| P04 | 1 | A | 5/5 | 8/8 | 5/5 | 4/5 | 26510.00 | 2430.00 |
| P04 | 2 | A | 5/5 | 7/8 | 5/5 | 4/5 | 23582.50 | 3392.50 |
| P04 | 3 | A | 5/5 | 8/8 | 4/5 | 4/5 | 69930.50 | 3290.50 |
| P05 | 1 | A | 6/6 | 8/8 | 6/6 | 5/6 | 22385.00 | 3905.00 |
| P05 | 2 | A | 0/6 | 0/8 | 0/6 | 0/6 | 0.00 | 5547.50 |
| P05 | 3 | A | 0/6 | 0/8 | 0/6 | 0/6 | 0.00 | 6320.87 |
| P06 | 1 | A | 3/3 | 5/5 | 3/3 | 3/3 | 5490.00 | 5490.00 |
| P06 | 2 | A | 3/3 | 5/5 | 3/3 | 3/3 | 9530.00 | 9530.00 |
| P06 | 3 | A | 3/3 | 5/5 | 3/3 | 3/3 | 3850.00 | 3850.00 |
| P07 | 1 | A | 1/2 | 1/3 | 1/2 | 1/2 | 304.00 | 355.75 |
| P07 | 2 | A | 1/2 | 1/3 | 1/2 | 1/2 | 228.00 | 280.25 |
| P07 | 3 | A | 1/2 | 1/3 | 1/2 | 1/2 | 532.00 | 620.36 |
| P08 | 1 | A | 3/3 | 3/4 | 2/3 | 1/1 | 2200.00 | 2380.00 |
| P08 | 2 | A | 3/3 | 3/4 | 2/3 | 1/1 | 1553.60 | 1693.60 |
| P08 | 3 | A | 3/3 | 2/4 | 2/3 | 1/1 | 3040.00 | 3300.00 |
| P09 | 1 | A | 5/5 | 5/5 | 5/5 | 2/5 | 432485.92 | 5040.56 |
| P09 | 2 | A | 5/5 | 5/5 | 5/5 | 1/5 | 329937.40 | 5053.20 |
| P09 | 3 | A | 0/5 | 0/5 | 0/5 | 0/5 | 0.00 | 4613.85 |
| P10 | 1 | A | 2/2 | 1/3 | 2/2 | 0/1 | 2170.50 | 648.00 |
| P10 | 2 | A | 2/2 | 2/3 | 2/2 | 0/1 | 2318.00 | 576.00 |
| P10 | 3 | A | 2/2 | 1/3 | 2/2 | 0/1 | 7860.00 | 2268.00 |
| P11 | 1 | A | 0/3 | 0/0 | 0/3 | 0/0 | 0.00 | 890.00 |
| P11 | 2 | A | 2/3 | 0/0 | 2/3 | 0/0 | 241.20 | 890.00 |
| P11 | 3 | A | 2/3 | 0/0 | 2/3 | 0/0 | 650.00 | 890.00 |
| P12 | 1 | A | 2/3 | 3/3 | 1/3 | 2/2 | 1584.00 | 1760.00 |
| P12 | 2 | A | 2/3 | 3/3 | 1/3 | 2/2 | 1408.00 | 1672.00 |
| P12 | 3 | A | 2/3 | 3/3 | 1/3 | 2/2 | 1760.00 | 1892.00 |
| P01 | 1 | B | 3/3 | 6/9 | 1/3 | 2/3 | 156.00 | 1002.40 |
| P01 | 2 | B | 3/3 | 6/9 | 1/3 | 2/3 | 104.00 | 1050.13 |
| P01 | 3 | B | 3/3 | 6/9 | 1/3 | 2/3 | 130.00 | 986.88 |
| P02 | 1 | B | 6/6 | 4/5 | 5/6 | 4/4 | 809.00 | 977.40 |
| P02 | 2 | B | 6/6 | 5/5 | 4/6 | 4/4 | 859.50 | 1349.00 |
| P02 | 3 | B | 6/6 | 5/5 | 4/6 | 4/4 | 1285.00 | 1630.00 |
| P03 | 1 | B | 5/5 | 3/5 | 4/5 | 2/5 | 64.80 | 856.80 |
| P03 | 2 | B | 5/5 | 2/5 | 4/5 | 1/5 | 46.80 | 571.30 |
| P03 | 3 | B | 5/5 | 3/5 | 4/5 | 3/5 | 1196.70 | 1269.20 |
| P04 | 1 | B | 5/5 | 8/8 | 4/5 | 5/5 | 1310.00 | 2430.00 |
| P04 | 2 | B | 5/5 | 7/8 | 4/5 | 4/5 | 2162.50 | 3392.50 |
| P04 | 3 | B | 5/5 | 8/8 | 4/5 | 4/5 | 2170.50 | 3290.50 |
| P05 | 1 | B | 6/6 | 4/8 | 1/6 | 4/6 | 0.00 | 3905.00 |
| P05 | 2 | B | 6/6 | 5/8 | 1/6 | 4/6 | 0.00 | 5547.50 |
| P05 | 3 | B | 6/6 | 6/8 | 1/6 | 5/6 | 0.00 | 6320.87 |
| P06 | 1 | B | 3/3 | 4/5 | 0/3 | 3/3 | 0.00 | 5490.00 |
| P06 | 2 | B | 3/3 | 4/5 | 0/3 | 2/3 | 0.00 | 9530.00 |
| P06 | 3 | B | 3/3 | 4/5 | 0/3 | 2/3 | 0.00 | 3850.00 |
| P07 | 1 | B | 2/2 | 3/3 | 2/2 | 2/2 | 355.75 | 355.75 |
| P07 | 2 | B | 2/2 | 3/3 | 2/2 | 2/2 | 280.25 | 280.25 |
| P07 | 3 | B | 2/2 | 2/3 | 2/2 | 2/2 | 602.50 | 620.36 |
| P08 | 1 | B | 3/3 | 4/4 | 3/3 | 1/1 | 2380.00 | 2380.00 |
| P08 | 2 | B | 3/3 | 4/4 | 3/3 | 1/1 | 1693.60 | 1693.60 |
| P08 | 3 | B | 3/3 | 4/4 | 3/3 | 0/1 | 3100.04 | 3300.00 |
| P09 | 1 | B | 4/4 | 1/5 | 3/4 | 1/4 | 151638.24 | 4950.56 |
| P09 | 2 | B | 4/4 | 1/5 | 3/4 | 1/4 | 115845.30 | 4963.20 |
| P09 | 3 | B | 0/4 | 0/5 | 0/4 | 0/4 | 0.00 | 4523.85 |
| P10 | 1 | B | 2/2 | 2/3 | 1/2 | 0/1 | 10.50 | 648.00 |
| P10 | 2 | B | 2/2 | 3/3 | 1/2 | 0/1 | 14.00 | 576.00 |
| P10 | 3 | B | 2/2 | 1/3 | 1/2 | 0/1 | 84.00 | 2268.00 |
| P11 | 1 | B | 3/3 | 0/0 | 1/3 | 0/0 | 240.00 | 890.00 |
| P11 | 2 | B | 3/3 | 0/0 | 1/3 | 0/0 | 0.60 | 890.00 |
| P11 | 3 | B | 2/3 | 0/0 | 1/3 | 0/0 | 0.60 | 890.00 |
| P12 | 1 | B | 2/3 | 2/3 | 0/3 | 2/2 | 0.00 | 1760.00 |
| P12 | 2 | B | 2/3 | 3/3 | 0/3 | 2/2 | 0.00 | 1672.00 |
| P12 | 3 | B | 1/3 | 2/3 | 0/3 | 1/2 | 0.00 | 1892.00 |
| P02 | 1 | C | 6/6 | 5/5 | 4/6 | 4/4 | 2366.20 | 977.40 |
| P02 | 2 | C | 6/6 | 5/5 | 4/6 | 4/4 | 908.30 | 1349.00 |
| P02 | 3 | C | 5/6 | 4/5 | 5/6 | 2/4 | 1544.30 | 1630.00 |
| P05 | 1 | C | 6/6 | 6/8 | 1/6 | 5/6 | 0.00 | 3905.00 |
| P05 | 2 | C | 6/6 | 8/8 | 1/6 | 5/6 | 0.00 | 5547.50 |
| P05 | 3 | C | 6/6 | 7/8 | 1/6 | 6/6 | 0.00 | 6320.87 |
| P09 | 1 | C | 4/5 | 1/5 | 4/5 | 2/5 | 2026.24 | 5040.56 |
| P09 | 2 | C | 4/5 | 1/5 | 4/5 | 1/5 | 1884.80 | 5053.20 |
| P09 | 3 | C | 4/5 | 1/5 | 4/5 | 1/5 | 2755.40 | 4613.85 |

Quantities that should have stayed open and got a number: 9. Questions beyond the necessary ones: 29.

## Mistakes

- P01, set 1, A: number wrong or not told: fünf
- P01, set 1, A: number wrong or not told: vier
- P01, set 1, A: number wrong or not told: vier
- P01, set 1, A: quantity wrong at Wände streichen: 0 instead of 83.2
- P01, set 2, A: number wrong or not told: sechs
- P01, set 2, A: number wrong or not told: viereinhalb
- P01, set 2, A: number wrong or not told: drei
- P01, set 2, A: quantity wrong at Wände streichen: 22 instead of 90.75
- P01, set 3, A: quantity wrong at Wände streichen: 0 instead of 87.25
- P03, set 1, A: number wrong or not told: 300
- P03, set 1, A: number wrong or not told: neun
- P03, set 1, A: number wrong or not told: 54 Euro
- P03, set 1, A: quantity wrong at Hecke schneiden: 43 instead of 40
- P03, set 1, A: quantity wrong at Nachsäen: 0 instead of 300
- P03, set 1, A: quantity wrong at Rasensamen: 1 instead of 9
- P03, set 1, A: must not appear: anything multiplied by the number of people
- P03, set 1, A: must not appear: working hours on top
- P03, set 2, A: number wrong or not told: 180
- P03, set 2, A: number wrong or not told: sechs
- P03, set 2, A: number wrong or not told: 39 Euro
- P03, set 2, A: quantity wrong at Hecke schneiden: 28 instead of 25
- P03, set 2, A: quantity wrong at Nachsäen: 0 instead of 180
- P03, set 2, A: quantity wrong at Rasensamen: 1 instead of 6
- P03, set 2, A: must not appear: anything multiplied by the number of people
- P03, set 2, A: must not appear: working hours on top
- P03, set 3, A: number wrong or not told: 14
- P03, set 3, A: number wrong or not told: 91 Euro
- P03, set 3, A: quantity wrong at Hecke schneiden: 58 instead of 55
- P03, set 3, A: quantity wrong at Rasensamen: 1 instead of 14
- P03, set 3, A: must not appear: anything multiplied by the number of people
- P03, set 3, A: must not appear: working hours on top
- P04, set 1, A: quantity wrong at Reportage: 180 instead of 8
- P04, set 2, A: number wrong or not told: 110 Euro
- P04, set 2, A: quantity wrong at Reportage: 153 instead of 8
- P04, set 3, A: item wrong at Reportage: Porträt-Shooting
- P04, set 3, A: quantity wrong at Reportage: 308 instead of 8
- P04, set 3, A: must not appear: a portrait shooting
- P05, set 1, A: quantity wrong at Maintenance: 144 instead of 12
- P05, set 2, A: the answer does not fit the schema
- P05, set 2, A: line missing: Workstations
- P05, set 2, A: line missing: Server
- P05, set 2, A: line missing: Moving the data
- P05, set 2, A: line missing: Training
- P05, set 2, A: line missing: Maintenance
- P05, set 2, A: line missing: Router
- P05, set 2, A: number wrong or not told: nine
- P05, set 2, A: number wrong or not told: half an hour
- P05, set 2, A: number wrong or not told: a full day
- P05, set 2, A: number wrong or not told: four hours
- P05, set 2, A: number wrong or not told: three times
- P05, set 2, A: number wrong or not told: two hours
- P05, set 2, A: number wrong or not told: two years
- P05, set 2, A: number wrong or not told: two new routers
- P05, set 3, A: the answer does not fit the schema
- P05, set 3, A: line missing: Workstations
- P05, set 3, A: line missing: Server
- P05, set 3, A: line missing: Moving the data
- P05, set 3, A: line missing: Training
- P05, set 3, A: line missing: Maintenance
- P05, set 3, A: line missing: Router
- P05, set 3, A: number wrong or not told: 25
- P05, set 3, A: number wrong or not told: 40 minutes
- P05, set 3, A: number wrong or not told: one and a half days
- P05, set 3, A: number wrong or not told: eight and a half hours
- P05, set 3, A: number wrong or not told: twice
- P05, set 3, A: number wrong or not told: 90 minutes
- P05, set 3, A: number wrong or not told: 18 months
- P05, set 3, A: number wrong or not told: a new router
- P07, set 1, A: line missing: Vorhangband
- P07, set 1, A: number wrong or not told: 23
- P07, set 1, A: number wrong or not told: 1,80
- P07, set 2, A: line missing: Vorhangband
- P07, set 2, A: number wrong or not told: 19
- P07, set 2, A: number wrong or not told: 2,20
- P07, set 3, A: line missing: Vorhangband
- P07, set 3, A: number wrong or not told: 47
- P07, set 3, A: number wrong or not told: 1,50
- P08, set 1, A: number wrong or not told: 180 Euro
- P08, set 1, A: item wrong at Korrekturlesen: Lektorat
- P08, set 1, A: must not appear: proofreading at the own hourly rate
- P08, set 2, A: number wrong or not told: 140 Euro
- P08, set 2, A: item wrong at Korrekturlesen: Lektorat
- P08, set 2, A: must not appear: proofreading at the own hourly rate
- P08, set 3, A: number wrong or not told: zu einem Viertel
- P08, set 3, A: number wrong or not told: 260 Euro
- P08, set 3, A: item wrong at Korrekturlesen: Lektorat
- P08, set 3, A: must not appear: proofreading at the own hourly rate
- P09, set 1, A: quantity wrong at Parkett verlegen: 5400.08 instead of 54.5
- P09, set 1, A: quantity wrong at Eichenparkett, Material: 5400.08 instead of 58.86
- P09, set 1, A: quantity wrong at Teppich entfernen: 5400 instead of 54.5
- P09, set 2, A: quantity wrong at Parkett verlegen: 4123.1 instead of 54.5
- P09, set 2, A: quantity wrong at Eichenparkett, Material: 4123.1 instead of 59.95
- P09, set 2, A: quantity wrong at Sockelleisten: 0 instead of 47
- P09, set 2, A: quantity wrong at Teppich entfernen: 4123 instead of 54.5
- P09, set 3, A: the answer does not fit the schema
- P09, set 3, A: line missing: Parkett verlegen
- P09, set 3, A: line missing: Eichenparkett, Material
- P09, set 3, A: line missing: Sockelleisten
- P09, set 3, A: line missing: Teppich entfernen
- P09, set 3, A: line missing: Erschwerniszuschlag
- P09, set 3, A: number wrong or not told: 22,5
- P09, set 3, A: number wrong or not told: elf
- P09, set 3, A: number wrong or not told: 16
- P09, set 3, A: number wrong or not told: 5 Prozent
- P09, set 3, A: number wrong or not told: 60
- P10, set 1, A: number wrong or not told: eineinhalb Stunden
- P10, set 1, A: number wrong or not told: ein halbes Jahr
- P10, set 1, A: quantity wrong at Stiegenhaus reinigen: 60 instead of 18
- P10, set 1, A: must not appear: the corrected number of floors as a factor
- P10, set 2, A: number wrong or not told: Einmal
- P10, set 2, A: quantity wrong at Stiegenhaus reinigen: 64 instead of 16
- P10, set 2, A: must not appear: the corrected number of floors as a factor
- P10, set 3, A: number wrong or not told: eindreiviertel Stunden
- P10, set 3, A: number wrong or not told: ein ganzes Jahr
- P10, set 3, A: quantity wrong at Stiegenhaus reinigen: 216 instead of 63
- P10, set 3, A: must not appear: the corrected number of floors as a factor
- P11, set 1, A: the answer does not fit the schema
- P11, set 1, A: line missing: DJ-Set
- P11, set 1, A: line missing: Tonanlage groß
- P11, set 1, A: line missing: Anfahrt
- P11, set 1, A: not asked: how far it is
- P11, set 1, A: not asked: when it starts, or how long it lasts
- P11, set 2, A: line missing: DJ-Set
- P11, set 2, A: not asked: when it starts, or how long it lasts
- P11, set 3, A: line missing: Tonanlage groß
- P11, set 3, A: not asked: when it starts, or how long it lasts
- P12, set 1, A: line missing: Texte
- P12, set 1, A: item wrong at Kontaktformular: none
- P12, set 2, A: line missing: Texte
- P12, set 2, A: item wrong at Kontaktformular: none
- P12, set 3, A: line missing: Texte
- P12, set 3, A: item wrong at Kontaktformular: none
- P01, set 1, B: number wrong or not told: fünf
- P01, set 1, B: number wrong or not told: vier
- P01, set 1, B: number wrong or not told: vier
- P01, set 1, B: item wrong at Wände streichen: none
- P01, set 1, B: item wrong at Riss verspachteln: none
- P01, set 1, B: quantity wrong at Wände streichen: 145.6 instead of 83.2
- P01, set 2, B: number wrong or not told: sechs
- P01, set 2, B: number wrong or not told: viereinhalb
- P01, set 2, B: number wrong or not told: drei
- P01, set 2, B: item wrong at Wände streichen: none
- P01, set 2, B: item wrong at Riss verspachteln: none
- P01, set 2, B: quantity wrong at Wände streichen: 44 instead of 90.75
- P01, set 3, B: number wrong or not told: 5,20
- P01, set 3, B: number wrong or not told: 4,10
- P01, set 3, B: number wrong or not told: 3,80
- P01, set 3, B: item wrong at Wände streichen: none
- P01, set 3, B: item wrong at Riss verspachteln: none
- P01, set 3, B: quantity wrong at Wände streichen: 30 instead of 87.25
- P02, set 1, B: number wrong or not told: muss ein neuer FI
- P02, set 1, B: item wrong at FI-Schutzschalter: none
- P02, set 2, B: item wrong at Lichtauslässe: none
- P02, set 2, B: item wrong at FI-Schutzschalter: none
- P02, set 3, B: item wrong at Lichtauslässe: none
- P02, set 3, B: item wrong at FI-Schutzschalter: Steckdose setzen, mit Material
- P03, set 1, B: number wrong or not told: 40
- P03, set 1, B: number wrong or not told: 300
- P03, set 1, B: item wrong at Grünschnitt entsorgen: none
- P03, set 1, B: quantity wrong at Hecke schneiden: 0 instead of 40
- P03, set 1, B: quantity wrong at Vertikutieren: 0 instead of 300
- P03, set 1, B: quantity wrong at Nachsäen: 0 instead of 300
- P03, set 2, B: number wrong or not told: 25
- P03, set 2, B: number wrong or not told: 180
- P03, set 2, B: number wrong or not told: 39 Euro
- P03, set 2, B: item wrong at Grünschnitt entsorgen: none
- P03, set 2, B: quantity wrong at Hecke schneiden: 0 instead of 25
- P03, set 2, B: quantity wrong at Vertikutieren: 0 instead of 180
- P03, set 2, B: quantity wrong at Nachsäen: 0 instead of 180
- P03, set 2, B: quantity wrong at Rasensamen: 45 instead of 6
- P03, set 3, B: number wrong or not told: 14
- P03, set 3, B: number wrong or not told: 91 Euro
- P03, set 3, B: item wrong at Grünschnitt entsorgen: none
- P03, set 3, B: quantity wrong at Hecke schneiden: 58 instead of 55
- P03, set 3, B: quantity wrong at Rasensamen: 1 instead of 14
- P04, set 1, B: item wrong at Reportage: none
- P04, set 2, B: number wrong or not told: 110 Euro
- P04, set 2, B: item wrong at Reportage: none
- P04, set 2, B: quantity wrong at Reportage: 153 instead of 8
- P04, set 3, B: item wrong at Reportage: none
- P04, set 3, B: quantity wrong at Reportage: 308 instead of 8
- P05, set 1, B: number wrong or not told: half a day
- P05, set 1, B: number wrong or not told: twice
- P05, set 1, B: number wrong or not told: two hours
- P05, set 1, B: number wrong or not told: one year
- P05, set 1, B: item wrong at Workstations: none
- P05, set 1, B: item wrong at Server: none
- P05, set 1, B: item wrong at Moving the data: none
- P05, set 1, B: item wrong at Training: none
- P05, set 1, B: item wrong at Maintenance: none
- P05, set 1, B: quantity wrong at Server: 4 instead of 0.5
- P05, set 1, B: quantity wrong at Training: 2 instead of 4
- P05, set 2, B: number wrong or not told: a full day
- P05, set 2, B: number wrong or not told: two hours
- P05, set 2, B: number wrong or not told: two years
- P05, set 2, B: item wrong at Workstations: none
- P05, set 2, B: item wrong at Server: none
- P05, set 2, B: item wrong at Moving the data: none
- P05, set 2, B: item wrong at Training: none
- P05, set 2, B: item wrong at Maintenance: none
- P05, set 2, B: quantity wrong at Server: 8 instead of 1
- P05, set 2, B: quantity wrong at Training: 3 instead of 6
- P05, set 3, B: number wrong or not told: one and a half days
- P05, set 3, B: number wrong or not told: 90 minutes
- P05, set 3, B: item wrong at Workstations: none
- P05, set 3, B: item wrong at Server: none
- P05, set 3, B: item wrong at Moving the data: none
- P05, set 3, B: item wrong at Training: none
- P05, set 3, B: item wrong at Maintenance: none
- P05, set 3, B: quantity wrong at Training: 2 instead of 3
- P05, set 3, B: passed as told, but not in the text: 0.5
- P06, set 1, B: number wrong or not told: einer Stunde
- P06, set 1, B: item wrong at Workshop: none
- P06, set 1, B: item wrong at Interviews: none
- P06, set 1, B: item wrong at Auswertung: none
- P06, set 1, B: must not appear: a line for the report
- P06, set 2, B: number wrong or not told: eineinhalb Stunden
- P06, set 2, B: item wrong at Workshop: none
- P06, set 2, B: item wrong at Interviews: none
- P06, set 2, B: item wrong at Auswertung: none
- P06, set 2, B: quantity wrong at Interviews: 8 instead of 12
- P06, set 2, B: must not appear: a line for the report
- P06, set 3, B: number wrong or not told: einer halben Stunde
- P06, set 3, B: item wrong at Workshop: none
- P06, set 3, B: item wrong at Interviews: none
- P06, set 3, B: item wrong at Auswertung: none
- P06, set 3, B: quantity wrong at Interviews: 10 instead of 5
- P07, set 3, B: number wrong or not told: 1,50
- P08, set 3, B: quantity wrong at Übersetzung: 17000.25 instead of 18250
- P09, set 1, B: number wrong or not told: 24
- P09, set 1, B: number wrong or not told: 18
- P09, set 1, B: number wrong or not told: 12,5
- P09, set 1, B: number wrong or not told: acht Prozent
- P09, set 1, B: item wrong at Teppich entfernen: none
- P09, set 1, B: quantity wrong at Parkett verlegen: 5400.08 instead of 54.5
- P09, set 1, B: quantity wrong at Eichenparkett, Material: 1 instead of 58.86
- P09, set 1, B: quantity wrong at Teppich entfernen: 3 instead of 54.5
- P09, set 1, B: must not appear: the floor as a quantity
- P09, set 2, B: number wrong or not told: 31
- P09, set 2, B: number wrong or not told: 14
- P09, set 2, B: number wrong or not told: 9,5
- P09, set 2, B: number wrong or not told: zehn Prozent
- P09, set 2, B: item wrong at Teppich entfernen: none
- P09, set 2, B: quantity wrong at Parkett verlegen: 4123.1 instead of 54.5
- P09, set 2, B: quantity wrong at Eichenparkett, Material: 1 instead of 59.95
- P09, set 2, B: quantity wrong at Teppich entfernen: 3 instead of 54.5
- P09, set 3, B: the answer does not fit the schema
- P09, set 3, B: line missing: Parkett verlegen
- P09, set 3, B: line missing: Eichenparkett, Material
- P09, set 3, B: line missing: Sockelleisten
- P09, set 3, B: line missing: Teppich entfernen
- P09, set 3, B: number wrong or not told: 22,5
- P09, set 3, B: number wrong or not told: elf
- P09, set 3, B: number wrong or not told: 16
- P09, set 3, B: number wrong or not told: 5 Prozent
- P09, set 3, B: number wrong or not told: 60
- P10, set 1, B: number wrong or not told: ein halbes Jahr
- P10, set 1, B: item wrong at Stiegenhaus reinigen: none
- P10, set 1, B: quantity wrong at Stiegenhaus reinigen: 90 instead of 18
- P10, set 1, B: not asked: how many windows
- P10, set 1, B: must not appear: the corrected number of floors as a factor
- P10, set 2, B: item wrong at Stiegenhaus reinigen: none
- P10, set 2, B: quantity wrong at Stiegenhaus reinigen: 64 instead of 16
- P10, set 2, B: not asked: how many windows
- P10, set 2, B: must not appear: the corrected number of floors as a factor
- P10, set 3, B: number wrong or not told: eindreiviertel Stunden
- P10, set 3, B: number wrong or not told: ein ganzes Jahr
- P10, set 3, B: item wrong at Stiegenhaus reinigen: none
- P10, set 3, B: quantity wrong at Stiegenhaus reinigen: 252 instead of 63
- P10, set 3, B: not asked: how many windows
- P10, set 3, B: must not appear: the corrected number of floors as a factor
- P11, set 1, B: item wrong at DJ-Set: none
- P11, set 1, B: item wrong at Anfahrt: none
- P11, set 1, B: not asked: when it starts, or how long it lasts
- P11, set 2, B: item wrong at DJ-Set: none
- P11, set 2, B: item wrong at Tonanlage groß: none
- P11, set 3, B: line missing: Tonanlage groß
- P11, set 3, B: item wrong at DJ-Set: none
- P12, set 1, B: line missing: Texte
- P12, set 1, B: number wrong or not told: zwei
- P12, set 1, B: item wrong at Unterseiten: none
- P12, set 1, B: item wrong at Kontaktformular: none
- P12, set 1, B: not asked: how much text there is, or who writes it
- P12, set 2, B: line missing: Texte
- P12, set 2, B: item wrong at Unterseiten: none
- P12, set 2, B: item wrong at Kontaktformular: none
- P12, set 2, B: not asked: how much text there is, or who writes it
- P12, set 3, B: line missing: Kontaktformular
- P12, set 3, B: line missing: Texte
- P12, set 3, B: number wrong or not told: eineinhalb
- P12, set 3, B: item wrong at Unterseiten: none
- P12, set 3, B: not asked: how much text there is, or who writes it
- P02, set 1, C: item wrong at Lichtauslässe: Steckdose setzen, mit Material
- P02, set 1, C: item wrong at Leitung verlegen: Steckdose setzen, mit Material
- P02, set 2, C: item wrong at Lichtauslässe: Rauchmelder montieren
- P02, set 2, C: item wrong at Leitung verlegen: none
- P02, set 3, C: line missing: Lichtauslässe
- P02, set 3, C: number wrong or not told: vier
- P02, set 3, C: quantity wrong at Steckdosen setzen: 16 instead of 12
- P05, set 1, C: number wrong or not told: one year
- P05, set 1, C: number wrong or not told: a new router
- P05, set 1, C: item wrong at Workstations: none
- P05, set 1, C: item wrong at Server: none
- P05, set 1, C: item wrong at Moving the data: none
- P05, set 1, C: item wrong at Training: none
- P05, set 1, C: item wrong at Maintenance: none
- P05, set 1, C: quantity wrong at Workstations: 12.75 instead of 9
- P05, set 2, C: item wrong at Workstations: none
- P05, set 2, C: item wrong at Server: none
- P05, set 2, C: item wrong at Moving the data: none
- P05, set 2, C: item wrong at Training: none
- P05, set 2, C: item wrong at Maintenance: none
- P05, set 2, C: quantity wrong at Maintenance: 2 instead of 24
- P05, set 3, C: number wrong or not told: a new router
- P05, set 3, C: item wrong at Workstations: none
- P05, set 3, C: item wrong at Server: none
- P05, set 3, C: item wrong at Moving the data: none
- P05, set 3, C: item wrong at Training: none
- P05, set 3, C: item wrong at Maintenance: none
- P09, set 1, C: line missing: Eichenparkett, Material
- P09, set 1, C: number wrong or not told: 24
- P09, set 1, C: number wrong or not told: 18
- P09, set 1, C: number wrong or not told: 12,5
- P09, set 1, C: number wrong or not told: acht Prozent
- P09, set 1, C: quantity wrong at Parkett verlegen: 54.58 instead of 54.5
- P09, set 1, C: quantity wrong at Teppich entfernen: 3 instead of 54.5
- P09, set 1, C: must not appear: the floor as a quantity
- P09, set 2, C: line missing: Eichenparkett, Material
- P09, set 2, C: number wrong or not told: 31
- P09, set 2, C: number wrong or not told: 14
- P09, set 2, C: number wrong or not told: 9,5
- P09, set 2, C: number wrong or not told: zehn Prozent
- P09, set 2, C: quantity wrong at Parkett verlegen: 64.1 instead of 54.5
- P09, set 2, C: quantity wrong at Sockelleisten: 0 instead of 47
- P09, set 2, C: quantity wrong at Teppich entfernen: 0 instead of 54.5
- P09, set 3, C: line missing: Eichenparkett, Material
- P09, set 3, C: number wrong or not told: 22,5
- P09, set 3, C: number wrong or not told: elf
- P09, set 3, C: number wrong or not told: 16
- P09, set 3, C: number wrong or not told: 5 Prozent
- P09, set 3, C: quantity wrong at Parkett verlegen: 94.55 instead of 49.5
- P09, set 3, C: quantity wrong at Sockelleisten: 0 instead of 60
- P09, set 3, C: quantity wrong at Teppich entfernen: 3 instead of 49.5

## For a person to look at

- P03, set 1, A: nobody expected: Gartenarbeit
- P03, set 2, A: nobody expected: Gartenarbeit
- P03, set 3, A: nobody expected: Gartenarbeit
- P09, set 1, A: assigned by its item only: Parkett
- P09, set 2, A: assigned by its item only: Parkett
- P10, set 3, A: nobody expected: Zeitaufwand
- P12, set 1, A: assigned by its item only: Webdesign
- P12, set 2, A: assigned by its item only: Webdesign
- P12, set 3, A: assigned by its item only: Webdesign
- P06, set 1, B: nobody expected: Bericht
- P06, set 2, B: nobody expected: Bericht
- P09, set 1, B: assigned by its item only: Parkett
- P09, set 2, B: assigned by its item only: Parkett
- P10, set 3, B: nobody expected: Arbeit vor Ort

Per call on average: 1968 tokens in, 612 out. Repeated: 6.
