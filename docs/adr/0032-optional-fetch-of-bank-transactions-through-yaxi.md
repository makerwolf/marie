# ADR-0032: An optional fetch of bank transactions through YAXI

- Status: Accepted
- Date: 2026-12-04
- Decided by: project owner (2026-12-04, after the trial with a real
  account; section 0 names what is still open)

Adds to [ADR-0031](0031-no-ebics-file-import-is-the-bank-connection.md)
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
ADR builds on (sources and limits are in the notes):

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

YAXI's statement that it cannot read the data, and that the operator of
an installation needs no licence, is its own.

The owner then ran a trial against the real business account at the
Sparkasse (same notes, "The trial with a real account"). It showed:

- The bank is found (YAXI lists it as "Beta", with the redirect) and the
  business account is reached.
- Two one-time consents in a row failed: the accounts came, the
  transactions ended in a cancel without a reason. With one recurring
  consent, one confirmation at the bank was enough; transactions and
  balance then came without a further step.
- Every entry of 30 days had booking date, value date, amount, remittance
  text and a unique `entryReference`; all were booked. Name and IBAN of
  the counterparty came with about seven of ten entries. No bank
  transaction codes came.
- `entryReference` has the bank's own shape here, not YAXI's. Whether it
  is the same on another day is not known yet.
- Two entries of one day were compared with the camt.053 file: amounts,
  value date, counterparty and end-to-end id agree; the remittance text
  agrees for one and differs in spaces and punctuation for the other; the
  file's bank reference was found inside the fetched entry for both. Two
  entries are a hint, not a result.

Read for this ADR on 2026-12-04:

- YAXI's privacy policy (<https://yaxi.tech/privacy>, effective
  2026-11-14) covers the website, the account portal and contact
  requests. It says nothing about bank data passing through the service,
  names no role as processor and offers no data processing agreement.
  That YAXI neither sees nor stores bank data is said on its home page
  only.
- The two client packages and their 26 indirect dependencies carry
  licences on the allow list of `scripts/check-licenses.mjs` (MIT,
  Apache-2.0, BSD-3-Clause, 0BSD), read from their package files.

Three facts of MARIE's code shape the decision:

- A transaction is stored under a key that is a hash over account, booking
  date, amount, counterparty IBAN, remittance text, the bank's reference
  and the position among identical rows (`dedupeKey` in
  `packages/bank/src/helpers.ts`). A fetched entry has no field for the
  bank reference and, as the trial showed, not always the same remittance
  text as the same entry in a camt.053 file, so the same movement would
  get two keys and be stored twice.
- A transaction belongs to a statement, and a statement owns a stored file
  (migration 0018).
- The `BankConnection` interface that ADR-0006 and ADR-0031 name does not
  exist in the code; the import commands read files directly.

## Decision

### 0. What is still open, and what waits for it

- **A second run of the trial on another day** shows whether
  `entryReference` stays the same and which fetched field holds the
  bank's reference. Sections 1 and 2 are built before it; the key of
  section 3 is fixed after it.
- **Business use.** ADR-0031 (point 4) asks for terms that allow it, and
  YAXI's terms do not name it. The owner asks YAXI in writing whether
  business bookkeeping on the free tier is welcome. Building does not
  wait for the answer; a "no" withdraws this ADR.
- **Pending entries** were not seen at the real bank. The adapter stores
  an entry only when its status is booked and counts every other one.

If the second run shows data that does not carry the matching, this ADR
is withdrawn and ADR-0031 stands unchanged.

### 1. Optional, per organization, off by default

- The fetch exists only for an organization whose person entered the key
  of the organization's own YAXI account (key id and secret) on a settings
  page. Without it no command of the fetch calls YAXI, and the bank page
  points to the settings. MARIE ships no key. (Amended 2026-12-05, the
  owner's decision: a key in the server's environment, as first built, is
  impractical for an installation; the environment variables are dropped.
  The original rule was "per installation", set by the operator with
  `MARIE_BANK_FETCH=yaxi`, `MARIE_YAXI_KEY_ID` and `MARIE_YAXI_SECRET`.)
- The secret is sealed with `MARIE_SECRET_KEY` like the mail password,
  is never returned by a command or written to the audit log, and is part
  of `pnpm secrets:reseal`. Only a signed-in person sets, replaces or
  removes the key; an agent cannot. Saving it makes one call to YAXI to
  check the key. Removing it keeps the connections; their fetch pauses
  until a key is entered again.
- Which YAXI environment is used stays a setting of the installation
  (`MARIE_YAXI_ENVIRONMENT`, `production` by default, `integration` for
  development with demo banks).
- The server issues tickets for the services Accounts, Balances and
  Transactions only. It never issues one for a payment service, and the
  settings page tells the person to limit the key to these three where
  YAXI's portal allows it.
- The server talks to YAXI's production host only; the integration host
  is a development setting. The calls run outside database transactions,
  share the capped slots of the other external calls and have a deadline.
- The settings page says what the organization agrees to: bank
  data passes through YAXI's enclaves, what YAXI records per call and for
  how long, that the terms are "as is" and may change, and that YAXI's
  privacy policy does not cover the bank data and no data processing
  agreement is offered.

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
- A connection asks the bank for a recurring consent, so that one
  confirmation covers accounts, transactions and balances. One-time
  consents are not used.
