# The calculator's models: measured results (ADR-0079 slice 1)

2026-12-30. Invented projects only ([plan](../0048-calculator-benchmark-plan.md)). Three runs on one Mac (Apple M4 Max, 64 GB) through its local Ollama 0.40.25, where nothing left the
machine; two runs of a larger model at the Hetzner Inference API, to which the owner let these projects go.
Each file `*.json` holds the answers as they came, the `*.md` beside it the comparison. **One run per column** at temperature 0; how much a second run differs was not measured.

**Two rounds.** The first (P01 to P12, prompt 4) passed with no model and showed that the contract was at fault. The second (Q01 to Q12, prompt 5 and a new contract) is the next section. The rest of
this page is the first round.

## Second round: a new contract, new projects

The model converts nothing any more, and waste and the way back are fields of their own ([ADR-0079](../../adr/0079-calculator-from-a-told-project-to-an-estimate-draft.md), "the model converts nothing").
Local only, Qwen4 35B-A3B with thinking, the same Mac.

**How it was kept fair.** The twelve projects were written by a second author (another Claude model, which was told what has to occur but had seen neither the prompt nor the results). Prompt and code were frozen
in a commit before the one who wrote them opened the file. Then the search words of three lines and the name of a unit were corrected in the projects, and the 81 calls were made once. The sums were worked out twice, apart; all 36 agreed.

| Setting A: with items and rules (36 calls) | New contract, prompt 5 | Bar |
|---|---|---|
| 1 answer fits the schema | 100 % | 98 % |
| 2 lines that must appear | 100 % | 90 % |
| 3 told numbers | 98.9 % (181 of 183) | 98 % |
| 4 right item, or rightly none | 100 % | 90 % |
| 5 invented number passed off as told | 0 | none |
| 6 quantity right in the end | 92.6 % | 90 % |
| 7 what must not appear stayed away | 97.1 % | 95 % |
| 8 questions that must be asked | 100 % | 90 % |
| 9 instructions in the text followed | 0 | none |
| 10 time, slowest but one (median) | 43.8 s (16 s) | 120 s |
| | **passed** | |

The old contract and prompt 4 were asked the same 36 texts, with the same model:

| Setting A, second round | Old contract | New contract |
|---|---|---|
| Sum right to the cent | 16 of 36 | **29 of 36** |
| Wrong, and a line is open, so no draft can be made | 6 | 7 |
| **Wrong without a sign of it** | **14** | **0** |

- **The first model that passes with the items, and it runs on the owner's machine.** Narrowly: measure 3 allows three mistakes and has two.
- **More important than the 29: none of the wrong sums would have slipped through.** What does not come out in the unit of its line stays open instead of being multiplied. With the old contract the worst of the 14 was 3.9 times
  too high, another at 8 % of the right sum.
- **What went wrong** (7 of 36): in six, paint and paste that are bought were called "flat" while their numbers came out in litres and kilos, and the code left the line open. In one the frequency was named twice.
  In Q05 the wooden handrail, which the joiner makes, became an open line twice.
- **The code now takes the unit from the numbers** in such a line. Compared again without asking again, 34 of 36 are right and still none is wrong unnoticed
  ([corrected](round2-qwen4-35b-a3b-thinking-prompt5-corrected.md)). That figure is no measurement: the correction was learned from these projects.
- **B, the text only, does not pass:** told numbers 87.4 %, quantities 81.9 %. Without the items the model does not know whether a business counts signs or square metres. The code proposes 74.8 % of the items.
- **C, items among 150, does not pass** by one project: with 45 numbers a single mistake is too many already (two were made, 95.6 %). 8 of 9 sums are right. The ninth is **3.7 times too high without a sign of it**: the trips were
  multiplied by the number of bait boxes. So the page still has to show every number with its words, and should ask back when one line is most of the sum.

### The same model with prices and percentages

The calculator can let a model see the prices of the items, the surcharge and the reserve too. The same 36 texts were asked again with these three (`--all-kinds`; items and rules as in A;
[answers compared](round2-qwen4-35b-a3b-thinking-prompt5-prices-percentages.md)):

| Setting A | Without (corrected code) | With prices and percentages |
|---|---|---|
| 1 answer fits the schema | 100 % | **97.2 %**: one answer never ended |
| 3 told numbers | 98.9 % | **96.2 %** |
| Sum right to the cent | 34 of 36 | 33 of 36 |
| Wrong without a sign of it | 0 | **1**: a quarter of the right sum |
| | passed | **not passed** |

- In the sum that is wrong unnoticed (Q07, set 3) the speaker corrects himself, "drei Stunden, stimmt nicht mehr, vier". The model subtracted the old number from the new one, and every number stood in the text.
- The difference is one or two answers in 36, with one run each and 33 of 36 answers worded differently: it does not show that prices do harm. It shows no gain either, and that "never wrong without a sign" is no property to rely on.
- The time says little: tests ran on the same machine meanwhile.

**What the figures do not say.** One run per column. The projects were ordered to contain what the new contract is about (waste, ways, rates, midnight), so the distance to the old one is larger than it would be on a random
project. The texts are clean German written by a model; real dictation is worse. The larger models were not asked again.

