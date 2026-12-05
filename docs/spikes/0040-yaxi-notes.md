# Notes: YAXI as a way to fetch bank transactions (spike)

2026-12-04. A spike, no decision. [ADR-0031](../adr/0031-no-ebics-file-import-is-the-bank-connection.md) (same day) dropped EBICS,
made the file import the bank connection and left YAXI as a lead whose terms and Austrian coverage "were not read"; its point 4 names
what a later automatic fetch has to meet. [ADR-0020](../adr/0020-bank-statements-and-matching.md) says what happens after a
statement arrives. This note reads those two things and tries the service. Everything below was tried against YAXI's **integration**
environment and its demo banks only. No real bank, no Austrian bank and no real account was used.
The script: [0040-yaxi-spike.mjs](0040-yaxi-spike.mjs).

## What YAXI is (read on its pages on 2026-12-04, not verified further)

- An open-banking service without a brand of its own in the flow. A backend signs a "service ticket" (JWT, HS256, with a secret per
  API key); a client library opens an attested, encrypted channel to YAXI's enclaves, which talk to the bank (PSD2 API, FinTS or the
  bank's own interface); the result comes back as a JWT signed with the same secret.
  <https://docs.yaxi.tech/getting-started.html>, <https://docs.yaxi.tech/verify.html>
- YAXI states that it cannot read credentials or bank data and holds no state, and that it therefore needs no licence as a payment
  service provider. For some banks it uses certificates of DaoPay GmbH, a payment service provider licensed in Austria. Both are
  YAXI's own statements (<https://yaxi.tech/de/>, FAQ); nobody checked them for MARIE.
