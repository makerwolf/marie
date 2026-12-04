# ADR-0032: An optional fetch of bank transactions through YAXI

- Status: Proposed
- Date: 2026-12-04
- Decided by: nobody yet (draft of the main session for the project owner)

Would add to [ADR-0031](0031-no-ebics-file-import-is-the-bank-connection.md)
(point 3: "no aggregator is built now") and to
[ADR-0020](0020-bank-statements-and-matching.md) (section 2, import). The
file import stays as it is and stays the default.

## Context

Since ADR-0031 a statement reaches MARIE by an upload by hand, at the
owner's bank one file per booking day. ADR-0031 left YAXI as a lead and
named what an automatic fetch has to meet (point 4): terms that allow
business use, and an account with the provider per installation, so that
MARIE is no contract party and holds no shared key.

[Spike 0040](../spikes/0040-yaxi-notes.md) read YAXI's pages and tried the
service against its integration environment with demo banks. What this
draft builds on (sources and limits are in the notes):

- Each operator registers alone and gets a key; up to 1 000 service calls a
  month are free. The terms do not exclude business use; they do not name
  it either.
- The client libraries are Apache-2.0 and run in Node without a browser.
- Transactions arrive with booking date, value date, signed amount, both
  parties, remittance text and a reference (`entryReference`) that was
  unique and the same in a second fetch. No bank reference came with them.
- There is no statement: no period, no opening or closing balance. The
  balance service gives the booked balance at the time of the call.
- Without the person: at most 90 days back, typically four fetches a day,
  a consent of at most 180 days.
- The Austrian banks YAXI lists are marked "Beta" and use a redirect to
  the bank, so no user id or password passes through the application.
- A return address on `127.0.0.1` was accepted by the demo bank.

Nothing was tried with a real bank. YAXI's statement that it cannot read
the data, and that the operator of an installation needs no licence, is
its own.

Three facts of MARIE's code shape the decision:

- A transaction is stored under a key that is a hash over account, booking
  date, amount, counterparty IBAN, remittance text, the bank's reference
  and the position among identical rows (`dedupeKey` in
  `packages/bank/src/helpers.ts`). A fetched entry has no bank reference
  and maybe another remittance text than the same entry in a camt.053
  file, so the same movement would get two keys and be stored twice.
- A transaction belongs to a statement, and a statement owns a stored file
  (migration 0018).
- The `BankConnection` interface that ADR-0006 and ADR-0031 name does not
  exist in the code; the import commands read files directly.

## Decision

### 0. Before anything is built

This ADR is accepted only after a trial with the owner's real account
(the owner enters the bank's confirmation; a script fetches and prints
structure and shares only):

- the owner's Sparkasse is found in YAXI's production search, and a
  business account can be reached;
- `entryReference` is the same for the same entry on two different days;
- the entries of one booking day are compared with the camt.053 file of
  that day: the same number, the same amounts, and how far remittance text
  and counterparty agree;
- pending entries are told apart from booked ones.

Also before it is accepted: YAXI's privacy policy is read, the licences of
the indirect dependencies pass `scripts/check-licenses.mjs`, and the owner
decides whether to ask YAXI in writing that business bookkeeping on the
free tier is welcome.

If the bank is not reachable or the data does not carry the matching, this
ADR is withdrawn and ADR-0031 stands unchanged.

### 1. Optional, per installation, off by default

- The fetch exists only where the operator sets it up: `MARIE_BANK_FETCH=yaxi`
  with `MARIE_YAXI_KEY_ID` and `MARIE_YAXI_SECRET` from the operator's own
  YAXI account. Without them no screen, command or dependency call of the
  fetch is active. MARIE ships no key.
- The server issues tickets for the services Accounts, Balances and
  Transactions only. It never issues one for a payment service, and the
  documentation tells the operator to limit the key to these three where
  YAXI's portal allows it.
- The server talks to YAXI's production host only; the integration host
  is a development setting. The calls run outside database transactions,
  share the capped slots of the other external calls and have a deadline.
- The documentation of the setting says what the operator agrees to: bank
  data passes through YAXI's enclaves, what YAXI records per call and for
  how long, and that the terms are "as is" and may change.

### 2. Redirect banks only, and the server runs the flow

- A bank can be connected when its credentials model is the redirect.
  A bank that wants user id and password in the application is not
  offered: YAXI's documentation says such credentials must never reach a
  backend, and MARIE does not load the library into the browser for it.
- The server runs the client. The browser receives the bank's redirect
  address and comes back to a return page of MARIE; the server then
  confirms and polls, and stops polling after a fixed time.
- Only a signed-in person starts or renews a connection. An agent cannot:
  the step ends in the person's online banking.
