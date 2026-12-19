# MARIE – AI, Agents and Receipt Recognition

Status: planning draft, research date **2026-11-24**. This field changes
quickly. Every version, price and benchmark number below was read from the
linked page on the research date; anything that could not be confirmed is
listed in [section 8](#8-unverified-and-open-points). Before implementation,
re-check the linked pages.

Two goals:

1. MARIE is fully operable by AI agents through an MCP server that uses the
   same domain logic as the UI.
2. MARIE's receipt recognition is the best on the market, and that claim is
   backed by a published benchmark.

Related decisions: [ADR-0007](adr/0007-ai-provider-no-default.md),
[ADR-0011](adr/0011-one-command-layer-for-ui-and-mcp.md),
[ADR-0012](adr/0012-mcp-server-transport-and-auth.md),
[ADR-0013](adr/0013-document-pipeline.md),
[ADR-0014](adr/0014-receipt-benchmark.md).

---

## 1. MCP: state of the specification

Sources are pages under `https://modelcontextprotocol.io` unless a full URL is
given; the locator is the page path and section.

### 1.1 Version

| Fact | Source |
|---|---|
| The current released revision is **2026-07-28**. | `/specification/versioning`, "Revisions": "The current protocol version is 2026-07-28" |
| Earlier revisions: 2025-11-25, 2025-06-18, 2025-03-26, 2024-11-05. | `/llms.txt`, "Specification (versioned)" |
| Release announced on 2026-07-28. | <https://blog.modelcontextprotocol.io/posts/2026-07-28/> |
| The draft after 2026-07-28 so far only contains minor changes. | `/specification/draft/changelog` |
| MCP was donated to the Agentic AI Foundation under the Linux Foundation; the governance model continues. | <https://blog.modelcontextprotocol.io/posts/2025-12-09-mcp-joins-agentic-ai-foundation/> |

**The 2025 picture of MCP is outdated.** Revision 2026-07-28 made the protocol
stateless (`/specification/2026-07-28/changelog`, "Major changes"):

- The `initialize` handshake and protocol-level sessions (`Mcp-Session-Id`)
  were removed. Every request carries its protocol version and client
  capabilities in `_meta`.
- Servers must implement `server/discover`.
- The HTTP GET stream and SSE resumability were removed.
- Server-initiated requests (elicitation, sampling, roots) were replaced by
  **Multi Round-Trip Requests (MRTR)**: the server answers with an
  "input required" result, the client retries the request with the input.
- Tasks (long-running operations) moved from the core into an official
  extension.
- Roots, Sampling and Logging are deprecated, as is Dynamic Client
  Registration (`/specification/2026-07-28/deprecated`).

### 1.2 Transport

Source: `/specification/2026-07-28/basic/transports` and its
Streamable HTTP page.

- Two standard transports: **stdio** and **Streamable HTTP**.
- Streamable HTTP is one endpoint that accepts POST. Each message is a new
  POST; the answer is JSON or an SSE stream scoped to that request. GET and
  DELETE on the endpoint are answered with 405.
- Every POST must carry `MCP-Protocol-Version`, `Mcp-Method`, and for
  tool/resource/prompt calls `Mcp-Name`; the server must reject mismatches
  with the body.
- The server must validate the `Origin` header and answer 403 if it is
  invalid (DNS-rebinding protection).
- The old HTTP+SSE transport is deprecated. No WebSocket transport is defined
  in the specification.
- A server that wants to serve older clients must also implement the
  pre-2026 behaviour ("Backward Compatibility" section).

### 1.3 Authorization

Source: `/specification/2026-07-28/basic/authorization` and sub-pages.

- Authorization is optional and defined for HTTP transports only.
- The MCP server is an **OAuth 2.1 resource server**. The authorization server
  may be part of the same application or a separate system.
- The MCP server must:
  - publish Protected Resource Metadata (RFC 9728) and make it discoverable;
  - accept only bearer tokens issued for itself (audience check, RFC 8707)
    and never pass them on to other services;
  - answer 401 for missing or invalid tokens and 403 with
    `WWW-Authenticate: Bearer error="insufficient_scope", scope="…"` when a
    token lacks a scope (step-up).
- The authorization server must provide metadata (RFC 8414 or OpenID
  Connect discovery) and support PKCE with S256; clients must refuse to
  proceed if PKCE support is not advertised.
- Client registration, in the order clients try: pre-registered client,
  Client ID Metadata Documents (CIMD), Dynamic Client Registration
  (deprecated), manual entry. CIMD is still an IETF draft.
- `tools/list` may differ depending on the token presented
  (`/specification/2026-07-28/server/tools`, "Capabilities"), so write tools
  can be hidden from read-only tokens.
- Optional extensions: OAuth Client Credentials for machine-to-machine use
  and Enterprise-Managed Authorization for corporate identity providers
  (`/extensions/auth/…`).

### 1.4 What the specification does and does not give us for safety

| Topic | What the specification says | Consequence for MARIE |
|---|---|---|
| Tool annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) | They are hints; clients must treat them as untrusted unless the server is trusted (`/specification/2026-07-28/schema`, ToolAnnotations) | Set them honestly for a better host UI, but never rely on them as a control. |
| Human in the loop | Hosts *should* let a human deny tool calls (`/server/tools`, "User Interaction Model"). This is a recommendation to clients. | MARIE must enforce confirmation itself, on the server. |
| Elicitation | Form mode (simple fields, no secrets) and URL mode (out-of-band page) exist; delivered through MRTR; the client must have declared support (`/client/elicitation`) | Useful as a convenience, not as the safety mechanism, because host support varies. |
| MRTR state | `requestState` must be treated as attacker-controlled and integrity-protected if it influences logic (`/basic/patterns/mrtr`) | Sign pending-action references. |
| Audit logging | No requirement for servers | MARIE's audit log is entirely its own design. |
| Security guidance | Token passthrough forbidden, state handles are not authentication, scope minimisation (`/docs/2026-07-28/tutorials/security/security_best_practices`) | Adopt as written. |

