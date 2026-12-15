# Subject reading and assigning: measured results (ADR-0057 section 3)

Model `gemma4:12b` through a local Ollama, 2026-12-13. Synthetic fixtures only (`packages/bench/fixtures/`), never a real receipt.

- `synthetic-prompt2-before.*`: the synthetic benchmark with the extraction prompt 2 (before the subject was read), same model, same day.
- `synthetic-prompt3-after.*`: the same with prompt 3 (the subject of each tax row and of the document).
- `assigning-v1.*`: the assigning benchmark (`pnpm --filter @marie/bench assign -- --model gemma4:12b`), 60 invented subjects against the 30 expense categories of the Austrian template.

The stored result of 2026-11-25 (prompt 1) is not in the repository (`packages/bench/results/` is ignored); its weighted accuracy was 93.4 %.
Single documents flip between runs (supplierVatId: 19/20 or 20/20 with the same prompt), so differences of one document are noise.
