# ADR-0073: An agent uploads files to a short-lived address, not through the model

- Status: accepted (the owner, 2026-12-25), slice 1 built the same day; slice 3 (downloads of receipts, invoices, the archive and series) built 2026-12-30
- Decided by: the owner, who took the proposed answers of "For the owner"
- Builds on: [ADR-0011](0011-one-command-layer-for-ui-and-mcp.md) (one
  command layer), [ADR-0012](0012-mcp-server-transport-and-auth.md) (MCP
  transport and sign-in), [ADR-0065](0065-several-files-of-a-receipt.md) (a
  receipt holds several files)

## Context

An agent can call `receipt.capture` and `receipt.attach_file` through MCP. In
practice neither takes a real document:

- The file is an argument of the call (`contentBase64`), and the model writes
  the arguments. A PDF of 200 KB is about 270 000 characters that the model
  has to write without a mistake.
- The MCP endpoint refuses a request above 1 MiB (`MAX_BODY_BYTES` in
  `packages/mcp-server/src/http.ts`), so about 780 KB is the largest file. The
  schema of the command promises 20 MB.

The web app has no such problem: it sends the bytes as the body of
`POST /api/files/receipts`, with the session of the person. An agent has no
session, and the model does not see the access token its client holds.

### Why not the file extension of MCP