### 1.5 SDKs and hosts

SDK tiers from `/docs/sdk`; versions from the GitHub release lists on the
research date.

| SDK | Tier | Latest release seen | Notes |
|---|---|---|---|
| TypeScript | 1 | v2.4.0 (2026-10-23) | v2 implements 2026-07-28; Streamable HTTP server and auth helpers |
| Python | 1 | v2.3.0 (2026-10-02) | |
| C# | 1 | v2.4.0 (2026-11-07) | |
| Go | 1 | v1.8.0 (2026-09-14) | 2026-07-28 from v1.7.0; OAuth primitives |
| Rust (rmcp) | 1 | 3.11.0 (2026-11-17) | |
| Ruby | 1 | v1.11.0 (2026-11-19) | not examined |
| Java | 2 | v2.2.0 (2026-11-16) | README: no built-in authorization |
| Swift, PHP, Kotlin | 3 | | experimental tier |

How complete the server-side authorization support of each SDK is could not
be confirmed from the READMEs and must be tested in a spike.

Hosts, from vendor documentation only: Claude Code, claude.ai custom
connectors, Cursor, VS Code, Gemini CLI and ChatGPT all document remote HTTP
servers with OAuth. Elicitation is documented for VS Code and Cursor; for the
others it was not found. Whether each host already speaks 2026-07-28 was not
confirmed. Details and links are in the research notes summarised in
section 8.

---

## 2. MARIE's MCP server

### 2.1 Position in the architecture

```
 Browser / PWA      Native app        MCP client (agent)      Mail, EBICS, jobs
       │                 │                     │                      │
   HTTP API          HTTP API        MCP (Streamable HTTP)        internal
       └─────────────────┴──────────┬──────────┴──────────────────────┘
                                    ▼
                    Command layer (ADR-0011)
          authenticate → authorize (scope) → validate → risk gate
                → execute → audit event (same transaction)
                                    ▼
                     Domain core + country module
```

The MCP server is an adapter. It contains no business logic. MCP tools are
generated from the command registry: name, description, input and output
schema, required scope, risk class and annotations all come from the command
definition.

### 2.2 Transport and deployment

- **Streamable HTTP**, revision 2026-07-28, at `/mcp` on the MARIE server.
  The stateless design fits a multi-tenant server: the organization comes from
  the token and the URL, never from a session.
- A compatibility path for 2025-11-25 clients is added only if a host the
  first users depend on needs it (to be tested, section 8).
- First interop targets (owner's choice, 2026-11-25): **Claude Code** and a
  **local agent on Ollama-served models**. Ollama is a model runtime, not an
  MCP host, so the second target needs an MCP-capable client in front of it;
  which one is chosen in the Phase 0 spike. Both targets run locally, so the
  MARIE instance need not be reachable from the internet for the MVP.
- **stdio** is offered through a small bridge binary (`marie-mcp`) that
  forwards to the HTTP endpoint with a personal access token, for local
  agents and for hosts without remote-server support. It adds no logic.
- Self-hosting note: cloud-hosted agent products can only reach a MARIE
  instance that is reachable from the internet over HTTPS. A MARIE instance
  on a home network can be used with local hosts (via the bridge or a local
  URL) without exposing it.

### 2.3 Authorization

Proposed in [ADR-0012](adr/0012-mcp-server-transport-and-auth.md):

- MARIE contains its own small OAuth 2.1 authorization server for the MVP
  (authorization code with PKCE, metadata, audience-bound tokens, refresh
  token rotation, a consent screen). An external identity provider can
  replace it later for hosted and enterprise use.
- Client registration: pre-registered clients and CIMD; Dynamic Client
  Registration only as a switchable fallback because it is deprecated.
- Each grant is bound to one user and one organization and is stored as an
  `agent_grant` (see DATA_MODEL.md).

Scopes are per EIRAM area and per level:

| Scope | Allows |
|---|---|
| `contacts:read` / `contacts:write` | read, create and edit contacts |
| `documents:read` / `documents:draft` / `documents:issue` | read; create and edit draft estimates and invoices; issue them |
| `receipts:read` / `receipts:write` | read; upload, correct fields, propose categorisation |
| `bank:read` / `bank:match` | read transactions; propose and confirm matches |
| `ledger:read` / `ledger:post` | read entries and reports; post and reverse entries |
| `filings:read` / `filings:prepare` | read; prepare VAT return and annual figures |
| `audit:read` | read the audit log |

There is deliberately **no scope that lets an agent submit a filing or change
settings, users or grants**. Those stay human-only in the MVP.

The consent screen offers three presets (read only; assistant = read plus
draft level; bookkeeper = everything grantable) and shows the individual
scopes. Write tools are not listed for tokens without the scope. A call
without the needed scope gets the step-up challenge described in 1.3.

### 2.4 Human confirmation

The specification cannot force a host to ask the user. MARIE therefore
enforces confirmation on the server with a **propose and confirm** pattern:

1. An agent calls a command of risk class `book` or `irreversible`.
2. The command layer does not execute it. It stores a `pending_action` with a
   computed preview (the exact entries, numbers and amounts that would
   result) and returns "confirmation required" with the action's ID and a
   link to MARIE's review page.
3. The human approves or rejects in MARIE's own UI (web or mobile, with a
   push notification), authenticated as the user who gave the grant. Several
   pending actions can be approved together.