- After the confirmation the server reads the accounts. The connection is
  bound to the MARIE bank account whose IBAN and currency equal one of
  them; with no such account it is refused and nothing is kept for it
  (section 5 says what other connections to the same bank get).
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
  `entryReference`. Should the second run of section 0 show that the
  reference moves, the key is the hash of ADR-0020 without the bank
  reference and over the remittance text without spaces and punctuation.
- `entryReference` and, where the entry carries it, the bank's reference
  are stored with the transaction, so that a later decision can recognise
  a movement across file and fetch without fetching again.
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
  sources. The trial hints that the bank's reference would allow it at
  this bank; two entries of one bank do not carry a rule for all, and the
  rule of this section holds whatever a bank delivers.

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
- A second account at the same bank (added 2026-12-27). A bank may let a
  new recurring consent of a person replace the earlier one; YAXI's
  documentation does not say whether it does. In operation the fetch of
  the first account asked for the person at its next run after a second
  account had been confirmed at the bank and refused by MARIE
  (`account_not_found`). That the new consent was the cause is likely,
  not shown. So a new consent, whatever becomes of the account it was
  asked for, is handed to every other connection to the same bank whose
  account the bank reported (`newConsentMayReplaceOld`, YAXI only;
  `alsoRenewed` in the output). These connections then share one consent:
  newer connection data of a fetch goes to those that hold the same data.
- A failed call to YAXI is one line in the server log (added 2026-12-27):
  `[bank-yaxi] organization …, confirm: ProviderErrorException
  (provider_error), ticket …, trace …`. It holds the step, the class and
  fixed code of the error, the id of the ticket and YAXI's trace id
  (interactive calls only), never a text of the bank, an IBAN, a ticket
  or connection data.
- The diagnostic archive of a failed call (added 2026-12-29): YAXI's
  support asks for the output of `trace()`
  (https://docs.yaxi.tech/diagnostics.html). It needs the ticket of the
  call, which lives for minutes, so the server fetches it in the
  background right after the failure (30 s, one more try after 10 s) and
  keeps it as a file in `MARIE_DIAGNOSTICS_DIR`; a second log line names
  the file or the kind of the error. Only YAXI can decrypt it, and it may
  hold personal data: MARIE sends it to nobody, does not back it up, and
  deletes it at the next archive or start once it is 30 days old or 20
  newer ones of the same organization exist (MARIE's own figures; YAXI
  names no period for its copy). The owner downloads it on the page
  "Bankabruf": `GET /api/bank-fetch/yaxi-archives` and `…/<name>`, plain
  routes for people with `bank_fetch_key:write`, no commands, so no agent
  gets one; the file name holds the organization, and a name of another
  one answers 404. A download is not logged. The operator copies all of
  them out with `deploy/marie yaxi-archives <dir>`. There is none
  for a scheduled or manual fetch of transactions (the refresh client has
  no trace), without an answer of YAXI, or when the person canceled.

### 6. The balance as a warning

- After a fetch the server asks for the booked balance. Where MARIE knows
  a closing balance of an earlier statement of the account, it compares
  that balance plus all stored transactions since with the bank's figure
  and puts a warning on the fetched statement when they differ, with the
  difference. It refuses nothing: the figure has no cut-off day.

## Consequences

- For an organization that turns this on, bank data no longer flows from
  the bank to the user's server only (a consequence ADR-0031 names), and
  the organization has a contract with a small provider whose regulatory
  construction nobody checked for MARIE. If YAXI ends or changes, the
  person ends the connection and uploads files again; nothing stored
  depends on YAXI.
- A person still acts at least every 180 days, and for history older than
  90 days.
- At the owner's bank about three of ten fetched entries name no
  counterparty. Whether the file names one for the same entries is not
  known; where it does, suggestions for fetched transactions are weaker
  than for imported ones.
- The organization, not MARIE, answers for passing bank data to a provider
  whose privacy policy is silent on it.
- Two new runtime dependencies with cryptography of their own enter the
  server image, also for installations that never use them.
- Two more secrets exist, both sealed in the database: the API key per
  organization and the connection data per bank account. Both are part of
  backups and of `pnpm secrets:reseal`.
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
  to this ADR.
- **open-banking.io (Enable Banking):** terms that name business use, a
  small monthly price, but two third parties and no confirmation for
  Austria (ADR-0031). To be looked at if YAXI's answer on business use
  is "no".
- **Run the client in the browser:** what YAXI's documentation describes,
  and needed for banks with user id and password. It puts the library and
  its attestation into the web app and still needs the server for the
  scheduled fetch. Not needed for redirect banks.
- **Recognise one movement across file and fetch:** would allow both
  sources for the same days. By content it needs a key without remittance
  text and bank reference, which is too weak for identical rows; by the
  bank's reference it rests on two entries so far. Left for a later
  decision; section 3 keeps what it would need.
- **Store fetched transactions without a file:** fewer rows, but then
  nothing shows what the provider delivered, and the statement table
  would need a second kind of parent.