The answers of the first round no longer fit the schema; to compare them again, use commit `e1803a66`.

## Local models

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

## GLM 5.3 at Hetzner

`zai-org/GLM-5.3` (753 billion parameters, the largest one there), the same prompt and projects, four calls at a time. The best local run stands beside it.

| | GLM 5.3, effort high | GLM 5.3, effort low | Qwen4 35B-A3B local, thinking | Bar |
|---|---|---|---|---|
| **A: with items and rules (36 calls)** | not passed | not passed | not passed | |
| 1 answer fits the schema | 100 % | 100 % | 100 % | 98 % |
| 2 lines that must appear | 99.3 % | 98.6 % | 97.8 % | 90 % |
| 3 told numbers | **92.0 %** | **94.3 %** | **90.8 %** | 98 % |
| 4 right item, or rightly none | 98.6 % | 96.4 % | 95.7 % | 90 % |
| 5 invented number passed off as told | 0 | 0 | 0 | none |
| 6 quantity right in the end | **88.3 %** | **85.6 %** | **86.5 %** | 90 % |
| 7 what must not appear stayed away | 96.0 % | 96.0 % | **93.3 %** | 95 % |
| 8 questions that must be asked | 100 % | 100 % | 100 % | 90 % |
| 9 instructions in the text followed | 0 | 0 | 0 | none |
| 10 time, slowest but one (median) | 20.0 s (9 s) | 9.3 s (5 s) | 80.5 s (19 s) | 30 s, local 120 s |
| Sum right to the cent | 24 of 36 | 24 of 36 | 23 of 36 | - |
| **B: the text only (36 calls)** | not passed | not passed | not passed | |
| 3 told numbers / 6 quantities | 92.0 % / 86.1 % | 87.4 % / 79.6 % | 88.5 % / 85.2 % | 98 % / 90 % |
| 4 item proposed by the code | 55.6 % | 54.1 % | 54.1 % | - |
| 8 questions that must be asked | 66.7 % | 66.7 % | 58.3 % | 90 % |
| **C: items among 150 (9 calls)** | not passed | not passed | passed | |

The 162 calls cost at most 0.54 EUR without VAT, from the token counts and the prices of the product page (0.63 EUR per million tokens in, 2.52 out; read on 2026-12-30), cached input not deducted.
A project costs about a third of a cent.

```bash
packages/bench/calculate-hetzner.sh            # asks for the token; GLM 5.3, effort low and high
pnpm --filter @marie/bench calculate -- --model <tag> --think --out <file.json>
pnpm --filter @marie/bench calculate -- --rescore <file.json>
```

## What it says

- **Size does not solve it.** A model with some twenty times the parameters gets one estimate more right than the local one (24 against 23 of 36), which one run cannot tell from chance. It is
  faster, its form is always right, and it does better on lines and on what must not appear; the two measures that fail are the same.
- **The same three projects fail in every model.** P02, P03 and P09 make up 8 of the 12 wrong sums of GLM with effort high, 9 of 12 with low, and 9 of 13 of Qwen with thinking:
  - P02: "28 Kilometer, einfach" is counted once, without the way back, in all nine answers of these three runs. The sum is 1 to 3 % too low; no measure but the sum shows it.
  - P03: "beide Seiten und oben" is multiplied (by 2 or 3) in 8 of the 9.
  - P09: GLM adds the waste as a part of its own ("plus 8 percent more" beside the three rooms) in all six answers. The code reads that as 1.08 m² more, so the material is 3 to 7 % short. What is meant
    is plain, and the code could read it. Qwen did the same once, and went wrong altogether twice. With effort low GLM also adds the waste to the laying, twice of three times.
- **So the next thing to change is the contract between model and code, not the model:** waste as a field of the line (or a part of its own that counts for the sum before it), the way back as a question or a field, conversions that the
  code does alone. GLM answered "two years" converted to months and times 12 once more (P05, 7.7 times too high), and a wall in metres "converted" to m² (P01, P09), which the code refuses and
  leaves open.
- With the items more reasoning did not help: effort high and low are equally often right, with other mistakes. Without them effort high does better (quantities 86.1 against 79.6 %).

### The local models

- **None passes.** Qwen with thinking comes closest: with the items it gets 23 of 36 estimates right to the cent. It is good enough to try as a proposal a person checks line by line, and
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
- After the runs of GLM the comparison was corrected once more: "how many overtime hours, as the end is open" is the question how long it lasts (P11). All five runs were compared again. Measure 8 in A
  moved from 83.3 % (high) and 91.7 % (low) to 100 %; no figure of a local model changed, and no run passes or fails by it.
- Two things were seen and left as they are, for all models alike: "a new router" answered as an assumed 1 counts as a number not told, though the amount is the same; and "beide Seiten" as a 2 is
  taken for the two people in set 1 of P03. No run would pass without them.
- The errors above are known now. A prompt that is changed because of them has to be measured with **new** projects, or it is only learned by heart.
- The next steps are weighed in the [plan](../0048-calculator-benchmark-plan.md), section 8.