4. On approval the command executes with the stored input and the audit event
   records the agent, the grant and the approving human.
5. The agent learns the outcome by querying the action's status.

Layered on top, where the host supports it: the same step is offered through
URL-mode elicitation (pointing at the review page) so the user is taken there
directly. Form-mode elicitation is not used for approvals, because the
approval would then depend on the host's UI.

Risk classes (from ADR-0011) and defaults:

| Class | Examples | Default for agents |
|---|---|---|
| `read` | list open invoices, profit this quarter, show receipt | execute |
| `draft` | upload receipt, correct an extracted field, create draft invoice, propose category | execute |
| `book` | accept receipt for booking, confirm bank match, post or reverse entry, convert estimate to invoice draft and issue it | confirm; the user may set "auto-approve" per grant for specific commands, with limits (e.g. amount ceiling, only suppliers with an existing rule) |
| `irreversible` | issue an invoice (assigns a legal number), close a period, mark a filing as submitted | always confirm, cannot be relaxed |

### 2.5 Audit log and reversibility

- Every command, from any channel, writes one `audit_event` in the same
  database transaction as its effect: actor, grant, on-behalf-of user, tool
  name, input, resulting changes, confirmation reference, trace ID from the
  request's `_meta`, and a hash chained to the previous event.
- Read queries by agents are logged too (tool name, parameters, result
  count), in a separate lighter stream, so that it is known what an agent
  has seen.
- Every command of class `draft` and `book` declares an inverse. "Undo" for a
  single action or for a whole agent session is the execution of those
  inverses as new, logged commands (reversal entries, cancellation
  documents), never a deletion.
- The UI has an "agent activity" view: per grant, a timeline of what was
  read, proposed, approved and undone.

### 2.6 Tool surface (MVP)

Tools are named `area.verb`. Results are structured (with an output schema)
plus a short text. Lists are paginated.

| Area | Tools |
|---|---|
| Estimates and invoices | `documents.search`, `documents.get`, `documents.create_draft`, `documents.update_draft`, `documents.convert` (estimate → invoice draft), `documents.issue`, `documents.cancel`, `documents.open_items` |
| Receipts | `receipts.upload`, `receipts.search`, `receipts.get`, `receipts.update_fields`, `receipts.propose_booking`, `receipts.accept` |
| Bank | `bank.transactions.search`, `bank.match.suggest`, `bank.match.confirm` |
| Accounting | `ledger.entries.search`, `ledger.post`, `ledger.reverse`, `accounts.list`, `tax_codes.list` |
| Money | `reports.profit`, `reports.vat_overview`, `reports.query` (constrained aggregate queries over income and expenses), `filings.prepare_vat_return`, `filings.get` |
| Contacts | `contacts.search`, `contacts.upsert`, `contacts.check_vat_id` |
| Meta | `actions.get` (pending action status), `actions.list`, `audit.search`, `help.concepts` (explains MARIE's and the country module's terms to the agent) |

File upload: `receipts.upload` accepts a small file inline or returns a
one-time upload URL for larger files.

### 2.7 Agent-specific risks

- **Prompt injection through documents.** Receipts, e-mails and bank texts
  are untrusted content that an agent will read. Measures: tool results
  mark document-derived text as data; the confirmation gate applies no
  matter what the agent was told; the preview shown to the human is computed
  by MARIE from stored input, never written by the agent.
- **Over-broad grants.** Presets start minimal; grants expire; the activity
  view makes use visible; revocation is immediate.
- **Token theft.** Short-lived access tokens, rotated refresh tokens,
  audience-bound tokens, no tokens in URLs.
