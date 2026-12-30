# ADR-0063: A second provider for reading receipts: an OpenAI-compatible API, with the Hetzner Inference API as the first tested destination

- Status: Accepted (the owner, 2026-12-19, after the measurements of stages
  A and B) and built the same day, see "As built (2026-12-19, the
  provider)" at the end. Never run against a real provider through the
  server.
- Decided by: the owner
- Date: 2026-12-19
- Builds on: [ADR-0030](0030-model-extraction-and-confidence-on-review.md)
  (a local model reads, MARIE scores),
  [ADR-0056](0056-extraction-set-up-in-the-web-app.md) (the setting per
  organization, "a cloud provider" named as not built),
  [ADR-0057](0057-proposals-for-category-and-tax-code.md) (subject,
  assigning, hint), [ADR-0059](0059-local-text-recognition-for-scans.md),
  [ADR-0060](0060-reading-text-pdfs-without-a-model.md) (rules and model
  together)

## Context

The reading of receipts by a model knows one provider: an Ollama on the
person's own machine or network. A person without a machine that runs a
vision model (a small VM, a NAS) has the rules of ADR-0060 only. The Hetzner
Inference API, a product since 2026-12-01, offers open-weight models with
image input, hosted in the EU, with a bearer token and billing per token.

The question is whether MARIE should send receipts there, and how. A receipt
that leaves the person's network is a different thing from a receipt that
travels to the person's own machine, so the answer is as much about consent,
the token and the cost as about the HTTP call.

How this paper was made: the code was read by a subagent and a sample of its
statements was checked by the main session; the Hetzner pages were read by a
subagent and the pages marked **M** below were read again by the main session
in a browser on 2026-12-19. Pages marked **S** are known from the subagent's
summary only. No request was sent with a token. Where Hetzner's pages say
nothing, this paper says "not stated".

## 1. What is there today

### Setting, check, commands

- Commands in `packages/receipts/src/commands-extraction-settings.ts`:
  `extraction_settings.get` (scope `receipts:read`), `.check` (scope
  `extraction_settings:write`, risk `read`, input `url`), `.set` (same scope,
  risk `irreversible`, so an agent's change waits for the owner; its preview
  names old and new state, address and model). The scope is owner-only
  (`packages/server/src/web/catalog.ts`), not people-only: an agent may call
  `.set` and the owner approves.
- `.set` and `.check` define no `auditInput`: the audit log and a pending
  action hold the whole input. That is right for an address and a model tag
  and wrong for a token (section 6).
- Table `extraction_setting` (migration 0091), one row per organization
  behind row-level security: `state` (`off`, `ollama`, by a CHECK), `url`,
  `model`, `trusted_network`, the actor and time of the last change.
- `textRecognition` is no setting. `.get` reports whether the files of the
  text recognition lie in `MARIE_OCR_DIR`
  (`packages/server/src/extraction-job.ts`, `textRecognition()`).
- The word `ollama` is fixed in more places than the table: the enums of the
  commands, `packages/receipts/src/commands-shared.ts` (`readingSetting`,
  `extractionState.provider`), `packages/receipts/src/extraction-setting.ts`,
  `packages/db/src/schema.ts`, and `provider: 'ollama'` where the job stores
  a run. The column `provider` of a stored run is free text of 1 to 50
  characters, so a new name needs no migration there.
- Web: `packages/web/src/features/extraction/ExtractionPage.tsx`. The model
  is chosen from the list the check returned, never typed. For an address
  that is not this machine a checkbox carries the statement
  `trustedNetwork`.

### The call

- `packages/extraction/src/ollama-vision/client.ts` speaks Ollama's own API
  over `node:http`: `GET /api/version`, `GET /api/tags`, `POST /api/show`,
  `POST /api/chat` (streamed NDJSON). HTTP only, no redirect followed, the
  answer capped at 4 MiB.
- The request of a document (`ollama-vision/index.ts`): a system prompt, one
  user message with the pages as bare base64 strings in Ollama's `images`
  array, `format` set to the JSON schema, `temperature 0`, `seed 42`,
  `num_ctx 16384`, `num_predict 2048`, `think: false` for a model that
  thinks, 180 s per document. No retry exists anywhere.
- The check (`ExtractionJob.probe`): version, model list, then `/api/show`
  per model; kept are models with the capability `vision` and without a mark
  of a remote model. Cloud models of Ollama are refused by name and by mark
  (`assertNotCloudModelName`, `verifyLocalModel`).
- Addresses: `assertAllowedUrl` and `filteredLookup` allow loopback and the
  private ranges only, and drop DNS answers outside them at every
  connection. A public host is refused by design. `trustedNetwork` is
  checked when the setting is saved (`extraction_trust_needed`), not per
  request.
- Failure codes of a run (`MODEL_FAILURE_CODES`,
  `packages/receipts/src/extraction.ts`): `provider_unreachable`, `timeout`,
  `provider_refused`, `provider_error`, `invalid_output`, `file_unreadable`,
  `extraction_error`. Codes of the check (`PROBE_FAILURES`,
  `extraction-setting.ts`): `address_not_allowed`, `unreachable`, `timeout`,
  `provider_error`, `no_vision_model`, `busy`, thrown as `extraction_<code>`,
  beside `extraction_model_unavailable`, `extraction_trust_needed`,
  `extraction_not_set_up`.
- One document at a time per server (`ExtractionJob`, the model lane); the
  rules have a lane of their own. The queues live in memory.

### Is there a provider abstraction?

Half of one. Three seams are neutral already:

- `Extractor` in `packages/extraction/src/input.ts` with
  `location: 'local' | 'cloud'`;
- `JobExtractor` and the injected `extractorFor(url, model)` of
  `ExtractionJob` (the seam the tests use);
- `ExtractionPort` in `commands-shared.ts`, through which the command
  package asks for a check without knowing HTTP.

Everything behind them is Ollama: the client, the check, the request type
`{url, model}`. What is neutral in substance but lies in the folder
`ollama-vision/`: the prompts and the schema (`spec.ts`), the tolerant JSON
reader (`parse.ts`), the conversion to cents and dates (`convert.ts`), the
confidence (`confidence.ts`), the roles, the tax note and the page rendering
(`render.ts`). A second provider needs a second client and a second check,
and this neutral part moved out of the folder; it needs no new pipeline.

### How pages reach the model

- A PDF is drawn page by page with pdfjs onto a canvas, the longer side
  1600 px, PNG, at most 3 pages; further pages are not sent. A JPEG or PNG
  passes unchanged when it is upright and at most 1600 px, else it is
  turned, scaled and encoded again.
- The model sees pictures only. The text (text layer, else the server's own
  recognition) goes to the rules (`text-rules-6`) and to the scoring of the
  model's values, never to the model.
