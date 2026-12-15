# ADR-0056: Extraction is set up in the web app, per organization

- Status: Accepted (2026-12-13), built 2026-12-13
- Decided by: the owner, in a question round on 2026-12-13 (he uploaded a
  test receipt, found no extraction on its page and no place to turn it
  on; "we want to do without `.env`")
- Date: 2026-12-13
- Replaces: section 2 of
  [ADR-0030](0030-model-extraction-and-confidence-on-review.md) (the
  provider as a setting of the installation). Everything else of ADR-0030
  stands.

## Context

ADR-0030 built extraction by a local model and turned it on by three
variables of the server (`MARIE_EXTRACTION`, `MARIE_OLLAMA_MODEL`,
`MARIE_OLLAMA_URL`). With them unset the pages say nothing about
extraction at all, so a person cannot learn that it exists, and a person
without a terminal cannot turn it on.
[ADR-0007](0007-ai-provider-no-default.md) wanted the choice per
organization on a setup screen from the start; ADR-0030 postponed that.

## Decision

### 1. A setting of the organization with three states

| State | Meaning |
|---|---|
| not decided | nothing was chosen yet (no stored setting) |
| `off` | the organization works without extraction, by choice |
| `ollama` | an address and the tag of a vision model |

"Not decided" and `off` read no document. They differ in what the pages
say: only "not decided" shows the hint of section 4.

The three variables are no longer read. When one of them is set, the
server says once at start that extraction is set up in the web app now.
There is no fallback and no precedence: two sources for one setting make
a page that disagrees with what the server does.

### 2. Who changes it

- Reading the setting: everyone who reads receipts (`receipts:read`).
- Changing it and probing an address: the owner of the organization only
  (an own scope that only the role owner holds). Every change is in the
  audit log with the old and the new state, address and model.
- An agent can read it. A change by an agent has the risk `irreversible`
  and runs only with a person's approval, which names old and new address
  and model: the address decides where the documents of the organization
  are sent.

### 3. The page "Einstellungen, Belegerkennung"

- The person enters the address (default `http://127.0.0.1:11434`) and
  asks for a check. The server asks Ollama there and answers with the
  installed models that are local and can read images. The person chooses
  one of them; there is no free text field for the model.
- A setting is stored only when the check passes in the same command: the
  address is allowed, Ollama answers, the model is installed, local and
  reads images.
- The address rules of ADR-0030 stay (loopback, private ranges, the
  shared range `100.64.0.0/10`, a name that resolves to one of them;
  plain HTTP, no credentials, no redirect, no proxy, no pull).
- An address that is not this machine needs the person's statement that
  the machine is theirs and the network trusted; the page says that the
  pages of a document travel unencrypted and that Ollama has no sign-in.
  The statement is stored with the setting. For a loopback address the
  page says that documents do not leave the machine.
- A failed check says in a sentence what went wrong and what to do
  (address not allowed, not reachable, no answer in time, no model that
  reads images). For a loopback address that is not reachable it adds
  that inside Docker this address is the container itself.
- Opening the page checks the stored address and shows the result. It
  changes nothing.
- After turning extraction on the page offers to read the receipts that
  wait in the inbox ("N Belege im Eingang lesen lassen"). Nothing is read
  by itself: a run takes seconds to minutes and they run one after the
  other.

### 4. The hint where extraction is missing

Only while the state is "not decided", and only for a person who may
change the setting:

- on the review page of a receipt in the inbox, where the note "Das
  Dokument wurde noch nicht gelesen" would stand, unless the receipt was
  read from a structured e-invoice;
- above the receipt list, with the upload.

It offers two ways: "Einrichten" (the page of section 3) and "Ohne
Erkennung arbeiten" (stores `off`). Other members see nothing: a hint
without an action is noise.

A failed run whose reason is the provider (not reachable, cannot be
used) shows the owner a link to the page. Nothing turns itself off.

### 5. The job

One job per server process, one document at a time, as before. A request
carries the address and the model of the organization's setting at the
time it was asked for. When the setting changes (off, another address,
another model), the requests of that organization that still wait are
dropped and their receipts stay in the inbox; the document being read is
finished and stored. A run keeps recording its provider, model and model
digest, so a later change of the setting never changes what a stored run
says.

## Consequences

- An installation needs no variable and no restart to use extraction.
- The start line of the server no longer names a model; whether a model
  is on is a fact of each organization.
- `deploy/compose.yaml`, `.env.example` and the handbook lose the three
  variables. An installation that had set them must set extraction up on
  the page once (none is known that had).
- The benchmark keeps its own command-line options and the loopback rule.
- The name of the function in the application is **Belegerkennung**
  (glossary: Extraction). The sentences of the review page keep the verb
  "lesen".

## Limits, named

- An installation with several organizations of different owners: each
  owner can point the server at any private address the server reaches,
  that is, into the operator's network. Before hosted use this needs a
  statement of the operator (which addresses organizations may use) or a
  provider run by the operator.
- The statement about a trusted network is a checkbox, not a proof.
- The job is still in memory; after a restart a waiting receipt is in
  the inbox and is read by hand or with the inbox offer.

Not in this slice: a step in the guided start (the hint above the
receipt list is the entry), the extraction state in the receipt list, a
cloud provider, OCR, suggestions for category and tax code.

## As built (2026-12-13)

Migration 0091 (`extraction_setting`); commands `extraction_settings.get`,
`.check`, `.set` and `receipt.extract_inbox`; scope
`extraction_settings:write` for the role owner; page
`/settings/extraction`; the hints in `ExtractionHint.tsx`.

- The check has a sixth reason, `busy`: the slots for calls to other
  servers are all taken.
- `extraction_settings.check` has the risk `read`: a holder of the scope,
  an agent too, can ask a private address for its list of models without
  an approval. No document is sent by it.
- A probe holds a database connection for up to 5 s.
- `inboxWaiting` and the inbox offer leave out a receipt with a failed
  run; it is read again from its own page.
- The inbox offer shows whenever extraction is on and receipts wait, not
  only right after saving; it queues at most 200 per click.
- The link to the settings from a failed run covers "not reachable" and
  "cannot be used", not a timeout or another provider error.
- A run that failed before an extractor existed stores the pipeline
  version `unread`.
- Tested against the mock Ollama only (unit, database and one e2e);
  never against a real Ollama, never in the Docker image. No page was
  seen by eye, on a phone, in dark mode or in English; the sentences
  were not read by the owner.

## Alternatives considered

- **Keep the variables as a default until the page is used:** no break
  for an installation that set them, but the page would show a state it
  does not hold, and the owner asked to do without them.
- **A setting of the installation, changed on a page by its owner:**
  fits the address (it belongs to the server's network), but ADR-0007
  decided per organization, and "work without a model" is a choice of a
  business, not of a server.
- **A free text field for the model:** what the variable was; a typing
  error shows only at the first receipt, and the person cannot know which
  of their models read images.
- **Show the hint to every member:** more people learn of the function,
  but only one can act on it.
- **Turn extraction off after repeated failures:** quiet, but a machine
  that sleeps at night would end the setting.