- **Wrong but plausible bookings.** Agent-created bookings carry their actor
  in the entry and can be filtered and bulk-reversed.

---

## 3. Receipt pipeline

### 3.1 Intake channels

| Channel | How | Phase |
|---|---|---|
| Upload, drag and drop | web UI | MVP |
| Phone camera | PWA capture in the MVP; native app with edge detection and offline queue after | MVP (PWA) |
| MCP | `receipts.upload` | MVP |
| Mail inbox | a dedicated address or an IMAP mailbox per organization; attachments and the mail body become receipts | MVP for IMAP polling; own inbound address needs a hosted mail domain and comes with hosting |
| Watched folder | a directory on the server or a small sync client; WebDAV/S3 drop location | after MVP |

All channels end in the same `intake(file, source, metadata)` command.

### 3.2 Stages

```
 intake → dedupe → classify ──► structured e-invoice? ──yes──► parse (no OCR)
                                        │ no                         │
                                        ▼                            │
                         text layer present? ─no─► OCR provider      │
                                        │ yes          │             │
                                        ▼              ▼             │
                              extraction provider (image + text)     │
                                        │                            │
                                        ▼                            ▼
                         confidence scoring ◄──────── normalised receipt
                                        ▼
               checks (sums, tax rates, VAT ID, IBAN, duplicates, mandatory contents)
                                        ▼
               suggestions (supplier, category, tax code, bank match)
                                        ▼
                    review routing: needs_review  or  ready
```

1. **Intake and dedupe.** Store the original unchanged with its SHA-256.
   Exact duplicates are detected by hash, near duplicates later by supplier,
   number, date and amount.
2. **Classify.** File type; e-invoice detection (XML root element, or XML
   embedded in a PDF/A-3); document kind (invoice, till receipt, other).
3. **Structured path.** EN 16931 documents (ZUGFeRD/Factur-X, XRechnung,
   ebInterface, Peppol BIS) are parsed and validated deterministically. The
   country module declares which formats it supports. Parsed fields have
   source `structured` and need no review unless a check fails. Format facts
   and libraries: [REQUIREMENTS_AT.md](REQUIREMENTS_AT.md) and
   [ARCHITECTURE.md](ARCHITECTURE.md).
4. **Text path.** Use the PDF's text layer if it has one; otherwise call the
   OCR provider. OCR output keeps word positions.
5. **Extraction.** The extraction provider receives page images plus the text
   and returns MARIE's receipt schema as constrained JSON, including the
   page region of each value where the provider can give one. Supplier
   history (previous receipts of the same supplier with their accepted
   values) is passed as context.
6. **Confidence.** See 3.3.
7. **Checks.** Net + tax = gross per rate and in total; rates valid for the
   country and date (country module); supplier VAT ID format and optional
   online check; IBAN checksum; date plausibility; mandatory invoice
   contents for input-tax deduction (country module); duplicate detection.
8. **Suggestions.** Supplier contact, category and tax code from rules and
   history (3.4); candidate bank transactions by amount, date, IBAN and
   reference.
9. **Review routing.** Each field has a threshold. If any required field is
   below it or a check fails, the receipt goes to `needs_review` with those
   fields highlighted on the document image. Otherwise it is `ready`.
   The pipeline never books; booking is a command by a human or a confirmed
   agent action.

### 3.3 Confidence per field

No provider examined returns calibrated per-field confidence for model-based
extraction, and published research finds that a model's own probability or
stated confidence over-trusts its output:

- ConfBench, arXiv 2608.01792 (preprint): calibration ranges from near
  perfect to severely overconfident depending on model; adding OCR text to
  the image input improves confidence estimates.
  <https://arxiv.org/abs/2608.01792>
- "Beyond Logprobs", arXiv 2606.24420 (preprint, author-reported): log
  probabilities, stated confidence and self-consistency label nearly
  everything as trustworthy; disagreement between two differently prompted
  extraction passes combined with OCR signals separates right from wrong
  much better. <https://arxiv.org/abs/2606.24420>

MARIE therefore computes confidence itself from independent signals:

| Signal | Applies to |
|---|---|
| Value found verbatim in OCR/PDF text at the claimed location | all text fields |
| Agreement between two extraction passes (different prompt strategy or different provider) | all fields |
| Arithmetic consistency (sums, tax = base × rate) | amounts, rates |
| Format validity (VAT ID, IBAN checksum, date) | identifiers, dates |
| Agreement with supplier history | supplier, category, tax code, IBAN |
| Provider-native score where one exists (document-AI services, token probabilities) | as one input among others |

The signals feed a small calibration model per field (start: logistic
regression) trained on benchmark data and on accepted and corrected reviews.
The output is a probability that the field is correct; thresholds are chosen
per field for a target precision. Until enough data exists, conservative
rules are used (for example: an amount is trusted only if it is in the OCR
text and the arithmetic checks pass).

### 3.4 Learning from corrections