There is an experimental extension for this,
[`io.modelcontextprotocol/files`](https://github.com/modelcontextprotocol/experimental-ext-file-uploads/blob/main/specification/draft/file-uploads.md):
the tool marks an argument with `x-mcp-file`, the server answers with an
upload target, and the client sends the bytes. Claude supports it, but not for
an installation like MARIE (read on 2026-12-25):

- Claude transfers files only for connectors added from its directory, at an
  address of the listing. An address that each customer enters is excluded
  ([documentation](https://claude.com/docs/connectors/building/files.md)).
- "Custom connectors and MCP servers you add yourself don't work with file
  transfers"
  ([help page](https://support.claude.com/en/articles/18534325-send-files-to-connected-apps-and-save-files-from-them)).
- The bytes come from Anthropic's servers to a public IPv4 address on port
  443. A MARIE behind Tailscale or on a private network has none.

The extension uses the same idea as this proposal: the tool call names the
file, the bytes go to an address. If Claude opens it to servers of one's own,
it can be a second way in to what is described here.

## Decision

### 1. One command gives the address

`receipt.request_upload` (scope `receipts:write`, risk `draft`, channel `mcp`
only) takes a list of 1 to 50 files. Each entry has:

| Field | Meaning |
|---|---|
| `fileName` | The name the receipt shows |
| `direction`, `kind`, `extractionHint`, `readLater`, `morePages` | As in `receipt.capture` |
| `receiptId`, `role` | Instead of the fields above: a further file of this receipt, as in `receipt.attach_file` |

It answers with a key, the time it ends, one address per file and one command
as an example:

```bash
curl -sS -g -T '/path/to/file' \
  -H 'Authorization: Bearer <key>' -H 'X-Marie-Request: 1' \
  'https://marie.example/api/agent-uploads/1'
```

- The entries are listed one by one, so that each file has its own hint and
  direction. The name stands in the call and not in the address, because
  addresses end up in logs.
- `-g` is needed: without it curl reads `[1-2]` and `{a}` in a file name as a
  pattern and does not find the file (tried with curl 8.14.1; with `-g` a name
  with an umlaut, brackets, braces, a comma and a percent sign arrived whole).
- Single quotes, and a placeholder instead of the file name: a name chosen by a
  stranger can hold shell code (`$(…)`), which double quotes would run.
- `direction` has to be given for every new receipt, and a further file is
  refused at once when its receipt cannot take one.
- The address is built from the public origin of the installation, as links in
  mails are.

### 2. The route runs the command that exists

`PUT /api/agent-uploads/<number>` takes the file as the body, at most
`MARIE_MAX_FILE_MB`, checked while it streams in. It then runs
`receipt.capture` or `receipt.attach_file` through the executor, as the agent
and with the channel `mcp`. So the check of the file type, the recognition of
duplicates, the reading, the audit log and the activity list of the agent
stay as they are, and nothing is ready or booked by an upload.

The answer is short, because it goes back into the model: receipt id, status,
`created`, `duplicateOf`, and whether a reading runs. A refusal has the code
and the sentence of the command. The agent reads the rest with `receipt.get`.

### 3. The key

- 256 random bits. The database holds the SHA-256 only, as for invitations.
- Valid for 15 minutes. A number is used up when its file is stored; a
  refused or broken upload can be repeated until then.
- It can upload the files it was made for and nothing else. It reads nothing.
- It belongs to the grant of the agent. Every upload checks the grant, the
  membership of the person and the scope again, as every MCP call does.
  Revoking the grant ends the key at once. The check is made before the body is
  read and again after it, as of that moment: a key that ended or was cancelled
  meanwhile stores nothing.
- Two uploads of one number at the same time: the second is refused. The claim
  of the first ends with its answer, or after five minutes if the server stopped.
  An upload whose claim was taken over stores nothing (2026-12-30).
- A file has four minutes to arrive; after that the answer is 408 and the number
  is free again (2026-12-30).
- It travels in the `Authorization` header, never in the address.
- `auditOutput` keeps it out of the audit log; the log holds the names, the
  count and the end time.
- `receipt.cancel_upload` ends a key early (the inverse of the command).
- At most 10 open keys per grant; expired ones are swept with the other
  authorization records.

What remains: the key stands in the conversation of the agent, and for the
length of the upload in the process list of that computer. Whoever reads it
within 15 minutes can put documents into the inbox, where a person sees them.

A certificate the computer does not trust (Caddy's own authority) stops curl. The
guide says never to answer that with `-k`: the key would go to whoever answers.

The rule against cross-site requests is not relaxed: the example sends the
header the server asks of every caller, and there is no cookie.

### 4. What changes for the old commands

`receipt.capture` and `receipt.attach_file` stay for programs that can send
bytes themselves. Their descriptions say that a model should use
`receipt.request_upload`, and that a request through MCP ends at 1 MiB. The
limit is not raised: it would not help a model.

The guide `booking` gets the new first step of "Receipt (Beleg) to booked
expense", and the sentence that the agent sends only files the person named.

### 5. Where it works

| Client | Works |
|---|---|
| Claude Code in the terminal and in the Code tab | Yes, when it may run `curl` and reaches MARIE. Its sandbox can block the network until the person allows the host |
| Chat of the Claude desktop app through `mcp-remote` | Not expected: the chat has no shell on the computer. The agent says so and names the page "Belege" |
| Another agent with a shell | Yes |

"Works" is expected from how these clients are built; it was not tried.

## Slices

1. Receipts and further files of a receipt: migration, command, route, guide,
   handbook (`agenten.md`), tests including one with the real `curl`.
2. Bank statements the same way (`bank_statement.upload` has the same
   problem).
3. Downloads: `receipt.get_file`, `invoice.get_file` and the exports return
   Base64 through the model too. An address that hands out one file once is
   the mirror of this; it needs its own look, because reading a file is
   recorded in the file access log and a leaked key would give a document away.

## Alternatives

- **Raise the limit of the MCP endpoint.** The model would still have to write
  the file.
- **Let the agent use its access token.** The client holds it and does not
  show it to the model, and it could do far more than upload.
- **The server fetches the file from an address the agent names.** The files
  lie on the person's computer, and the server would open addresses on an
  agent's word.
- **A local program instead of `mcp-remote`** that takes a path and sends the
  file. It would serve the chat of the desktop app too, but it is a program to
  install, sign and update. It can use the route of this proposal later.
- **A watched folder.** Not in this phase (ROADMAP). It also gives the agent
  no receipt id.

## For the owner (answered 2026-12-25: all as proposed)

1. The key is valid for 15 minutes, at most 50 files at once.
2. Every grant with `receipts:write` can upload; it may already do so through
   `receipt.capture`.
3. Uploading from the chat of the desktop app waits until it is missed.
4. Slice 1 first, without bank statements and downloads.

## As built (2026-12-25, slice 1)

Migration 0119 (`agent_upload`, `agent_upload_file`), the commands in
`packages/server/src/agent-uploads.ts`, the route in
`packages/server/src/web/agent-uploads.ts`. The example command was run through
a real shell with a file name that holds shell code.

Limits:

- Never tried with Claude Code or another real agent, nor through Caddy or
  Tailscale.
- `curl` as in the example is for macOS, Linux and Git Bash; PowerShell quotes
  differently and was not tried.
- A file that takes longer than four minutes to arrive cannot be sent this way
  (20 MB need about 0.7 Mbit/s).
- Should the server need more than five minutes to store a file that has
  arrived, the number can be claimed a second time; the log says so. The same
  bytes give no second receipt.
- The names and the hints of the files lie in the table until a day after the
  key ended.
- The activity list of members shows the two commands by their technical name.

## Slice 3: downloads (2026-12-30)

The owner asked for it on 2026-12-30: practice shows that an agent needs the
original files of receipts too. `receipt.get_file` answers Base64 through the
model, which no real document survives. The mirror of slice 1:

- `file.request_download` (scope `files:read`, risk `read`, channel `mcp` and
  agents only) takes a list, at most 50 files, one kind per entry:

  | Entry | File | Read by |
  |---|---|---|
  | `{receiptId, fileId?}` | Of a receipt; without `fileId` every one, so that no page is overlooked | `receipt.get_file` |
  | `{documentId, revision?}` | The issued PDF of an invoice, a cancellation or an estimate | `invoice.get_file` |
  | `{archivedInvoiceId}` | The PDF of an invoice of the archive | `archived_invoice.get_file` |
  | `{receiptSeriesId, versionId?}` | The document of a receipt series | `receipt_series.get_file` |

- It answers a key, its end, and per file the address, type, size and SHA-256
  (for a receipt also the role and the pages that belong to it), and one
  example:

  ```bash
  curl -sS -f -o '/path/to/file' \
    -H 'Authorization: Bearer <key>' \
    'https://marie.example/api/agent-downloads/1'
  ```

  With `-f` a refusal ends with an error and leaves no file that looks like
  the document.
- `GET /api/agent-downloads/<number>` checks the grant, the membership and the
  scope as every MCP call does and runs the command of the table as the agent.
  So the check of the hash and the entry in the file access log are those of
  the command. Fetching is in the access log; asking for an address is in no
  log.
- A revision or a version that was not named is fixed when the address is
  given: an invoice issued again meanwhile does not change what the address
  hands out.
- A fetched invoice has left MARIE, as with `invoice.get_file` (ADR-0019): under
  `until_released` it can then not be reopened. Asking for the address does
  not count.
- Risk `read`, like the `get_file` commands: with `draft` the scope would mix
  reads and writes, and an advisor who only reads would lose `files:read`.
- `file.cancel_download` ends a key early.
- One pair of commands and not one per area: the scope, the key and the limits
  are the same, and each tool costs an agent room in its context. The first
  version of the same day was called `receipt.request_download` and took
  receipts only; it was never released.

Where it differs from the upload, because a leaked key gives a document away:

- **Each number works once.** It is used up when the transfer starts, not when
  it ends. After a broken transfer the agent asks for a new address. A key
  read later in the conversation or in a process list opens nothing that was
  fetched.
- **Own tables and own keys.** A key for uploads never reads, a key for
  downloads never stores.

The key is valid for 15 minutes, at most 10 are open per grant, only the
SHA-256 is stored, and revoking the grant ends it at once, all as in slice 1.

### As built (2026-12-30, slice 3)

Migration 0132 (`agent_download`, `agent_download_file`), closed further by 0134
for both directions (the functions that change a number take the hash of the key
and check that it is open), the commands in
`packages/server/src/agent-downloads.ts`, the route in
`packages/server/src/web/agent-downloads.ts`.

Limits:

- The exports, the drafts' previews and the files of bank statements are not
  covered; the exports and previews still answer Base64.
- An agent without a shell (the chat of the desktop app) still has the
  `get_file` commands only.
- Never tried with a real agent, nor through Caddy or Tailscale. The example
  was run through a real shell with the real `curl`.
- A file that is missing or damaged in the store uses its number up too.
- The local copy is outside MARIE: the description asks the agent to delete it,
  nothing makes it do so.
