# ADR-0030: Extraction by a local model, and what the review page says about each field

- Status: Accepted
- Date: 2026-12-02
- Decided by: project owner (drafted by the main session, built before the owner read it; accepted 2026-12-02)

## Context

[ADR-0013](0013-document-pipeline.md) puts an extraction provider and a
confidence computed by MARIE after the structured path.
[ADR-0029](0029-structured-e-invoices-as-receipts.md) built the structured
path and the table `extraction_run`. A receipt that is not an e-invoice
still arrives empty, and a person types every value.

[Spike 0009](../spikes/0009-ollama-extractor.md) built a local extractor in
the benchmark: page images to a vision-language model served by Ollama,
schema-constrained JSON out, all parsing and all confidence in MARIE's code.
What it found limits what the product may claim:

- The confidence is a table of fixed numbers with reason codes. It is not a
  calibrated probability.
- On real receipts (unverified labels) no field reached the precision target
  of 99.5 %. Nothing may be accepted without a person.
- The negative signals that do not depend on layout (not found in the text,
  failed arithmetic, invalid format) mark mostly wrong values. The
  role-conflict signal does not: the values it flagged agreed with the
  booking in 96 % of cases.
- Documents without a text layer (scans, photos) have no grounding at all.

## Decision

### 1. The extractor moves out of the benchmark

A package `@marie/extraction` holds the Ollama extractor, its prediction
schema and its confidence rules. The benchmark and the server both use it,
so the product runs exactly what the benchmark measures, and a change to
prompt or rules shows in the version string of both.

### 2. The provider is a setting of the installation, off by default

| Variable | Meaning |
|---|---|
| `MARIE_EXTRACTION` | `ollama` turns the provider on; unset or `off`: no provider ("no AI" mode of [ADR-0007](0007-ai-provider-no-default.md), unchanged) |
| `MARIE_OLLAMA_MODEL` | the model tag; required with `ollama`; no default (ADR-0007 names none, and the model must be installed by the operator) |
| `MARIE_OLLAMA_URL` | default `http://127.0.0.1:11434` |

Ollama runs on the machine of the server or on a machine in the operator's
local network (asked for by the owner on 2026-12-02: MARIE in a VM, Ollama
on a Mac beside it). The server accepts:

- a loopback address (`127.0.0.1`, `[::1]`, `localhost`), as the spike did;
- an address in a private range: `10.0.0.0/8`, `172.16.0.0/12`,
  `192.168.0.0/16`, `fc00::/7`;
- an address in the shared range `100.64.0.0/10`, which overlay networks
  such as Tailscale use (the owner connects the two machines that way);
- a host name. The lookup of every connection is filtered to the addresses
  above, so a name that resolves elsewhere is refused when the connection
  is made, not at start.

Everything else is refused: public addresses, link-local addresses,
IPv4-mapped IPv6. The other guards of the spike stay:
plain `http` only, no credentials in the address, no redirects, no proxy,
no model marked remote, no pull.

What the server cannot know and the operator must: the pages of a document
travel to that machine over plain HTTP, unencrypted unless the network
itself encrypts (an overlay network does), so the network must be one the
operator trusts; the shared range is not an overlay network by itself:
some internet providers give their customers addresses from it (carrier
NAT), and the server cannot tell the two apart; Ollama has no sign-in, and to be reached it must listen on the
network interface, where every device of that network can use it. The
start line of the server says when the model is not on its own machine.

The benchmark keeps the loopback rule: it runs over the private set, and
its promise is that those documents do not leave the machine.

The server says at start what is configured. A wrong configuration is
reported at start and leaves the provider off; it does not stop the server.

This is narrower than ADR-0007, which wants the choice per organization on a
setup screen. An installation has one organization today and its operator is
the owner; the choice per organization comes with the setup screen and
before any hosted use.

### 3. Extraction is a job after the capture, never inside it

A model answers in seconds to minutes. No command waits for it and no
database transaction is held open.

- `receipt.capture` stores the file as before. When no e-invoice was found
  and a provider is on, it asks for an extraction after its commit.
- `receipt.extract` asks for one by hand, for a receipt that is still in the
  `inbox` (a retry after a failure, or a receipt captured before the
  provider was turned on). Scope `receipts:write`.
- The job belongs to the server process, one document at a time, like the
  import run (ADR-0024): it reads the file from the store, runs the
  extractor, and writes the result through a command as the person who
  asked, channel `job`. Its queue is in memory; after a restart a waiting
  receipt is simply still in the inbox and can be read by hand.
- The structured path always wins: a receipt that has a structured run is
  never given to a model.

### 4. What a run writes

The values are a proposal, as on the structured path:

- header: kind, supplier name and VAT ID, document number, issue date,
  service period, due date, currency, the three totals, IBAN and payment
  reference as payment hints;
- one line per row of the tax breakdown (basis and tax, no category, no tax
  code), only when the arithmetic checks of the breakdown passed; otherwise
  the header alone and the problem `lines_not_taken`;
- the status `needs_review`. Nothing is ever `ready` or booked by a run.

A value the extractor could not parse is left out. A value with a low
confidence is still proposed: the person sees it with its mark, which is
less work than typing it and no less safe than an empty field.

If a person changed the receipt while the model was working (it is no
longer in the `inbox`), the run is stored and the receipt is left alone
(problem `not_applied`).

A failed run (provider unreachable, timeout, invalid output) is stored too,
with a problem code and no values, so that the page can say so after a
restart. Error texts of a provider are not stored: they can quote the
document.