1. **Rules.** When a user changes the category or tax code of a supplier's
   receipt, MARIE offers to remember it as a `rule`. Rules are visible,
   editable and explain every suggestion ("because of your rule for this
   supplier").
2. **History as context.** The last accepted receipts of the same supplier are
   given to the extraction provider as examples.
3. **Nearest neighbours.** For unknown suppliers, similar past receipts
   (text embedding, computed locally) vote on category and tax code.
4. **Calibration.** Every review outcome updates the confidence calibration
   data.

Learning is per organization. Nothing learned from one organization's data
is used for another without explicit consent. No model is fine-tuned on user
data in the MVP.

### 3.5 Provider interfaces

Two narrow interfaces, configured per organization:

```
OcrProvider.recognize(pages) -> words with positions, per-word score
ExtractionProvider.extract(pages, text, schema, context) -> fields with optional regions
```

Each adapter publishes metadata that the setup screen shows to the user:
where data is processed, whether data is retained or used for training
according to the provider's terms, which agreement the user must conclude,
cost per page, hardware needs. With no provider configured, the pipeline
runs stages 1–3 and 7–9 and the user types the remaining fields.

---

## 4. OCR and extraction options

All numbers below were read on 2026-11-24 from the linked pages. Benchmark
numbers are **vendor- or author-reported** unless marked independent. None of
the public benchmarks found covers German receipts, which is the reason for
our own benchmark (section 6).

### 4.1 Local OCR engines

Built on 2026-12-16: PP-OCRv5 mobile through ONNX Runtime in WebAssembly,
without a service ([ADR-0059](adr/0059-local-text-recognition-for-scans.md)).

| Engine | Licence | Notes | Source |
|---|---|---|---|
| PaddleOCR 3.7.0 (2026-06-11) | Apache-2.0 | very small multilingual models; German not named on the page read | <https://github.com/PaddlePaddle/PaddleOCR> |
| docTR 1.2.0 | Apache-2.0 | | <https://github.com/mindee/doctr> |
| RapidOCR | Apache-2.0 | ONNX runtime packaging of PaddleOCR models | <https://github.com/RapidAI/RapidOCR> |
| EasyOCR 1.7.2 | Apache-2.0 | last release September 2024 | <https://github.com/JaidedAI/EasyOCR> |
| Tesseract 5.5.4 | not verified on the page read | the long-standing CPU baseline | <https://github.com/tesseract-ocr/tesseract/releases> |
| Surya 2.5 | code Apache-2.0, **weights restricted** (free only below a funding/revenue limit) | not suitable for bundling | <https://github.com/datalab-to/surya> |

### 4.2 Local document models and vision-language models

| Model | Licence | Size / hardware | Notes | Source |
|---|---|---|---|---|
| Docling 2.70 | MIT (code) | CPU-capable toolkit | document conversion framework | <https://github.com/docling-project/docling> |
| Granite-Docling-258M | Apache-2.0 | 0.3B | German not among listed languages | <https://huggingface.co/ibm-granite/granite-docling-258M> |
| olmOCR-2 | Apache-2.0 | GPU with 12 GB or more | 82.4 on olmOCR-bench | <https://github.com/allenai/olmocr> |
| LightOnOCR-2-1B | Apache-2.0 | 1B | 83.2 on olmOCR-bench | <https://huggingface.co/lightonai/LightOnOCR-2-1B> |
| PaddleOCR-VL-1.6 | Apache-2.0 | 0.9B | 96.3 on OmniDocBench v1.6 | <https://github.com/PaddlePaddle/PaddleOCR> |
| Qwen3-VL-8B | Apache-2.0 | 9B | OCR in 32 languages | <https://huggingface.co/Qwen/Qwen3-VL-8B-Instruct> |
| Gemma 4 | Apache-2.0 | several sizes up to 31B | | <https://ai.google.dev/gemma/docs/core/model_card_4> |
| Marker, Chandra | code Apache-2.0, **weights restricted** | | not suitable for bundling | <https://github.com/datalab-to/marker>, <https://github.com/datalab-to/chandra> |
| MinerU, dots.ocr | additional licence conditions **not yet read** | | check before any use | <https://github.com/opendatalab/MinerU>, <https://github.com/rednote-hilab/dots.ocr> |

Running local models: Ollama accepts a JSON schema in `format` and this works
with vision models (<https://docs.ollama.com/capabilities/structured-outputs>).
llama.cpp converts a subset of JSON Schema to a grammar and silently skips
unsupported keywords
(<https://raw.githubusercontent.com/ggml-org/llama.cpp/master/grammars/README.md>),
so MARIE's schema must stay within that subset and outputs must be validated
again. One study reports that models below about 4B parameters often fail at
structured extraction (<https://arxiv.org/abs/2603.15118>, government forms,
not invoices).

### 4.3 Cloud document-AI services

| Service | Price seen | EU processing / German | Source |
|---|---|---|---|
| AWS Textract AnalyzeExpense | $0.01 per page | not verified | <https://aws.amazon.com/textract/pricing/> |
| Google Document AI invoice/expense parsers | not confirmed from the pricing page itself | EU region; German listed | <https://docs.cloud.google.com/document-ai/docs/processors-list> |
| Azure Document Intelligence prebuilt invoice | not retrievable | invoice model supports 27 languages | <https://learn.microsoft.com/en-us/azure/ai-services/document-intelligence/prebuilt/invoice?view=doc-intel-4.0.0> |
| Mistral OCR | OCR 4.1 $4 and OCR 3 $2 per 1,000 pages | EU endpoint | <https://docs.mistral.ai/inference/pricing>, <https://docs.mistral.ai/inference/regional-inference> |
| Veryfi | $0.08 per receipt, $0.16 per invoice | region choice only on the top plan | <https://www.veryfi.com/pricing/> |
| Mindee | credit-based plans | not on the page | <https://www.mindee.com/pricing> |

### 4.4 Cloud models with vision and structured output

| Provider | Prices seen (per million tokens, input / output) | EU processing | Source |
|---|---|---|---|
| Anthropic Claude | Haiku 5.5 $0.10 / $0.50; Sonnet 5.5 $2 / $10 | the first-party API offers `us` or `global` only; EU processing through AWS Bedrock EU profiles or Google Vertex AI `eu` | <https://platform.claude.com/docs/en/about-claude/pricing>, <https://platform.claude.com/docs/en/manage-claude/data-residency> |
| Google Gemini | 3.5 Flash-Lite $0.30 / $2.50 | Vertex AI `eu` multi-region | <https://aistudio.google.com/docs/pricing>, <https://docs.cloud.google.com/vertex-ai/generative-ai/docs/learn/data-residency> |
| Mistral | Small 4 $0.15 / $0.6 | EU endpoint, surcharge | <https://docs.mistral.ai/inference/pricing> |
| OpenAI | gpt-6-luna $0.10 / $0.50 | regional processing with surcharge; EU region list not found | <https://developers.openai.com/api/docs/pricing> |

Claude supports PDF input and schema-constrained output
(<https://platform.claude.com/docs/en/build-with-claude/structured-outputs>).

Independent evidence: a 2025 comparison of eight multimodal models on three
public (English) invoice datasets found that giving the model the page image
directly generally beats converting to text first
(<https://arxiv.org/abs/2509.04469>).

### 4.5 Local versus cloud

| | Local | Cloud |
|---|---|---|
| Data protection | Documents stay on the server. No processor, no transfer. | Provider becomes a processor; an agreement under Art. 28 GDPR is needed; processing location depends on provider and endpoint. |
| Quality | Depends on model size and hardware; unproven for German receipts until benchmarked. | Strongest general models; also unproven for German receipts until benchmarked. |
| Hardware | OCR runs on CPU. Useful vision-language models need a GPU or a recent Apple-silicon machine and several GB of memory. | None. |
| Cost | Hardware and electricity; no cost per page. | Per page or per token; small for one freelancer's volume. |
| Speed | Seconds to minutes per page on modest hardware. | Seconds. |
| Operations | Model downloads, updates, an inference server (e.g. Ollama) to run. | An API key. |
| Stability | Model fixed until the user updates it. | Models are retired and replaced; results can shift. |
| Licences | Several good models have restricted weights; must be checked one by one. | Terms of service; some forbid benchmarking publication. |

### 4.6 Recommended starting configurations

Decided on 2026-11-25: the first adapters are **Ollama** (local) and **one
cloud provider with an EU endpoint**, chosen by the benchmark among Mistral,
Gemini on Vertex `eu` and Claude on Bedrock EU. The profiles below are what
gets built and measured.

| Profile | OCR | Extraction | For whom |
|---|---|---|---|
| A. No AI | none (PDF text layer only) | none | minimal installs; always available |
| B. Local, small | PaddleOCR (CPU) | a small local vision-language model via Ollama (e.g. Qwen3-VL-8B or a Gemma 4 size that fits) | self-hosters with a GPU or Apple silicon |
| C. Cloud, EU endpoint | PaddleOCR locally for grounding | one cloud model through an EU-region endpoint (candidates: Mistral, Gemini on Vertex `eu`, Claude on Bedrock EU) | most users who accept a processor |
| D. Cloud, dual | PaddleOCR locally | two different cloud models; disagreement drives review | highest accuracy target |

Local OCR runs in every profile except A because its word positions are the
grounding signal for confidence, regardless of which model extracts.

---

## 5. GDPR consequences per variant

This section states what must be documented and decided. It is not legal
advice, and parts of it rest on secondary sources (marked in section 8).

Receipts contain personal data: names and addresses of sole-proprietor
suppliers and customers, bank details, sometimes employees' names, and
occasionally data that allows conclusions about health (for example pharmacy
receipts).

| Variant | Roles | Transfer outside the EU/EEA | What the user must do | What MARIE must do |
|---|---|---|---|---|
| No AI / local models on the user's own server | User is controller; no additional processor | none | nothing beyond their normal duties | keep everything local; no telemetry |
| Local models on a rented server | Hosting provider is processor | depends on the hoster | processor agreement with the hoster | document it |
| Cloud provider through an EU-region endpoint | Provider is processor | processing in the EU; support or parent-company access may still raise transfer questions | conclude the provider's data-processing agreement; record the processing | show region and terms in setup; send only what is needed; offer redaction of fields not needed for extraction |
| Cloud provider through a US or global endpoint | Provider is processor | yes; relies on the EU–US Data Privacy Framework or standard contractual clauses | as above, plus accept the transfer basis and its legal uncertainty | warn clearly in setup; never make this the pre-selected option |
| MARIE hosted for others (later) | MARIE's operator is processor, AI provider is sub-processor | as chosen | agreement with the operator | list sub-processors; per-tenant provider choice |

Status notes read on the research date:

- EU–US Data Privacy Framework: the General Court dismissed the action against
  it in September 2025; an appeal to the Court of Justice is reported as
  pending. Source: secondary literature only, see section 8.
- The EDPB adopted Guidelines 02/2026 on anonymisation on 2026-07-07 for
  public consultation
  (<https://www.edpb.europa.eu/system/files/2026-07/edpb_guidelines_202602_anonymisation_v1_en_0.pdf>).
  Relevant for the benchmark data set.
- EU AI Act: receipt and invoice extraction is not among the high-risk areas
  listed in Annex III (<https://artificialintelligenceact.eu/annex/3/>).

Design rules that follow:

1. Provider choice is explicit, per organization, with the consequences
   shown at the moment of choosing (ADR-0007).
2. Only the document being processed and minimal context is sent. No bulk
   uploads of history.
3. Providers are called with retention and training opt-outs where the API
   offers them; the adapter metadata states what applies.
4. A per-receipt switch "never send this to a cloud provider" exists, and a
   rule can set it by supplier (for example medical suppliers).
5. Every external call is logged (provider, model, document ID, time), not
   the content.

Status of these rules (2026-12-19, [ADR-0063](adr/0063-a-second-provider-for-reading-receipts.md)): the first external
provider is built (state `openai_compatible`, first known destination the Hetzner Inference API).

- Rule 1 is built: the choice is per organization and owner-only; the page shows what leaves (the page images, and for
  assigning a category the category names, the subject of each line and the person's hint), the provider's statements
  about storage with the day MARIE read them and their sources, and keeps a consent bound to one host, with the day and
  the person. MARIE cannot check that the data processing agreement exists: the person confirms it. An agent cannot give
  the consent or see the token.
- Rule 2 holds: only the pages of the receipt being read and the context named above.
- Rule 3 is the provider's own statement, shown, not checked.
- Rule 4 is **not built**: there is no per-receipt or per-supplier "never send" switch. Until then the person answers
  "no" to the question before the first reading of an upload, or turns the reading off.
- Rule 5 is built through the run rows: every stored run names the provider host, the model and the token counts; the
  document and the time are on the receipt. The content is not logged.
- There is no budget of MARIE's own. The hard limit on cost is the limit the person sets on the token at the provider;
  the page shows the tokens of the month and no amount in euros.

---

## 6. Benchmark ("MARIE-Bench")

### 6.1 Purpose

Compare pipeline variants and providers objectively, track quality over time,
and back the product claim with a number
([ADR-0014](adr/0014-receipt-benchmark.md)).

### 6.2 Data

- **Core set:** real Austrian and German receipts, starting with the owner's
  own documents (the sevdesk export already pairs
  documents with booked values, which gives a first ground truth to verify by
  hand).
- **Target composition** (to be refined): supplier invoices as digital PDFs,
  scanned invoices, phone photos of till receipts (including crumpled, faded
  thermal paper, low light), foreign-language and foreign-currency invoices,
  reverse-charge invoices from EU software vendors, multi-page invoices,
  receipts with two tax rates, credit notes, and structured e-invoices as a
  control group.
- **Size:** start with a few hundred documents, grow to a few thousand. A
  fixed held-out split is never used for tuning.
- **Public data** as a supplement only: CORD (CC BY 4.0, Indonesian receipts,
  <https://github.com/clovaai/cord>), a small German receipt sample set
  (<https://github.com/softmatic/vision-data>), DocILE
  (<https://github.com/rossumai/docile>, data licence to be checked). No
  German invoice corpus with a clear public licence was found.

### 6.3 Privacy

Decided by the owner on 2026-11-25:

- The real set consists of the owner's own receipts. They are evaluated
  **locally only**: no cloud provider is ever run on them.
- They are **never stored in the repository**. They live in a directory
  outside the repository that the harness is pointed to; the repository's
  ignore rules and a CI check guard against accidental commits.
- The shareable set consists of **dummy receipts derived from the real
  ones**: same layouts and difficulty, with replaced identities, numbers,
  dates and amounts (kept arithmetically consistent), rendered again and,
  for photo cases, printed and re-photographed. Only this set is in the
  repository, runs in CI, and is sent to cloud providers.
- Consequence: cloud providers are measured on the dummy set only. Local and
  cloud results are comparable only on that set; the real set tells us how
  far the dummy set is from reality for local models.
- Receipts from further contributors need their consent and the same rules.

### 6.4 Ground truth and schema

One JSON file per document following the same receipt schema the pipeline
produces: supplier name, supplier VAT ID, supplier address, document number,
issue date, service date or period, due date, currency, net/tax/gross totals,
tax breakdown per rate, IBAN, payment reference, document kind, and the
booking-relevant line split. Each document is labelled by one person and
checked by a second; disagreements are resolved and recorded.

### 6.5 Metrics

| Metric | Definition | Why |
|---|---|---|
| **Field accuracy (headline)** | exact match per field after normalisation (amounts to minor units, dates to ISO, identifiers without spaces, names case- and whitespace-insensitive); reported per field and as a weighted mean | the number we publish |
| Document accuracy | share of documents with all booking-critical fields correct (supplier, date, gross, tax breakdown) | what the user feels |
| Tax breakdown accuracy | set match of (rate, base, tax) tuples | drives VAT correctness |
| Text similarity for free-text fields | normalised edit similarity (ANLS) for names and addresses | exact match is too strict there |
| Calibration | expected calibration error of the field confidence | confidence must mean something |
| **Automation rate at fixed precision** | share of fields (and documents) above threshold when thresholds are set so that accepted fields are correct in 99.5 % of cases (target to be confirmed) | measures how much review work is saved |
| Cost and latency | per document | practical choice between profiles |
| Suggestion accuracy | category and tax code top-1 and top-3, measured in a replay of the user's history in time order | measures learning |

### 6.6 Harness

- A command-line tool in the repository runs any pipeline configuration over
  a data set and writes a result file: per-field outcomes, confidence,
  cost, time, pipeline and model versions.
- Results are compared in a small report (table plus per-field breakdown and
  a list of failures with document thumbnails for the private set).
- Runs on the public or synthetic set happen in CI for every pipeline change;
  runs on the private set are triggered manually.
- Commercial products are compared through their APIs where their terms
  allow publishing results; where they do not, results are kept internal.

### 6.7 What "best on the market" means

MARIE claims it only when, on the held-out set, its best profile is at or
above every compared commercial service on field accuracy and on automation
rate at the fixed precision, with the method and the public subset published
so the comparison can be repeated.

---

## 7. Supporting services

| Need | Option | Note |
|---|---|---|
| EU VAT ID check | VIES web service of the European Commission | availability per member state varies; a failed check means "could not check", not "invalid" |
| VAT ID check with name and address confirmation (Austria) | FinanzOnline UID query web service, level 2 | needs FinanzOnline web-service access; documentation read is dated 2023 (<https://www.bmf.gv.at/dam/jcr:e6acfe5b-f4a5-44f6-8a57-28256efdb850/BMF_UID_Abfrage_Webservice_2.pdf>) |
| IBAN check | checksum locally | no external service |

Each check result is stored with date and reference on the contact
(`vat_id_checks`), since proof of the check can matter later.

---

## 8. Unverified and open points

Research was done by sub-agents whose fetch tool returns summarised page
text, so wording of quotes may be paraphrased. The following points were
**not** confirmed at a primary source and must be re-checked before they are
relied on:

MCP
- Publication dates of the revisions before 2026-07-28 (only inferred from
  their names).
- Which hosts already speak 2026-07-28, and which support elicitation
  (documented only for VS Code and Cursor in the pages read).
- How complete server-side authorization is in each SDK.
- Whether the official conformance test suite covers 2026-07-28.
- Formal maturity of the Tasks and MCP Apps extensions.
- The security best-practices page as read contained no section on prompt
  injection; the page should be read again in full.

OCR and models
- German-language quality of every local engine and model: not confirmed by
  any page; to be measured by our benchmark.
- Licence of Tesseract (not shown on the page read) and the additional
  conditions of MinerU and dots.ocr.
- Prices for Google Document AI and Azure prebuilt invoice models.
- EU-region availability and data-processing agreements of AWS Textract and
  OpenAI; availability of the newest Claude models on EU endpoints of Bedrock
  and Vertex per model.
- All benchmark numbers quoted are vendor- or author-reported; the two
  confidence papers are preprints.
- Not researched: Klippa, Rossum, GOT-OCR, Nanonets-OCR, Apple's on-device
  text recognition.

Legal
- Status of the EU–US Data Privacy Framework appeal (secondary sources only).
- A reported Austrian Federal Administrative Court decision of May 2026 on a
  US data transfer (seen only as a search snippet).
- The EDPB anonymisation guidelines were located but not read in full.
- Treatment of health-related receipts under Art. 9 GDPR: stated from general
  knowledge, no source fetched.
- VIES terms of use and rate limits: the official technical page could not be
  retrieved.
- Whether commercial providers' terms allow publishing benchmark results.

Design questions for the owner are in
[OPEN_QUESTIONS.md](OPEN_QUESTIONS.md).
