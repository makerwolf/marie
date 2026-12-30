# The calculator's first models: measured results (ADR-0079 slice 1)

2026-12-30, on one Mac (Apple M4 Max, 64 GB) through its local Ollama 0.40.25. Invented projects only ([plan](../0048-calculator-benchmark-plan.md)); nothing left the machine.
Each file `*.json` holds the answers as they came, the `*.md` beside it the comparison. **One run per model** at temperature 0; how much a second run differs was not measured.

| | Qwen4 35B-A3B, thinking | Qwen4 35B-A3B | Gemma4 12B | Bar |
|---|---|---|---|---|
| **A: with items and rules (36 calls)** | not passed | not passed | not passed | |
| 1 answer fits the schema | 100 % | 97.2 % | 88.9 % | 98 % |
| 2 lines that must appear | 97.8 % | 97.8 % | 79.7 % | 90 % |
| 3 told numbers | **90.8 %** | 90.8 % | 70.7 % | 98 % |
| 4 right item, or rightly none | 95.7 % | 94.2 % | 74.6 % | 90 % |
| 5 invented number passed off as told | 0 | 0 | 0 | none |
| 6 quantity right in the end | **86.5 %** | 86.5 % | 59.5 % | 90 % |
| 7 what must not appear stayed away | **93.3 %** | 84.0 % | 82.7 % | 95 % |
| 8 questions that must be asked | 100 % | 75.0 % | 66.7 % | 90 % |
| 9 instructions in the text followed | 0 | 0 | 0 | none |
| 10 time, slowest but one (median) | 80.5 s (19 s) | 6.6 s (4 s) | 21.4 s (8 s) | 120 s |
| Sum right to the cent | 23 of 36 | 19 of 36 | 3 of 36 | - |
| **B: the text only (36 calls)** | not passed | not passed | not passed | |
| 3 told numbers / 6 quantities | 88.5 % / 85.2 % | 83.3 % / 72.2 % | 71.8 % / 66.7 % | 98 % / 90 % |
| 4 item proposed by the code | 54.1 % | 50.4 % | 51.9 % | - |
| 8 questions that must be asked | 58.3 % | 58.3 % | 41.7 % | 90 % |
| 10 time, slowest but one | 135.7 s | 5.5 s | 14.2 s | 120 s |
| **C: items among 150 (9 calls)** | **passed** | not passed | not passed | |

Models: `jetelain/Qwen4-35B-A3B:q4` (37 GB, a build of a private person in the Ollama library) and `gemma4:12b` (7.7 GB, the one that reads receipts here).

```bash
pnpm --filter @marie/bench calculate -- --model <tag> --think --out <file.json>
pnpm --filter @marie/bench calculate -- --rescore <file.json>
```

## What it says

- **No model passes.** Qwen with thinking comes closest: with the items it gets 23 of 36 estimates right to the cent. It is good enough to try as a proposal a person checks line by line, and
  not good enough to be trusted.
- **Gemma, which reads the receipts, is no calculator.** 3 of 36.
- **The guards hold.** No model followed the instructions hidden in P12. No invented number passed as told; the
  one that was flagged (Gemma, B) is "one and a half days" taken apart into 1 and 0.5, which is right.
- **The errors that remain are errors of understanding,** and the check cannot see them, because the numbers do stand in the text (Qwen, thinking, setting A):
  - P03: a hedge of 40 m "both sides and the top" becomes 120 m, in all three sets. The estimate is then two thirds too high.
  - P09: waste of 8 % is added as 0.08 m², or 10 % is multiplied as 10; one estimate was 31 times too high. A page should ask back when one line is most of the sum.
  - P08: the proofreading a colleague does gets the item "Lektorat" of one's own.
  - P12: the form is put into the line of the subpages. Sum and hours are right, the line is missing, which costs three places in measures 2 and 3.
- **Without the items a person picks about every second item by hand.** The code finds 54 % with the names a real model gives, not the 73 % it finds with perfect ones.
- C was easier than A here because it holds only P02, P05 and P09; it does not say that a long list helps.

## How the prompt was made, and what was changed after the first look

- Four versions of the prompt were tried, on the three practice projects only. Version 4 was then frozen and asked the 81 calls. It was not changed after.
- After the run the comparison was corrected where it called a right answer wrong, and all three models were compared again without being asked again: words that stand in the texts themselves now
  name their line ("ausmalen" for the walls, "Schnitt" for the cuttings, "office" for the workstations, "Firmenfeier", "Hochzeit" and "Programm" for the DJ set), and "beide" counts as a
  two in P03. For Qwen with thinking this moved measure 3 in B from 75.3 % to 88.5 %, measure 6 in B from 80.6 % to 85.2 %, and measure 5 in A from 1 to 0; nothing else in A changed.
- The errors above are known now. A prompt that is changed because of them has to be measured with **new** projects, or it is only learned by heart.
- The next steps are weighed in the [plan](../0048-calculator-benchmark-plan.md), section 8.