### 5. What is kept

`extraction_run` gains the method `model` and the columns `provider`,
`model`, `model_digest`, `pipeline_version` (the version string of the
extractor) and `duration_ms`; `syntax` and `container` are empty for a model
run.

A new table `extraction_field`, written once, one row per field of a model
run: `name`, `value` (as proposed), `confidence` (0 to 1, or empty),
`reasons` (codes only). The rows are the material for calibration later:
what was proposed, with which signals, against what the person booked.

The proposed value is document content and stays out of every command
output, as the parsed e-invoice does. `receipt.get` shows per field the
name, the confidence, the level, the reasons and whether the receipt still
holds the proposed value (`unchanged`).

### 6. Three levels, decided in one place

The screen does not show the number. It is not a probability, and "95 %"
would say more than is known. A pure function in the receipts package turns
confidence and reasons into a level:

| Level | Rule | The page says |
|---|---|---|
| `supported` | confidence of 0.90 or more | "Im Dokument gefunden" (quiet) |
| `check` | everything else | "Bitte prüfen", with the reasons in words |
| `doubt` | confidence under 0.50 | "Unsicher", with the reasons in words |

One exception, from the measurement on real receipts: a value that is low
only because of the role check (`role_conflict`, `role_ambiguous`,
`shared_occurrence`) and has no other negative reason (`not_grounded`,
`arithmetic_failed`, `format_invalid`, `date_order_broken`,
`kind_sign_mismatch`, `required_missing`) is `check`, not `doubt`. A mark
that is wrong most of the time teaches people to ignore marks.

Added on 2026-12-02, decided by the owner after a first run over 22 real
receipts (counts only): the kind of document whose word was found in the
text (`kind_keyword`: Rechnung, Kassabon, Gutschrift) and that has no
negative reason is `supported`. The extractor gives this case 0.80, its
highest value for a kind, so under the table above the kind carried
"Bitte prüfen" on every receipt. The rule value of the extractor stays
0.80, so the numbers of the benchmark stay comparable. On the synthetic
set of spike 0009 every kind with its word was right (20 of 20); for real
receipts there is no such number.

The number stays in the command output for agents, described as a rule
value, not a probability. The thresholds are constants of this decision,
not calibrated; no threshold drives anything but the wording.

### 7. The review page

- The note above the fields says who read the values ("Von einem lokalen
  Modell gelesen", with the model name), that every value is a proposal,
  and how many fields ask for a look. While a job runs it says so and the
  page asks again by itself; after a failure it says so and offers to try
  again.
- Each proposed field carries its mark beside its label: an icon with
  words, never colour alone. `check` and `doubt` add the reason in a
  sentence ("Nicht im Text des Dokuments gefunden", "Die Summen gehen nicht
  auf", "Das Dokument hat keinen lesbaren Text; der Wert konnte nicht
  gegengeprüft werden").
- A mark belongs to the proposed value. It disappears as soon as the person
  changes the field, and stays away once the receipt holds another value.
- A document without a text layer says once, in the note, that nothing
  could be cross-checked, instead of the same sentence on every field.

## Consequences

- With `MARIE_EXTRACTION` unset nothing changes: no new dependency is
  loaded for a document, no connection is made.
- The server gains `@napi-rs/canvas` (MIT, native binary per platform) for
  rendering pages.
- The extractor moves from `pdfjs-dist` 5 to the version the e-invoice
  reader uses (two versions cannot share a process). The numbers of spike
  0009 were measured with version 5.
- In the Docker installation loopback is the container itself; there the
  address is the one of the machine with Ollama in the local network. The
  Compose file passes the three settings on. Not tried: the image has
  never rendered a page (the native canvas in the container).
- A private address is not proof of a trusted machine. In a shared network
  (an office, a guest network) the rule allows more than is wise; the
  setting is the operator's statement that the machine is theirs.
- The quality on real receipts is unknown beyond the spike: unverified
  labels, a sample of 100. The page is honest about that by never calling a
  value certain.
- A scan or photo gets `check` on every field. Local OCR for grounding
  (AI.md 4.6) is the next step for those.

Not in this slice: the choice per organization and the setup screen; a cloud
provider; OCR; a second pass; supplier history; item lines from the model;
highlighting a value on the document; `extraction_field` rows for the
structured path; `receipt.accepted_extraction_run_id`; calibration from
reviews; suggestions for category and tax code; reading again for a receipt
that is no longer in the inbox.

## Alternatives considered

- **Run the model inside `receipt.capture`:** one step for the caller, but
  an upload of ten files would hold ten requests and transactions open for
  minutes, and a failure of the provider would look like a failed upload.
- **Show the confidence as a percentage:** what was asked for literally,
  but the number is a rule value; a level with its reason says what is
  known.
- **Propose only values above a threshold:** fewer wrong proposals, but no
  threshold is calibrated, and the person would retype values that are
  mostly right.
- **Let the server depend on `@marie/bench`:** no move, but the product
  would carry the generator, fonts and the import of the private set.
- **Loopback only, as in the spike:** the strongest promise, but the
  server of an installation is a small VM and the machine that can run a
  vision model is another one.
- **A list of allowed hosts as a second setting:** explicit, but the
  address is already a setting of the operator; a second one repeats it.
- **Any address the operator sets:** simplest, but one typing error or a
  changed DNS entry would send documents to the internet.
- **Keep the job state in the database:** survives a restart, but adds a
  queue table for a job a person can start again with one click.