- The answer is one JSON object of strings "as printed"
  (`INTERMEDIATE_JSON_SCHEMA`: kind, supplier, number, dates, currency,
  totals, `taxLines` with rate, base, tax and subject, IBAN, reference).
  MARIE validates it with a strict zod twin, converts in code and computes
  every confidence itself (`supported`, `check`, `doubt`); the model is
  never asked how sure it is.
- `packages/extraction/src/joint/merge.ts` joins rules and model
  (`readers_agree`, `readers_differ`, `read_by_rules`).
- A second, text-only call assigns categories: the organization's category
  names, the subjects and the person's hint go to the model (`assign.ts`).
  With an external provider these leave the network too.

### Secrets

A mechanism exists and fits. `SecretBox`
(`packages/server/src/web/secret-box.ts`): AES-256-GCM, key from
`MARIE_SECRET_KEY`, the organization bound in as additional data, rotation
through `MARIE_SECRET_KEY_PREVIOUS` and `pnpm secrets:reseal`. The closest
model is the bank fetch key (`packages/bank/src/commands-fetch-key.ts`,
migration 0051): a people-only scope, `actors: ['user']`, the secret logged
as `(not logged)`, one live call before storing, `get` answers `configured`
and `setAt` only, a sealed `bytea` column with its own `*_secrets` and
`*_reseal` functions.

### Calls to the outside

`ExternalCallGate` (`packages/server/src/external-calls.ts`, three slots)
bounds calls made inside a command's transaction; the check uses it, the
reading in the background job does not. No shared helper exists for "a
public host, HTTPS only, never a private address"; mail and the Ollama
client each carry their own address rules.

### Benchmark

`packages/bench` runs extractors (`ollama-vision`, `text-rules`, `joint`)
over a data set with a manifest, splits `dev` and `heldout`, tags (`scan`,
`photo`, `multi_page`, `foreign_currency`, `reverse_charge`, `two_rates`,
`till_receipt` and others) and scores per field. Three things matter here:

- `assertPrivacyAllowed` (`packages/bench/src/run.ts`) refuses every
  extractor that is not `local` on a data set that is not synthetic, with
  "deliberately no way to override this".
- The results hold no latency per document and no token counts.
- The ground truth of the private set comes from the sevdesk export
  (`packages/bench/src/sevdesk/`); nothing reads booked receipts out of a
  running MARIE.

## 2. The Hetzner Inference API, as its pages say

Sources, all read on 2026-12-19:

| Key | Page | Read by |
|---|---|---|
| C | <https://docs.hetzner.com/ai/inference-api/api-usage/compatibility/> (last change 2026-11-11) | M |
| L | <https://docs.hetzner.com/ai/inference-api/api-usage/limits/> | M |
| Mo | <https://docs.hetzner.com/ai/inference-api/models/models-and-licences/> | M |
| E | <https://docs.hetzner.com/ai/inference-api/troubleshooting/error-codes/> | M (to "Checking the Inference Token") |
| D | <https://docs.hetzner.com/ai/inference-api/data-protection/> (last change 2026-12-11) | M |
| O | <https://docs.hetzner.com/ai/inference-api/overview/> | M |
| P | <https://www.hetzner.com/ai/inference-api/> (product page, prices) | M |
| PP | <https://www.hetzner.com/legal/privacy-policy/>, section 4.5.2 | M |
| T | <https://docs.hetzner.com/ai/inference-api/getting-started/creating-an-inference-token/> and `.../manage-api-tokens/` | S |
| B | <https://docs.hetzner.com/ai/inference-api/billing/> | S |
| F | <https://docs.hetzner.com/ai/inference-api/faq/> | S |
| A | <https://docs.hetzner.com/ai/inference-api/api-usage/anthropic/> | S |
| PR | <https://www.hetzner.com/pressroom/taking-control-of-ai-hetzner-introduces-its-own-inference-api/> (2026-12-01) | S |

### Address and status

- Base URL `https://inference.hetzner.com/v1` (C, P). For the Anthropic SDK
  the base is `https://inference.hetzner.com`, the SDK adds `/v1` (C).
- `/api/v1` stands on none of the pages read. The old address of the
  Experiments documentation now redirects to the overview (seen by M).
  Whether `/api/v1` is still served: not stated. MARIE would use `/v1`.
- Endpoints: `GET /v1/models`, `POST /v1/chat/completions`,
  `POST /v1/responses`, `POST /v1/embeddings`, `POST /v1/messages`,
  `POST /v1/messages/count_tokens`. Not supported among others:
  `/v1/files`, `/v1/batches`, `GET /v1/models/{model}` (C).
- No SLA (F). "GA" or "beta" stands nowhere; the press release says
  available (PR).

### Models

| Model | Name in the API | Tasks | Context | Input / cached / output, EUR per million tokens, excl. VAT |
|---|---|---|---|---|
| GLM 5.3 Flash | `zai-org/GLM-5.3-Flash` | chat, code, vision | 1 048 576 | 0.10 / 0.025 / 0.40 |
| Qwen4 35B | `Qwen/Qwen4-35B-A3B` (Mo), `Qwen/Qwen4-35B-A3B-FP8` (L) | chat, code, vision | 1 048 576 | 0.055 / 0.010 / 0.33 |
| GLM 5.3 | `zai-org/GLM-5.3` | chat, code | 1 048 576 | 0.63 / 0.158 / 2.52 |
| Bienenelfe 1 | `Aleph-Alpha/Bienenelfe-1` | chat, code | 262 144 | 0.07 / 0.018 / 0.28 |
| BGE M3 | `BAAI/bge-m3` | embedding | 8 192 | 0.01 / none / free |

(Mo, L, P.)

- **Images are read by GLM 5.3 Flash and Qwen4 35B only; the plain GLM 5.3
  does not** (C: "Image input: For GLM 5.3 Flash and Qwen4 35B"). The
  starting point of this work named GLM 5.3; the model with vision is the
  Flash one.
- The two pages disagree on the name of Qwen4 35B. The name must be read
  from `GET /v1/models`, not typed from the documentation.
- `GET /v1/models` lists the models the token may use; the name is the field
  `id`; some models appear a second time under another name
  (`z-ai/glm-5.3-flash`); the context size stands in `max_model_len` (Mo, L,
  E). A field that says whether a model reads images: not stated, and the
  page shows no response schema. **Vision cannot be learnt from the list as
  documented.**
- Model names are case-sensitive; an unknown name gives 401, on purpose (C,
  E). A model that is shut down is announced "usually" two months before and
  then gives 401 too; nothing is redirected (Mo).
- Qwen4 35B "sometimes inserts Chinese or words from other languages"; the
  page advises to check answers for such characters and send again (Mo).

### Images