- Prices (<https://yaxi.tech/de/>, "Preise"): free up to 1 000 service calls a month with real banks, open-source and personal
  projects named as welcome; above that EUR 0.15 a call with a minimum of EUR 500 a month. A service call is a transfer, a balance
  request or a transaction request.
- Terms of use (<https://yaxi.tech/terms/>, effective 2025-05-12): provided "as is", revocable, may change with 30 days to object,
  German law. No clause excludes business use. The privacy policy was not read.
- What YAXI keeps (<https://docs.yaxi.tech/diagnostics.html>): per call the bank, the connection, the time and its own id, for up to
  seven years; traces with tenant name, key id, ticket id and a masked address for 90 days; all of it in Germany.
- Limits of recurring access (<https://docs.yaxi.tech/sessions.html>): a consent lasts at most 180 days; transactions older than 90
  days always need a fresh strong authentication; banks typically allow four fetches a day without the person present.
- Austrian banks: the bank search on the website lists Erste Bank, Raiffeisen Bank, Sparkasse Oberösterreich and Sparkasse
  Niederösterreich Mitte West, all marked "Beta", all with the credentials model "redirect". Other Sparkassen were not found by that
  search.
- Licences: `routex-client` 0.9.0, `routex-refresh-client` 0.3.0, `routex-models`, `routex-settlement` are Apache-2.0 (npm registry);
  their further dependencies were looked at by name only (`@noble/*` MIT, `@peculiar/*`, `asn1js`, `jwt-decode` not checked).

## Tried (integration environment, demo banks)

- **The client runs in plain Node 24**, without a browser and without polyfills. So does the refresh client.
- **Keys are bound to an environment.** A production key is unknown to the integration environment and the other way round
  (`TicketException`, code `UNKNOWN_KEY`). The key id goes into the ticket header as the Hub shows it, with its `api-key-` prefix.
- **Search and info** take a ticket of any service. A demo bank is found by its search IBAN.
- **Accounts** returns IBAN, BIC, currency and owner name. The account's IBAN is not the IBAN the bank is found by.
- **Balances and Transactions need IBAN and currency** of an account exactly as Accounts returned them; without the currency, or with
  another IBAN, the answer is `NotFoundException`.
- **Balances**: one entry per account with a list of balances; the demo gives `Booked` and `Available`, each with amount (string),
  currency, `creditLimitIncluded` and a timestamp of the request. There is no balance "as of a statement".
- **Transactions**, 120 days back: 68 entries. Every entry carried `entryReference`, booking date, value date, status, amount,
  creditor, debtor, remittance text and bank transaction codes; about four in five an end-to-end id and a purpose code; about one in
  five a mandate and a creditor id. `accountServicerReference` was never there.
  - The amount is a decimal string with a sign, negative for money leaving the account.
  - All entries were `Booked`. The library's type also knows `Pending`, `Invoiced`, `Paid` and `Canceled`.
  - `entryReference` was unique, and a second fetch returned the same references. Its form (`v1:<date>:<token>`) suggests that YAXI
    makes it, not the bank.
  - No two entries were identical in date, amount, parties and text; the demo data cannot show how such rows would be told apart.
- **Strong authentication in an app**: a confirmation dialog that names a polling delay of one second; confirming before the step is
  done returns the same dialog, afterwards the result. The same ticket is used through the whole flow.
- **Redirect**: with a return address set before the call, the service answers with a redirect to `bankconnection.eu`, which sends
  the browser on (HTTP 303) to the return address. `http://127.0.0.1:3940/bank/return` was accepted, and no query parameter was
  added to it. Until the redirect page was called, confirming returned a pollable dialog; afterwards the result.
- **Fetching without the person**: an interactive call with `recurringConsents: true` returns "connection data" (an opaque text of
  about 150 bytes). The refresh client fetched transactions with it six times in a row; every answer carried new connection data.
  Its result is plain data, not a signed JWT. A fetch 120 days back was refused with `InterruptErrorException` ("not possible
  without user interaction"), as documented. Connection data was also returned without the flag.
- **Delta**: a range `{ reference: <entryReference> }` returned the entries from that reference on (34 of the 68 for the reference
  in the middle; whether the named entry itself is included was not looked at).

## Not tried, not known

- Any real bank. In particular the Austrian "Beta" connections, a business account (George Business), which data such a bank
  delivers, and whether its references are stable.
- The redirect at a real bank, and a return address that is a private host name instead of `127.0.0.1`.
- The limit of four fetches a day (the demo allowed six), the end of a consent after 180 days, `Unauthorized` and `AccessExceeded`.
- Pending entries, batches, reversals, foreign currency.
- The webhook (a self-hosted server is usually not reachable from outside).
- Whether a bank search counts as a service call. Two were sent to the production environment while finding out why a key was
  unknown.
- The claim that no licence is needed for the operator of a MARIE installation.

## The trial with a real account (begun 2026-12-04; the second day is open)

[0040-yaxi-trial.mjs](0040-yaxi-trial.mjs) is the trial that
[ADR-0032](../adr/0032-optional-fetch-of-bank-transactions-through-yaxi.md), section 0, asks for. The account holder runs it in
their own terminal with a production key and confirms at the bank; set-up and options are in the head of the file.

- It searches the bank, stops when the bank is not a redirect bank, reads the accounts, the transactions of the last days (30 by
  default, 89 at most) and the balances: three service calls, each with a one-time consent, no recurring consent, no connection
  data kept.
- It prints structure, counts and shares only (of an IBAN the last four characters). With `--state-dir` it keeps hashes of the
  booked entries and of their references per run and tells on a later day whether the same entries still carry the same references.
  With `--camt` it reads camt.053 files with MARIE's parser and compares the booking days they cover: amounts, counterparty,
  remittance text, end-to-end id, and whether the file's bank reference appears anywhere in the fetched entry.
- Tried against the demo redirect bank of the integration environment, with a camt file made up from the demo entries. There every
  one of the three calls needed its own redirect; a real bank may ask as often.
- Not tried: a selection or input dialog.

First run by the owner (2026-12-04, production key, one-time consents):

- The owner's Sparkasse is reached through the connection "Erste Bank" (Austria, label `beta`, redirect only); the bank's page is
  on `login.sparkasse.at`. The search for "Erste Bank" also returned two German banks, so the connection id had to be named.
- Accounts: redirect, a wait, then the result. Several accounts came back, the business account of the camt file among them;
  an account carries IBAN and currency only (no owner name, no type).
- Transactions: the bank's page opened a second time and the call ended with `CanceledException`, which carries no reason. Whether
  the bank refused a second consent, the page timed out or the step was left is not known. No transaction of a real account has
  been seen yet.
- After that the script was changed: it reads the camt file before anything goes to the bank, says after how many seconds and at
  which step a call failed (with the trace id for YAXI's support), and with `--recurring` asks the bank once for a recurring
  consent and makes the two further calls with its connection data, as a server would under ADR-0032. Tried against the demo bank
  only, where the two further calls then needed no step.

Second run by the owner (2026-12-04, production key, `--recurring`, the last 30 days, one camt.053 file of one booking day):

- **One confirmation was enough.** Accounts with a recurring consent: redirect, about half a minute of waiting, result, and
  connection data. Transactions and balances then ran with the connection data without any step, in one or two seconds each. So
  the failed call of the first run belongs to the one-time consents, not to the bank in general.
- With the recurring consent an account carries more: BIC, name, display name, owner name and type beside IBAN and currency.
- **Transactions.** Every entry carried booking date, value date, amount, status, remittance text and `entryReference`. All were
  `Booked`. The counterparty came with name and IBAN for about seven in ten entries; the account holder's own side is left out
  (`creditor` on about nine in ten, `debtor` on about one in ten). Mandate and creditor id on a bit under half, an end-to-end id
  on about half. No bank transaction codes and no purpose code, which the demo bank had on every entry.
  `accountServicerReference` was never there. No batch, no reversal, no foreign currency in the period.
- **`entryReference` is not YAXI's own format here** (the demo had `v1:<date>:<token>`): twelve digits, letters and a dash. It
  was unique. Whether it stays the same on another day is the open point; the hashes of this run are kept for that.
- **Against the camt.053 file** (two entries, so a hint and no measure): the same amounts on the same day; value date,
  counterparty name and IBAN and end-to-end id equal; the remittance text equal for one and equal only without spaces and
  punctuation for the other; and the file's bank reference (`AcctSvcrRef`) was found inside the fetched entry for both. In which
  field, and whether as the whole value, the script did not say then; it does now.
- **Balances**: two balances, both of the type `Booked`.

What this means for the draft of ADR-0032, if the second day confirms it:

- Its context says a fetched entry has no bank reference. At this bank it seems to have one. Then the same movement could be
  recognised across file and fetch by the bank reference, and "one source per booking day" (section 4) would be a choice, not
  a need.
- MARIE's key hashes the remittance text, and that text differs between the two sources in spaces or punctuation. A shared key
  would have to leave the text out or squash it; the key of ADR-0020 would not do it as it is.
- Three in ten entries without a counterparty are a matter for the matching suggestions; how the same entries look in a camt
  file is not known (the two compared entries had what the file had).
- Still open from section 0: the references on another day, pending entries (none seen), the privacy policy, the licences of the
  indirect dependencies.

## Read for ADR-0032 (2026-12-04)

- **Privacy policy** (<https://yaxi.tech/privacy>, effective 2026-11-14,
  read through a fetch tool, not word by word): it covers the website
  (browser data for 90 days), the account portal (name, email) and
  contact requests, names YAXI as controller for these, says all customer
  data is stored in Germany and names three helpers for sign-in, support
  and email. It does not mention bank accounts, transactions, credentials
  or connection data, no role as processor and no data processing
  agreement. That YAXI never sees or stores bank data, and that the
  service keeps no state, stands on the home page only. No registration
  with a supervisor is named on the pages read; the home page says YAXI
  is infrastructure and uses certificates of DaoPay GmbH for some banks.
- **Licences:** `routex-client` 0.9.0 and `routex-refresh-client` 0.3.0
  bring 26 further packages; all 28 name a licence on the allow list of
  `scripts/check-licenses.mjs` (MIT, Apache-2.0, BSD-3-Clause, 0BSD).
  Read from the package files of an installation outside the workspace;
  the check itself runs over them once a workspace package depends on
  them.

## Built: interface and adapter (ADR-0032, slice 1, 2026-12-04)

`BankConnection` in `@marie/bank` (types only) and the package
`@marie/bank-yaxi`; the setting `MARIE_BANK_FETCH` is read, nothing uses
it yet. Tried by hand with `packages/bank-yaxi/scripts/demo.mjs` against
the demo redirect bank: search, connect through the redirect, 30 days of
transactions, balance. Known limits:

- The result token writes the status "Booked"; the library's types say
  "BOOKED". The first hand run counted every entry as not booked; the
  mapping takes both spellings now. Other values of the token may differ
  from the types in the same way.
- Every currency is read with two decimals.
- `bankReference` stays empty and `entryReference` travels beside the
  entry, until the second day of the trial.
- A fetch always uses the ordinary client with the stored connection
  data. Whether a scheduled fetch must use `routex-refresh-client`, so
  that the bank does not count it as a call with the person present, is
  open (slice 4).
- A result token without `exp` is accepted; the `to` of a date range and
  the details of a batch entry follow the types and were not seen.
- The wrapper around the library (`api.ts`) has no test in the suite; the
  hand run is its only check. Not run against the real bank.
- The connect flow lives in the memory of the process for at most 15
  minutes.

## Built: connecting a bank account (ADR-0032, slice 2, 2026-12-04)

Migration 0048 (`bank_connection`, the connection data sealed like the
mail password and part of `pnpm secrets:reseal`), the commands
`bank_connection.search_banks`, `start`, `continue`, `end` and `list`,
the adapter composed by the server when `MARIE_BANK_FETCH=yaxi`, and on
the bank page "Bank verbinden", "Verbindung beenden" and the return page
`/bank/connection/return`. Tried by hand once: a temporary browser test
with the real adapter against the demo redirect bank (search, redirect to
the bank and back, connected, the active state on the page). Known
limits:

- Search, start, continue and end are for people only; the search too,
  because every search is a call on the operator's account.
- A call to the provider runs inside the transaction of its command,
  through the gate of `external-calls.ts` with a deadline of 45 s (the
  executor opens the transaction before the handler). ADR-0032 section 1
  asks for calls outside transactions; the fetch of slice 3 has to solve
  that for calls that are not started by a person.
- A started connection lives in the memory of the server for 15 minutes
  and belongs to the person who started it. The name of the bank comes
  from the last search; after a restart in between it is the bank's id.
- Nothing sets `needs_person` yet, and nothing fetches.
- The connection panel shows for the selected account; a failed read of
  the connections hides it without a word.
- Not looked at: the English texts, the return page after the session
  ended at the bank, a bank that answers "waiting" for long, the real
  bank.

## The references on a second run (2026-12-05, shortly after midnight)

The owner ran the trial again, some hours after the first run and with a
new consent and connection: every booked entry of the first run was there
again with the same `entryReference` (all of them), none was missing.
No new entry had been booked in between, and the script, which counts in
UTC, called it the same day. So: the reference does not depend on the
consent or the session; whether it stays when new entries arrive is seen
with the first fetches of real use, where a moved reference shows as the
warning `possible_duplicate`. The owner decided to build on it. The
comparison with a camt.053 file of several entries is still open.

## Built: fetching and storing (ADR-0032, slice 3, 2026-12-05)

Migration 0049 (statement format `fetched`, `entry_reference` on a
transaction, the last fetch on the connection), the command
`bank_connection.fetch`, the rule of section 4 in the file import
(`coveredByFetch`), and on the bank page "Jetzt abrufen", the last fetch,
the statement "Abruf von der Bank". Tried by hand once in a browser with
the real adapter against the demo bank: connect, a fetch that stored the
entries of three weeks, a second fetch that knew the overlap and stored
nothing. Known limits:

- The key is a hash over account and `entryReference`; an entry without
  one gets a key over its content with the remittance reduced to letters
  and digits.
- The call to the provider runs inside the transaction of the command,
  through the gate, as in slice 2. Once the provider has answered the
  command does not fail any more: the newest connection data is stored
  and the outcome is in the output. If storing that record itself fails,
  rotated connection data is lost.
- A fetch asks from five days before the newest booking date fetched and
  at most 89 days back; a longer pause leaves a gap that nothing reports
  (ADR section 4 names the way out: end, import files, connect again).
- The balance warning takes the closing balance of the newest statement
  that has one, plus everything stored after its last day; with daily
  files and a fetch on the same day it can be wrong by that day's
  entries. It is a warning and refuses nothing.
- Days are counted in UTC on the server and in local time in the
  dialog: a connection made between local and UTC midnight proposes a
  first day the server calls tomorrow, and its first fetch says "nothing
  new".
- Discarding the newest fetched statement moves the newest booking date
  back, so the next fetch brings those days again.
- The CSV preview does not show `coveredByFetch`; the stored JSON of a
  fetch is not offered for download; nothing renews a connection in the
  state `needs_person` except ending and connecting again.
- Not tried: the real bank, an agent calling the fetch, a failed store.

## Built: the schedule and renewal (ADR-0032, slice 4, 2026-12-05)

Fetches go through `routex-refresh-client` 0.3.0 now (connecting stays
on `routex-client`), a job of the server fetches each active connection
about every twelve hours, `bank_connection.renew` renews a connection
without ending it, and `docs/DEPLOYMENT.md` has the operator's section.
Read in YAXI's documentation and in the library's types on 2026-12-05:
the refresh clients are the way for calls from a backend without the
person; the ordinary client counts as interactive access; the bank's
limit (typically four a day) applies to calls without the person; a
client can say that the user is in session, and YAXI then forwards an IP
address to the bank. Tried by hand: `packages/bank-yaxi/scripts/demo.mjs`
against the demo bank, transactions and balance through the refresh
client with and without the person. Known limits:

- With a person the adapter says "on this connection": the address YAXI
  forwards to the bank is the server's, not the one of the person's
  browser.
- The refresh client returns plain data without a signed token, so
  nothing is verified beyond the TLS connection to YAXI.
- The job finds the active connections of all organizations through the
  function `bank_connection_schedule()` (migration 0050), which the
  application role may run; it returns ids, the first day and the last
  fetch, nothing secret.
- Two fetches of one connection are kept apart by a lock in the process;
  it is released a moment before the commit, and it does not hold across
  two server processes.
- After `limit_reached` the job waits for the next UTC day; after other
  failures one hour. Twelve hours means two fetches a day without the
  person; a person's or an agent's fetch moves the next scheduled one.
- The call to the provider still runs inside the transaction of the
  command (ADR-0032 section 1 says outside). The gate caps it at three
  calls of 45 s at once, shared with mail and the company fetch.
- Not tried: the renewal against a bank (tests and a fake only), the job
  in a running server over days, the real bank.

## Built: the key on a settings page (2026-12-05)

The owner found a key in the server's environment impractical; ADR-0032
section 1 was amended the same day. The key of the organization's own
YAXI account is entered under settings, "Bankabruf"
(`bank_fetch_key.get`, `.set`, `.remove`; people only), stored sealed
(migration 0051, part of `pnpm secrets:reseal`), and the provider is
built per organization inside each command. `MARIE_BANK_FETCH`,
`MARIE_YAXI_KEY_ID` and `MARIE_YAXI_SECRET` are gone (a start with them
set prints a warning with their names); `MARIE_YAXI_ENVIRONMENT` stays.

- Saving makes one search for banks to check the key. Tried by hand
  against the integration environment: the right key found banks; a
  wrong secret and an unknown key id both failed with a ticket error.
- Removing the key keeps the connections; their fetch is refused with
  `bank_fetch_off` and `bank_connection_schedule()` leaves the
  organization out.
- Built adapters are kept in memory by key id and a hash of the secret
  (at most 50), because a connect flow lives in its adapter; a refused
  key also takes a place there until it is pushed out.
- The check call runs inside the command's transaction, like the other
  provider calls.
- Not tried: the settings page through a browser against the demo bank
  (the e2e test uses a fake provider), and on a phone.

## What it would mean for MARIE

Nothing of this is decided or built.

- **A third source beside the two file formats**, not a `ParsedStatement`: there is no statement, no period and no opening or
  closing balance, so the balance check and the gap warning of ADR-0020 have nothing to work on. A comparison of the booked balance
  with the sum of what MARIE holds would be a new, weaker check.
- **The key of a transaction** (ADR-0020: the bank's reference where there is one) would be `entryReference`, as long as real banks
  keep it stable. Only `Booked` entries would be taken, as today.
- **Per installation one API key** (id and secret) from the operator's own YAXI account: a setting of the installation like the
  extraction provider, and a contract between each operator and YAXI. MARIE would ship no key.
- **Per bank account**: the connection id, the account's IBAN and currency as the bank states them, and the newest connection data,
  sealed like the mail secrets and replaced after every call.
- **Where the interactive step runs.** With a redirect bank no credentials pass through MARIE, and because the library runs in
  Node, the server could run the whole flow and hand the browser only the redirect. For a bank with user id and password the YAXI
  documentation says credentials must never reach the backend
  (<https://docs.yaxi.tech/credentials.html>); such banks would need the library in the browser, or would be left out.
- **Rhythm**: a fetch every few hours by the server from the last known reference; a person renews the consent at the latest every
  180 days; history older than 90 days only with the person present (or by file import).
- **Against ADR-0031, point 4**: every installation would hold its own account and key with YAXI, and MARIE would be no contract
  party; the terms read here do not exclude business use (they say nothing about it either way). Its consequence "bank data keeps
  flowing from the bank to the user's server only" would no longer hold for an installation that turns this on. Taking it up needs
  an ADR of its own, and the file import stays the way that depends on nobody.
- **Tests**: the demo banks need a key and the network, so the suites would use a fake client; the script here is the only thing
  that talks to YAXI.