- After the confirmation the server reads the accounts. The connection is
  bound to the MARIE bank account whose IBAN and currency equal one of
  them; with no such account it is refused and nothing is kept.
- Per bank account MARIE keeps the connection id, the account as the bank
  names it and the newest connection data. The connection data is sealed
  with `MARIE_SECRET_KEY` like the mail password, replaced after every
  call and never returned by a command or written to a log.

### 3. A fetch is a statement of its own format

- `@marie/bank` gets the `BankConnection` interface (search for a bank,
  start and continue a connection, fetch) and a new statement format
  `fetched`. The YAXI adapter is a package of its own that only
  `@marie/server` composes; `@marie/bank` stays free of network code.
- A fetch stores what it received as a JSON file in the write-once file
  store and creates a `bank_statement` of the format `fetched` that owns
  it: period from the first to the last booking date, no balances. Its
  entries go through the same code as a file's entries, so counts,
  suggestions, links and the transaction list do not change.
- Only booked entries are stored; pending ones are counted, as today.
- The key of a fetched transaction is a hash over the bank account and
  `entryReference`. Should the trial of section 0 show that the reference
  moves, the key is the hash of ADR-0020 without the bank reference.
- A fetch asks by date, from a few days before the last fetched booking
  date, and lets the key drop what is known. It does not use the
  "from this reference on" range, so one lost reference cannot open a gap.
- A fetched statement cannot be discarded once a later fetch exists.

### 4. One source per booking day

- A connected bank account has a date from which its transactions come
  from the fetch. The person chooses it when connecting; the proposal is
  the day after the end of the newest imported statement.
- From that date on the fetch stores entries; a file import for the same
  account stores only entries before it and counts the others as "covered
  by the fetch". Before that date it is the other way round.
- Ending a connection sets its last day; files take over after it. To
  close a gap (a lapsed consent, more than 90 days), the person ends the
  connection, imports files up to a day and connects again from the next.
- No attempt is made to recognise the same movement across the two
  sources.

### 5. Rhythm and renewal

- The server fetches twice a day per connected account, and a person can
  fetch at any time from the bank page (that call tells YAXI the person
  is present).
- An agent may trigger a fetch (`bank:write`); it counts against the
  bank's limit for fetches without the person. A fetch that the bank
  refuses for this limit is reported as such and not repeated that day.
- When a fetch needs the person (consent ended, bank asks again), the
  account shows "renew the connection" on the bank page and in
  `bank_connection.status`, and the scheduled fetch pauses for it. From
  two weeks before the 180 days end the page says so.

### 6. The balance as a warning

- After a fetch the server asks for the booked balance. Where MARIE knows
  a closing balance of an earlier statement of the account, it compares
  that balance plus all stored transactions since with the bank's figure
  and puts a warning on the fetched statement when they differ, with the
  difference. It refuses nothing: the figure has no cut-off day.

## Consequences

- For an installation that turns this on, bank data no longer flows from
  the bank to the user's server only (a consequence ADR-0031 names), and
  the operator has a contract with a small provider whose regulatory
  construction nobody checked for MARIE. If YAXI ends or changes, the
  person ends the connection and uploads files again; nothing stored
  depends on YAXI.
- A person still acts at least every 180 days, and for history older than
  90 days.
- Two new runtime dependencies with cryptography of their own enter the
  server image, also for installations that never use them.
- Two more secrets exist: the API key in the environment and connection
  data per bank account in the database; the second is part of backups
  and of `pnpm secrets:reseal`.
- The balance check and the gap warning of ADR-0020 do not exist for
  fetched statements; section 6 is weaker.
- The fetch cannot be tested end to end in the suites (the demo banks need
  a key and the network): tests use a fake `BankConnection`, and the
  spike script stays the only thing that talks to YAXI.
- The state of a connection that is being set up lives in the server's
  memory for the minutes it takes; a restart in between means starting
  again.

## Alternatives considered

- **Leave it at ADR-0031:** nothing to build and no third party. The
  price is an upload per booking day. Stays the default whatever happens
  to this draft.
- **open-banking.io (Enable Banking):** terms that name business use, a
  small monthly price, but two third parties and no confirmation for
  Austria (ADR-0031). To be looked at if the trial of section 0 fails at
  the bank's coverage.
- **Run the client in the browser:** what YAXI's documentation describes,
  and needed for banks with user id and password. It puts the library and
  its attestation into the web app and still needs the server for the
  scheduled fetch. Not needed for redirect banks.
- **Recognise one movement across file and fetch:** would allow both
  sources for the same days, but needs a key without remittance text and
  bank reference, which is too weak for identical rows.
- **Store fetched transactions without a file:** fewer rows, but then
  nothing shows what the provider delivered, and the statement table
  would need a second kind of parent.