- Base64 data URLs only (`data:image/png;base64,...`); an external URL is
  refused with 400 (C, E). This is what MARIE needs: no receipt behind a
  public address.
- Formats: JPEG, PNG, WebP, GIF, BMP, TIFF for Qwen4 35B; HEIC is refused.
  For GLM 5.3 Flash: not stated (C).
- A request may be 32 MiB; larger gives 413. No own limit for the size or
  number of images is named (L). Three PNG pages of 1600 px stay far below.
- How an image counts in tokens: not stated.
- No PDF input: `document` and `file` blocks are refused (C). MARIE draws
  the pages itself anyway.

### Structured output and parameters

- `response_format` with `json_object` or `json_schema` and tool calling are
  listed as supported (C). Whether `strict` is honoured, whether the answer
  is forced to the schema, whether both vision models support it: not
  stated.
- A field the API does not know causes no error (C). A `response_format`
  that were ignored would therefore go unnoticed; MARIE's strict validation
  of the answer stays the judge, and the measurement of section 3 counts it.
- `seed`, `max_tokens` (at most 65 536, reasoning included), `stop`,
  streaming; "Default values for parameters such as temperature and top_p
  depend on the model", to be set in the request (C).
- Reasoning: `reasoning_effort` on `/v1/chat/completions`. GLM 5.3 Flash
  knows `low`, `high`, `max`, default `max`; "With low, GLM 5.3 Flash does
  not reason" (C); a level it does not know silently becomes `max` (Mo).
  Qwen4 35B knows `none`, `low`, `high`, `xhigh`, default `high`; an unknown
  level gives 400 (Mo). **The right value differs per model and the wrong one
  is silent and expensive on GLM**, so it cannot be one constant.
- Reasoning tokens count as output and against `max_tokens` (L). Prompt
  caching is always on and cannot be switched off; the prefixes are held in
  memory for a short time (O, D).

### Limits and errors

- 100 requests per minute per model and token, as a token bucket (L).
  A limit of tokens per minute: not stated.
- 300 s per request on the server, then 504 (L). MARIE's 180 s lie below.
- 400 bad request or unsupported; 401 token invalid **or model unknown**;
  404 wrong route; 413 too large; 429 rate limit **or consumption cap**; 504
  timeout; 5xx their side (E). There is no 402.
- The two meanings of 429 differ in the response text only (`rate limit
  exceeded`, `token limit exceeded`), and the page says the texts may change
  and code shall go by the status (L, E). `Retry-After` in seconds comes
  "with a 429" (L); whether also with the cap: not stated.
- Some errors are plain text, some JSON (`{"error": {"message": ...}}`) (E).
- 401 for a bad token and for a bad model name are told apart with
  `GET /v1/models`, as the page itself advises (E).

### Token, cap, billing

- A token is made in the Hetzner Console (project, Inference), shown once;
  it reaches every model; an expiry or a scope per model: not stated (T).
- Every token has a consumption cap per calendar month, 1 to 20 000 Euro,
  default 10 Euro, excluding VAT, changed in the Console. At the cap further
  requests are refused; a running request finishes, so the month can end
  slightly above (L). 20 tokens per account (L).
- Rotation by hand: new token, switch, delete the old one; deleting revokes
  at once (T).
- Billed afterwards with the monthly invoice, at least 0.01 Euro per line
  (B). A free tier and an alert before the cap: not stated.

### OpenAI or Anthropic interface

The OpenAI one (`/v1/chat/completions`). Reasons:

- `response_format` with a JSON schema is listed for it. For
  `/v1/messages`, structured output is not stated; only tool use is (C, A).
- `GET /v1/models` belongs to it, and the check needs it.
- The same client then reaches other hosts that speak this protocol: other
  providers, a vLLM or llama.cpp server of one's own, and Ollama itself.
- With `/v1/messages` a model that reasons by default reasons unless told
  otherwise, and `thinking: disabled` "does not fully turn off reasoning" on
  GLM 5.3 Flash (C). The OpenAI side has one parameter for it.

No SDK is needed: one POST and one GET over `node:https`, as the Ollama
client does it over `node:http`.

### Data protection, in Hetzner's words

- "We process your requests exclusively on our servers in the EU, at our
  locations in Germany and Finland"; the location cannot be chosen (D).
- Prompts and outputs are not stored ("zero retention") and not used to
  train or improve models, for every customer without a setting (D, PP).
  The overview adds: "neither on disks nor in logs" (O).
- The models run on Hetzner's own infrastructure; requests "are not sent to
  the developer of the model" (D). No sub-processor is named for the product
  (PP).
- Stored for 90 days: IP address, model, the settings of the request, token
  counts, technical data, request id and token id. Logs of managing the
  service: 9 days. Further technical error logs: at most 60 days. Billing
  data: 8 years (PP 4.5.2).
- "Where we process personal data on your behalf, we act as a data
  processor" (PP). A data processing agreement is made and downloaded in the
  customer account, `https://accounts.hetzner.com/account/dpa` (D); the FAQ
  says the existing form covers the product (F).
- ISO 27001 is named for the data centres (P, PR); for the product itself:
  not stated. Abuse monitoring: not described.

Nobody with legal training has read this. Whether the agreement is enough
for receipts, which name other people, is a question for the person who
runs the business, not one MARIE answers.

## 3. Measuring before deciding

Reading the pages cannot say whether GLM 5.3 Flash or Qwen4 35B read an
Austrian till receipt better than `gemma4:12b` on the owner's machine. The
decision of section 4 should follow a measurement, and the measurement
needs only the first two tickets of section 8.

### Two stages

**Stage A, synthetic set** (`packages/bench/fixtures/synthetic`; no real
receipt leaves the machine; needs a token and nothing else). It settles the
technical points the pages leave open:

- does `data:image/png;base64` work with both models, and how many prompt
  tokens does a page of 1600 px cost;
- is `response_format: json_schema` honoured (share of answers that pass
  the strict schema, with and without it);
- does `reasoning_effort` `low` (GLM) and `none` (Qwen) give zero reasoning
  tokens in `usage`;
- the shape of `GET /v1/models` and the real name of Qwen4 35B;
- the body and headers of 401 and 429 (a second token with the cap of
  1 Euro reaches the cap quickly).

**Stage B, real receipts**, only after the owner's answer to question 1 of
section 9 and the data processing agreement. Same receipts, three readers,
each through the joint path of the server (rules and model merged, as in
production):

1. `gemma4:12b` on Ollama (today's setting);
2. GLM 5.3 Flash;
3. Qwen4 35B.

### Test set and ground truth

- The existing private set under `bench-private/` with its tags; a run
  reports per tag, so a tag with fewer than about ten documents is filled
  up first: scan, photo, text PDF, more than three pages, foreign currency,
  reverse charge, several rates, till receipt.
- Ground truth "from receipts booked in MARIE" needs an exporter that does
  not exist: a script that reads booked receipts through the API of a
  running server (`receipt.list`, `receipt.get`, the file) and writes a
  bench data set, refused unless `git check-ignore` says the target is
  ignored (the guard of `packages/bench/src/sevdesk/guard.ts`). Its limit is
  named now: a booked value that began as a proposal of `gemma4:12b` and was
  not corrected favours that model. The run should therefore use the labels
  `reviewed` or `verified-only` where they exist, and the report should say
  how many labels were checked by hand.
- Nothing of the set, no result with values and no token enters the
  repository. The result files of a private set hold outcomes and reason
  codes only, as today.

### What is measured

Per reader, per field and per tag:

- right, wrong, missing: supplier name, supplier VAT id, document number,
  document date, currency, gross, and net and tax per rate (the existing
  field list and weights of `metrics.ts`);
- agreement with the server's own reading: the shares of `readers_agree`,
  `readers_differ` and `read_by_rules` (the reason codes are in the results
  already), and how often a field marked `supported` is wrong;
- answers that fail: not JSON, not the schema, cut off, characters outside
  the Latin script (the Qwen note);
- time per document (median, 90th percentile), new in the result file;
- tokens per document from `usage` (prompt, cached, completion, reasoning),
  new in the result file, and from them the cost at the prices of section 2.

One more column costs nothing and answers a design question: from the three
result files a script computes what "local first, external only where the
local reading is unsure" would have given (how many receipts would have
left, and the accuracy of the mix).

### What has to change in the bench

- An extractor `openai-vision` (the client of ticket 1), with `--base-url`,
  `--model`, `--reasoning-effort`; the token from the environment variable
  `MARIE_BENCH_TOKEN` only, never an argument, never printed.
- The privacy guard keeps refusing by default. It lets a non-local extractor
  onto a private set only when the manifest of that set, which lies outside
  the repository and is written by the owner by hand, names the host:
  `"allowedHosts": ["inference.hetzner.com"]`. No command-line switch.
- Time and `usage` per document in the result.

### Draft of the run

```bash
# Stage A: synthetic, technical points
export MARIE_BENCH_TOKEN="$(cat private/hetzner-inference.token)"
for model in zai-org/GLM-5.3-Flash "$QWEN_ID_FROM_MODELS"; do
  pnpm --filter @marie/bench bench -- \
    --dataset packages/bench/fixtures/synthetic --split all \
    --extractor openai-vision \
    --base-url https://inference.hetzner.com/v1 --model "$model"
done

# Stage B: the private set, three readers through the joint path
pnpm --filter @marie/bench bench -- --dataset bench-private/sevdesk \
  --split heldout --labels reviewed --extractor joint \
  --reader ollama --model gemma4:12b
pnpm --filter @marie/bench bench -- --dataset bench-private/sevdesk \
  --split heldout --labels reviewed --extractor joint \
  --reader openai --base-url https://inference.hetzner.com/v1 \
  --model zai-org/GLM-5.3-Flash --reasoning-effort low
# ... the same for Qwen4 35B with --reasoning-effort none
node packages/bench/dist/src/compare.js packages/bench/results/*heldout*.json
```

`--reader`, `--base-url`, `--reasoning-effort` and `compare.js` do not
exist yet; they are ticket 2.

### Cost of the measurement

Unknown until stage A, because the token count of an image is not stated.
As plain arithmetic, not a measurement: a receipt of 10 000 prompt tokens
and 1 000 answer tokens costs 0.14 cent on GLM 5.3 Flash and 0.09 cent on
Qwen4 35B. The token for the measurement should carry a low cap (5 Euro).

## 4. Options

### A. A state `hetzner`

For: the simplest form; MARIE knows the address, the models, the facts for
the consent. Against: every further host (another provider, a server of
one's own with vLLM) is a new state, a migration and a new page; MARIE
would name one company in its data model.

### B. A state `openai_compatible`, entirely free

For: one client for every host. Against: the consent would rest on what the
person types about a host MARIE knows nothing of; vision cannot be learnt
from `/v1/models`; the reasoning parameter differs per model and fails
silently.

### C. A state `openai_compatible` with destinations MARIE knows (recommended)

The protocol is generic, the knowledge is a small table in the code:

- The setting stores `state: 'openai_compatible'`, the base URL (HTTPS), the
  model name and the reasoning level.
- A **known destination** is an entry of a table in `@marie/extraction`:
  host, name of the provider, country of processing, what the provider says
  about storage, the link to its data protection page, the date MARIE read
  it, and per model that was measured the reasoning level to send. Hetzner
  is the first and only entry. The web page offers it by name and fills in
  the address.
- An **own address** is allowed too: the person types the base URL. For a
  host in the private ranges the rules of today hold (`trustedNetwork`, and
  plain HTTP allowed there, for a vLLM in the own network). For a public
  host MARIE shows that it knows nothing about it, and the person states
  provider, country and storage themselves.
- The **check does not trust the model list**. It reads `/v1/models` (token
  valid, model names) and then sends one built-in synthetic receipt (a small
  PNG of MARIE's own, with invented values) to the chosen model and compares
  the answer with the known values. That one request proves what no list
  says: the model reads images, data URLs are accepted, the schema is
  honoured, reasoning is off. It costs a fraction of a cent and is said so
  on the page.

Against: the table ages (a new model, a changed statement), and a known
destination is a statement of MARIE that somebody must keep true. The date
in the table and the link are shown for that reason.

This is the owner's leaning ("generic, Hetzner first") with one addition:
generic in the protocol, specific in what is claimed.

## 5. Recommended design

Only if the measurement supports it. The points are numbered so that the
owner can strike single ones.

1. **State and fields.** `state` gains `openai_compatible`. New columns:
   `reasoning_effort` (text, null), and the consent of point 3. `url` holds
   the base URL. The checks for `ollama` do not change: an Ollama cloud
   model stays refused there.
2. **Client.** `packages/extraction/src/openai-chat/`: `node:https`, no
   redirect followed, the answer capped, a deadline of 180 s. For a public
   host DNS answers in private, loopback and link-local ranges are dropped
   (the mirror of today's filter), so a public name cannot be turned towards
   the inside. Pages as `image_url` parts with a data URL, the prompts and
   schema of today unchanged, `response_format` `json_schema`,
   `temperature 0`, `seed 42`, `max_tokens`, `reasoning_effort` from the
   setting, no streaming needed. `usage` is returned with the reading.
   `location: 'cloud'` for a public host.
3. **Consent of its own.** Not `trustedNetwork`. Saving a public destination
   needs `externalProvider`, an object the person confirms: provider name,
   host, country of processing, the statement about storage, and
   `agreementConcluded` (the person says the data processing agreement
   exists; MARIE cannot check it). For a known destination MARIE fills in
   the first four and the person confirms; for an own address the person
   writes them. The row stores the object, the time and the person. The
   consent is bound to the host: another host needs a new one. Only a person
   gives it (the owner, 2026-12-19): through a command of its own with
   `actors: ['user']`, as for the token, whose input the audit log holds.
   An agent's `extraction_settings.set` to a public host without a stored
   consent for that host is refused with `extraction_consent_needed`; with
   one, it waits for approval as today. The page says in one sentence each what leaves: the
   pictures of the pages, and for the assigning the category names, the
   subjects and the person's hint.
4. **Token.** A command of its own, `extraction_token.set` and `.clear`,
   after the bank fetch key: a people-only scope, `actors: ['user']`, so no
   agent and no MCP tool ever carries it; `auditInput` logs `(not logged)`;
   a table `extraction_token` (organization, sealed `bytea`, set at, set
   by) with `*_secrets` and `*_reseal` functions and a line in
   `resealSecrets`; additional data `extractionTokenAad(organizationId)`.
   `extraction_settings.get` answers `tokenConfigured` and `tokenSetAt`,
   nothing of the token. The token is not a field of
   `extraction_settings.set`, because that command is open to agents and
   its input lies in pending actions and the audit log. Rotation is setting
   a new one. The client never puts the token or the provider's response
   text into an error; errors are codes.
5. **Failures.** New run codes: `provider_auth` (401 and `GET /v1/models`
   fails too), `model_unavailable` (401 and the list answers: the model
   name is gone, the shut-down case), `provider_budget` (429 with the cap),
   `request_too_large` (413). The rate-limit 429 and 5xx are retried, the
   first retries in this code: at most two, after `Retry-After` or with
   backoff, inside the 180 s. Because the two meanings of 429 differ by text
   only, the rule is: `Retry-After` present and short, retry; else or still
   429 after the retries, `provider_budget` with a sentence that names both
   causes. After `provider_auth`, `model_unavailable` or `provider_budget`
   the organization's model lane pauses: receipts are read by the rules
   (the path `storeRulesInstead` of today), the page shows the cause, and
   the next save or check lifts the pause. Nothing hammers a dead token.
6. **Cost.** The hard limit is Hetzner's cap on the token; the page says so
   and recommends a token of its own for MARIE with a low cap. MARIE stores
   the token counts of every run and shows the sum of the month on the
   settings page, in tokens. No Euro amount in the first slice (prices are
   the provider's and change) and no budget of MARIE's own; an optional
   limit of documents per month can follow if the owner wants a second
   brake.
7. **What a receipt says.** A stored run names the host as its provider; the
   note on the review page says where the receipt was read. This is rule 5
   of `docs/AI.md` 4.5 (every external call logged: provider, model,
   document, time) fulfilled by the run rows.
8. **One provider per organization**, no fallback chain in the first slice.
   "Local first, external only when unsure" halves nothing that matters
   before it is measured: it keeps two setups alive, makes the consent
   harder to say in a sentence, and the local model must exist anyway. The
   comparison script of section 3 gives the numbers; the question returns
   with them. What exists without building: when the external model fails,
   the rules' reading is stored.
9. **Not sent.** The switch "never send this receipt to an external
   provider", per receipt and by supplier (`docs/AI.md` 4.5, rule 4), is a
   ticket of its own after the first slice; until then the person turns the
   reading off for an upload by answering "no" to the question before the
   first reading (ADR-0057).
10. **Tenants.** Setting, consent and token are per organization already;
    row-level security covers the new table. The extractor cache key gains
    the organization, so two organizations with the same host and model
    never share a client that holds a token. For a hosted MARIE a later
    question is a token of the installation that the operator offers to its
    customers: then the operator is the processor and Hetzner its
    sub-processor, usage must be counted per organization (the run rows do
    that), and a limit per organization becomes necessary. Not built now;
    nothing above blocks it.

### What changes for agents and the generated files

- `extraction_settings.get/set/check` change their schemas: the client
  `packages/web/src/api/generated.ts` and
  `docs/handbuch/befehle/extraction_settings.md` are generated again
  (`pnpm web:generate`); the MCP tools follow by themselves.
- `.check` gains the inputs for the new state and reads the stored token
  (it never takes one).
- A new scope for the token: `scope-messages.ts`, `HUMAN_ONLY_SCOPES`,
  `OWNER_ONLY_SCOPES`, the scope list of the server.
- Guides and handbook: the page of the Belegerkennung, `docs/AI.md`
  (the cloud rules become real), `docs/DEPLOYMENT.md` (the server needs
  outbound HTTPS to the chosen host).
- Migration: one, the next free number (0103 on 2026-12-19): the CHECK of
  `state`, the row CHECK, the new columns, the table of the token with its
  functions.

## 6. Risks, named

- Receipts name people. The decision to send them to a processor is the
  business owner's, with an agreement; MARIE shows facts and stores the
  confirmation, it gives no legal assurance.
- "Zero retention" is the provider's statement. Metadata (IP address, model,
  token counts) is kept 90 days.
- No SLA, models shut down with about two months' notice, and a shut-down
  model answers 401. The rules keep reading; the page must say why the model
  does not.
- A silently ignored parameter (`response_format`, an unknown reasoning
  level on GLM) costs money or quality without an error. The check with the
  synthetic receipt and the token counts per run are the guard.
- The provider can change prices, models and its statements. The table of
  known destinations carries a date for that.

## 7. Not proposed

- The Anthropic-compatible interface (section 2).
- Sending the recognised text to a model without vision (Bienenelfe 1,
  cheaper, German). It would be a second pipeline with other prompts; worth
  a spike only if both vision models disappoint.
- Sending a PDF as a file (not supported by the API).
- An SDK dependency.

## 8. Steps, each small and testable

Before the decision:

1. **Client `openai-chat`** in `@marie/extraction`, and the neutral files
   moved out of `ollama-vision/` (a move without a change of behaviour; the
   golden versions of prompt, schema and post-processing stay). A mock
   server `mock-openai.ts` beside `mock-ollama.ts`. Tests: request shape
   (data URLs, schema, reasoning level), the token only in the header, no
   redirect, private address refused for a public host, the mapping of 400,
   401, 413, 429 with and without `Retry-After`, 504, plain-text and JSON
   error bodies, an empty answer with `finish_reason: length`.
2. **Bench**: extractor `openai-vision`, `--reader` for `joint`, time and
   usage in the result, `allowedHosts` of the manifest, `compare.js`. Tests
   with the mock; the guard still refuses without the manifest entry.
3. **Exporter** of booked receipts from a running MARIE into a bench data
   set: not built (the owner, 2026-12-19: the existing private set is the
   ground truth).
4. **Measurement**, stage A, then B (the owner's token; the main session
   reads aggregates only). The result goes into this ADR as tables and
   decides sections 4 and 5.

After the decision, if it is yes:

5. **Migration and setting**: state, columns, repository (PostgreSQL and
   in-memory), command schemas without the token; `.set` for the new state
   refuses without consent (`extraction_consent_needed`). Unit and database
   tests; generated files.
6. **Token**: table, sealing, reseal, the two commands, `tokenConfigured`
   in `.get`. Tests: an agent cannot see or call it, nothing of the token in
   the audit log, pending actions, outputs or logs, reseal after a key
   change.
7. **Check**: `ExtractionPort.probe` for the new state (model list, then
   the synthetic receipt), through the gate. Tests with the mock: no token,
   bad token, model gone, model without vision, schema ignored.
8. **Job**: `extractorFor` takes the setting instead of `(url, model)`, the
   cache key with the organization, the new failure codes, retries, the
   pause. Tests through the in-memory server; the rules stored when the
   model fails.
9. **Web**: the provider choice, the consent block, the token field, the
   check result, the month's tokens; the approval preview; German and
   English; the handbook page. Component tests and one e2e with the mock.
10. **Review page and documents**: the place of reading in the note;
    `docs/AI.md`, deployment notes, the agent guides.
11. Later, own tickets: "never send this receipt", a limit per month, the
    escalation "local first" if the numbers speak for it, a token of the
    installation for hosting.

## 9. Open

### Answered by the owner (2026-12-19)

1. **Real receipts to Hetzner for the measurement: not yet.** Stage A
   (synthetic receipts) runs first. The rule on `private/` and
   `bench-private/` stays as it is, and so does the guard of the bench; the
   owner decides on stage B when the figures of stage A are there. Until
   then nothing is known about Hetzner's models on the owner's photos and
   scans.
2. **Option C**: a state `openai_compatible`, destinations MARIE knows,
   the check by a synthetic receipt.
3. **Consent**: the five facts as proposed (provider, host, country,
   storage statement, "the agreement is concluded"), given by a person
   only. An agent cannot give it and cannot move the reading to a public
   host that has none (section 5, point 3).
4. **Cost**: Hetzner's cap on the token and the token counts in MARIE; no
   limit of MARIE's own in the first slice.
5. **Ground truth**: the existing private set. No exporter (ticket 3 of
   section 8 falls away). This matters only once stage B is allowed.
6. **Plain HTTP** to an OpenAI-compatible server in the own network is
   allowed under `trustedNetwork`, as for Ollama; every public address
   needs HTTPS and the consent.
7. **Hosting later**: a token per organization. A token of the
   installation is not designed in; if it is ever wanted, that is a
   decision of its own (the operator would then be a processor towards the
   customers).

Next: tickets 1 and 2 of section 8, then stage A with a token of the owner
that has a low cap.

### Not stated by Hetzner, to be settled by stage A

- A field for image input in `GET /v1/models`, and the shape of that
  response.
- The true name of Qwen4 35B (two pages, two names).
- Whether `json_schema` is forced, and `strict`.
- Image formats of GLM 5.3 Flash; tokens per image.
- `Retry-After` at the consumption cap; a limit of tokens per minute.
- Whether `/api/v1` is still served (MARIE does not need it).

### Not stated and not testable by us

- Expiry of a token; an alert before the cap; a free tier.
- Abuse monitoring; a certification of the product itself; whether the
  90 days of metadata can be shortened.
- Pages T, B, F, A and PR were not read by the main session.

## Consequences

Nothing changes until the owner decides. If the answer is yes, MARIE gains
its first path on which a document leaves the person's network by design,
and with it a consent that is stored, a secret per organization and the
first retries of an external model call. If the measurement shows no gain
over the local model and the rules, tickets 1 and 2 stay as a bench
extractor and the rest is not built.

## As built (2026-12-19, tickets 1 and 2)

No migration, nothing in the server, the commands or the web app. No request
was sent to a real provider.

- `packages/extraction/src/openai-chat/`: `OpenAiClient` (`GET /models`,
  `POST /chat/completions`) and `createOpenAiVision`, with the prompts,
  schema, rendering, conversion and confidence of `ollama-vision/`, which
  was not moved or changed (the move of ticket 1 waits for the decision to
  build the provider). The schema is sent as a strict `json_schema`, a copy
  with `additionalProperties: false` on every object.
- Networks: `public` (https only; a DNS answer that is not a public address
  is dropped), `private` and `loopback` (http or https). No redirect, no
  proxy, the answer capped at 8 MB, one deadline of 180 s over a call with
  its retries.
- Error codes of the client: `provider_auth`, `model_unavailable`,
  `provider_budget`, `rate_limited`, `request_too_large`, `bad_request`,
  `provider_unavailable`, `timeout`, `answer_cut`, `not_json`,
  `address_not_allowed`. A 401 of the chat call reads the model list once:
  readable means `model_unavailable`, else `provider_auth`. At most two
  retries, for a rate limit and 5xx; `Retry-After` in seconds, at most 20 s.
- Bench: extractor `openai-vision` (`--base-url`, `--model`,
  `--reasoning-effort`), `--reader ollama|openai` for `joint`, the token
  from `MARIE_BENCH_TOKEN` only, `usage` per document and a `performance`
  block in the result, time and tokens in the report, and
  `packages/bench/src/compare.ts` (`--price-in`, `--price-cached`,
  `--price-out`, `--local`, `--external`). The privacy guard is unchanged
  and there is no `allowedHosts` (question 1): a public host is refused on
  every set that is not synthetic, for `joint` too.

Limits:

- Which 429 is the consumption cap is told from the words of the answer
  (token limit, consumption, budget, cap, quota, credit, spending): a guess
  until stage A shows Hetzner's text. A 429 that is not recognised stays a
  rate limit after the retries; point 5 of section 5 wanted the budget
  there.
- `max_tokens` is 4096 by default (reasoning counts against it), not the
  2048 of the Ollama reader.
- A host name other than `localhost` counts as public in the bench, so a
  server in the own network is named by its address. The bench asks for the
  token also for a local server.
- In `joint`, a document where the model failed and the rules stood in has
  no usage, although the provider may have billed it.
- The definitions of `compare` are MARIE's own: "high confidence" from 0.9
  (`--high`); a document "leaves" when the local reading failed or a
  labelled booking-critical field is below `--target-confidence` (0.9) or
  has none; cost is prompt minus cached at the input price, cached at its
  own, completion (reasoning included) at the output price.
- Not tested: `node:https` against a real TLS host and real DNS (the mock
  is plain HTTP on loopback; the rules for a public host are tested through
  the URL check and an injected resolver); the flags `--base-url`,
  `--reasoning-effort` and `--reader` from the command line against the
  mock; rendering, the OCR path and `reasoning_effort` with a real model.

## Stage A, measured (2026-12-19)

The synthetic set of the repository (`packages/bench/fixtures/synthetic`,
20 documents, all digital PDFs with invented content), each reader alone,
prompt 3. The owner ran the two Hetzner runs with a token of his own; the
main session read the result files.

| | GLM 5.3 Flash, `reasoning_effort: low` | Qwen4 35B, `none` | `gemma4:12b`, local |
|---|---|---|---|
| Documents right in every booking-critical field | 20 of 20 | 19 of 20 | 20 of 20 |
| Weighted field accuracy | 96.6 % | 93.8 % | 93.8 % and 94.1 % |
| Supplier name | 20/20 | 19/20 | 20/20 |
| Supplier VAT id | 20/20 | 20/20 | 19/20 and 20/20 |
| Supplier address | 20/20 | 15/20 | 17/20 |
| Service date | 20/20 | 20/20 | 11/20 |
| Net / tax | 20/20, 20/20 | 18/20, 18/20 | 19/20, 20/20 |
| Gross, breakdown per rate, issue date, number, IBAN | all right | all right | all right |
| Failed documents | 0 | 0 | 0 |
| Seconds per document, median / 90th percentile | 3.5 / 3.8 | 2.8 / 3.5 | 5.8 / 14.2 and 8.8 / 14.5 |
| Tokens per document, prompt / completion | 3 195 / 263 | 2 561 / 334 | not recorded |
| Cost per document at the list prices, without VAT | about 0.04 cent | about 0.025 cent | none |

What it settles of section 9:

- The interface works as built: https, pages as data URLs, a strict
  `json_schema` is accepted and every answer was valid; no retry was needed.
- Reasoning is off with `low` on GLM 5.3 Flash and `none` on Qwen4 35B: no
  reasoning tokens in any answer.
- `GET /v1/models` needs the token (401 without) and has no field for image
  input: `id`, `object`, `created`, `owned_by`, `root`, `parent`,
  `max_model_len`. Every model is listed under two ids (`zai-org/GLM-5.3-Flash`
  and `z-ai/glm-5.3-flash`); `root` is the same for both. Qwen4 35B is
  `Qwen/Qwen4-35B-A3B`; the name with `-FP8` is not served.
- An image of a page costs about 2 500 to 3 200 prompt tokens with the
  whole request. Nothing was served from a cache (0 cached tokens, also in
  Hetzner's own usage table), although the system prompt is the same in
  every request.
- The token counts of the answers are the ones Hetzner bills: its usage
  table shows the same sums for both models.

What it shows about the models, on this set only:

- GLM 5.3 Flash read every scored field right. Qwen4 35B misread letters
  and digits in five addresses and one name and left out net and tax on two
  till receipts with two rates; all ten fields had a low confidence (0.20
  to 0.25), none would have passed unmarked.
- `gemma4:12b` states a service date on nine documents that have none.
  It was run twice, by mistake at the same time on one machine (the two
  figures of the table): the times are therefore too high, and the two
  runs differ in one field (a VAT id) although the seed is fixed. A run of
  its own was not made.
- No reader of the three gives `lines`: the set has them as truth and the
  bench scores them, the extractors do not return them. That is a gap of
  the bench extractors, not a finding about a model.

What it does not show: anything about photos, scans, long documents or the
owner's own receipts. The set is too easy to decide between local and
external; GLM 5.3 Flash is the candidate for stage B, Qwen4 35B is not
worth a second run unless the price matters more than the reading.

Still not stated or tried: the words of a 429 at the cap and at the rate
limit, `Retry-After`, image formats other than the one the page renderer sends, a limit of tokens per
minute.

## Stage B allowed, and what was built for it (2026-12-19)

The owner changed two answers of section 9 after stage A, on 2026-12-19:
verified real receipts exported from his MARIE may be sent to the one host
`inference.hetzner.com` for the measurement (answer 1), and the ground truth
is such an export (answer 5). He states that the data processing agreement
is concluded in his Hetzner account; MARIE cannot check that. Nothing else
of the rule on `private/` and `bench-private/` changes: no other host, no
model session reads the documents or their values, the result files of a
private set hold outcomes and reason codes only.

- The guard of the bench (`assertPrivacyAllowed`): a non-local extractor may
  read a private set only when it states the host it sends to and
  `allowedHosts` in the manifest of that set holds exactly that host.
  Without the entry everything is refused as before. No switch of the bench
  and no environment variable opens it.
- The exporter `pnpm --filter @marie/bench export:marie`
  (`packages/bench/src/marie/`): reads receipts with the status `booked`
  from a running MARIE as a signed-in browser would (`receipt.list`,
  `receipt.get`, the file download, the session for the base currency; no
  command that changes anything) and writes a data set (`privacy: private`,
  `labelStatus: verified`) into a folder that git ignores. The session
  cookie comes from `MARIE_EXPORT_COOKIE` only. It prints counts only.
  `--allow-host` writes `allowedHosts`: this departs from section 3, where
  the owner writes the entry by hand; the owner runs the exporter himself,
  and the entry stays visible in the manifest.

Limits:

- The truth is the receipt as booked: supplier name, VAT id, document
  number, issue date, currency, gross, net, tax and the breakdown per rate
  from the lines. Address, service date, due date, IBAN, payment reference
  and lines are unlabelled and not scored. A value that a reading of
  `gemma4:12b` proposed and the person only confirmed favours that model;
  such receipts carry the tag `read_by_model` so that the rest can be
  looked at alone.
- Receipts with the status `imported` are left out (no person booked them
  in MARIE), and so is a receipt without a file, name, date, currency or
  gross.
- A PDF counts as `scan` below 100 characters of text.
- Each download stands in the file access log of that MARIE as a download.
- All files are held in memory until the end of the export.
- Not tested: a real server, a real session cookie, real receipts (the
  tests use a mock built from the generated types); the full run of
  `openai-vision` on a set with `allowedHosts` (the guard alone is tested).

## Stage B, measured (2026-12-19)

Booked receipts exported from the owner's MARIE (shares only here; about
six of seven are digital PDFs, one of seven a scan, a handful photos; one
in twenty had its values first proposed by the local model). Each reader
alone, prompt 3, no rules and no text recognition beside it. The owner ran
both runs; the main session read the result files, which hold outcomes and
reason codes only.

| Right against the booked value | `gemma4:12b`, local | GLM 5.3 Flash, `low` | both | only local | only GLM | neither |
|---|---|---|---|---|---|---|
| Supplier name | 37.6 % | 34.6 % | 32.1 % | 5.5 % | 2.5 % | 59.9 % |
| Supplier VAT id | 80.7 % | 93.8 % | 79.5 % | 1.1 % | 14.2 % | 5.1 % |
| Document number | 74.3 % | 67.5 % | 63.3 % | 11.0 % | 4.2 % | 21.5 % |
| Issue date | 87.8 % | 89.0 % | 86.9 % | 0.8 % | 2.1 % | 10.1 % |
| Net | 75.5 % | 70.0 % | 69.2 % | 6.3 % | 0.8 % | 23.6 % |
| Tax | 64.6 % | 67.9 % | 64.1 % | 0.4 % | 3.8 % | 31.6 % |
| Gross | 88.6 % | 89.5 % | 86.9 % | 1.7 % | 2.5 % | 8.9 % |
| Breakdown per rate | 42.6 % | 41.4 % | 40.9 % | 1.7 % | 0.4 % | 57.0 % |
| Document kind | 71.3 % | 80.6 % | 70.0 % | 1.3 % | 10.5 % | 18.1 % |

| | `gemma4:12b`, local | GLM 5.3 Flash |
|---|---|---|
| Weighted field accuracy | 70.8 % | 71.4 % |
| Booking-critical fields right | 64.1 % | 63.6 % |
| Failed documents | 0.4 % | none |
| Seconds per document, median / 90th percentile | 6.1 / 11.2 | 3.0 / 3.7 |
| Tokens per document, prompt / completion | not recorded | 4 191 / 233 |
| Cost per document at the list prices, without VAT | none | about 0.05 cent |

What it says:

- On these receipts the two readers are equally good. Neither is ahead by
  more than the noise of the set in the fields a booking needs.
- GLM 5.3 Flash reads the supplier's VAT id and the kind of document
  better, and takes half the time with little spread. `gemma4:12b` gives
  the document number and the net more often; GLM leaves them out rather
  than stating them wrong (net: 4 % wrong and 26 % missing, against 15 %
  and 9 %).
- On scans GLM states the document number for one in four, the local
  model for four in five; GLM reads the date of a scan more often (76 %
  against 64 %). On digital PDFs the two are level in gross, date, number
  and net.
- "Local first, external only where a booking-critical field of the local
  reading is below 0.9" would have sent three of four receipts out and
  changed the share of right fields by less than a point. A fallback chain
  is not worth building on this evidence (section 5, point 8).
- With `low`, GLM 5.3 Flash spent a few reasoning tokens on some documents
  (seven per document on average): "does not reason" holds nearly, not
  strictly. Nothing was cached again.

What it cannot say:

- The truth is "as booked", not "as printed". Where both readers miss, they
  mostly miss on the same receipts (supplier name: both in 60 %, breakdown
  per rate: both in 57 %), which points at the booked value and not at the
  reading: a contact's short name against the printed company name, a
  booking of a reverse charge or a foreign currency against the figures of
  the document. This was concluded from the pattern, no receipt was looked
  at. The absolute figures are therefore no accuracy of a model, and the
  one field in six that is "wrong with a confidence of 0.9 or more" for
  both readers is no measure of the confidence either.
- No receipt with two rates was tagged; whether the set has none or the
  exporter misses them was not checked.
- The readers ran alone. The server merges the model with the rules
  (`joint`); that run was not made.
- Three photos are no measurement of photos.

## As built (2026-12-19, the provider)

Migration 0103. Tickets 5 to 10 of section 8.

- Setting: the state `openai_compatible` with `url` (the base URL), `model`
  and `reasoningEffort`. A loopback address needs nothing, a private one
  the `trustedNetwork` confirmation of Ollama, a public host https and a
  stored consent for exactly that host (`extraction_consent_needed`
  otherwise, for people and agents; an agent's request is refused in its
  preview, not queued).
- Known destinations: `packages/receipts/src/extraction-destinations.ts`,
  one entry (Hetzner, checked 2026-12-19) with GLM 5.3 Flash at `low` and
  Qwen4 35B at `none`. For a known host the consent takes provider,
  countries and the storage statement from this table, not from the input.
- Consent and token: `extraction_consent.give` / `.withdraw` and
  `extraction_token.set` / `.clear`, for people only, under the new scope
  `extraction_provider:write` (owner only). The token is sealed in the
  table `extraction_token` and is part of `resealSecrets`. A withdrawal
  turns the reading off when the setting points at that host; the token
  stays until it is cleared.
- Check: three steps (model list, the model in it, an invented page read
  with the real prompt and the strict schema), with the stored token, no
  input of a token or model. Two ids of one model are shown once.
- Job: the model lane builds the client per organization, address, model,
  reasoning effort and time of the token. Run codes `provider_auth`,
  `model_unavailable`, `provider_budget`, `rate_limited`,
  `request_too_large`; when the model fails the rules' reading is stored.
  After the first three the organization's model lane pauses until the
  setting is saved, the token is set or cleared, or a check passes.
- A run stores the host and the token counts of reading and assigning;
  `extraction_settings.get` gives the sum of the calendar month (UTC).
- Web: the page "Belegerkennung" has a third choice with the steps
  destination, what leaves, consent, token, model, save, check; the state
  shows pause and the month's tokens. The approval of an agent's change
  names host, model and reasoning effort. The review note says where a
  receipt was read. Handbook, `docs/AI.md`, `docs/DEPLOYMENT.md` and the
  agent guide `basics` were extended.

Departures and limits:

- A server in the own network needs no token (an own vLLM without sign-in).
- The opened token lies in the server's memory while a receipt waits for
  its reading; the job writes no log line and the cache key holds the time
  of the token, not the token.
- The pause lives in the server's memory: a restart lifts it.
- A rules reading stored after a failed model call carries the host and the
  tokens the provider reported for that call (since 2026-12-30), so the
  month's sum has them; `receipt.get` does not show them on that run. The
  in-memory store keeps one run per receipt and undercounts.
- The words that tell the consumption cap from the rate limit in a 429 are
  still the guess of tickets 1 and 2.
- No "never send this receipt" switch, no limit of MARIE's own, no token of
  the installation, no fallback from local to external (section 8, 11).
- The page does not check the provider by itself on opening (a check is a
  paid request and lifts a pause).
- The country names of a destination are English in the table and
  translated by a small map in the web app.
- Not tested: consent, token, save, check and a reading against a real
  public host through the server (the e2e covers the loopback path with a
  mock, the component tests the public path with a mocked server); whether
  a real model reads the invented page of the check; the reseal of the
  token in the `reseal` container; a restart while paused. The English
  page, dark mode and a phone were not looked at; the new sentences were
  not read by the owner, and nobody with legal training read the
  provider's statements or MARIE's sentences about them.
