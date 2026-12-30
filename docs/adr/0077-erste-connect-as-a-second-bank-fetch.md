# ADR-0077: Erste Connect as a second provider of the bank fetch

- Status: Accepted and built (2026-12-26), tried with the sandbox, not with a
  real account
- Decided by: the project owner asked for the connection to be built and
  tested, for every kind of account if that is possible (2026-12-26). The
  rest is MARIE's choice.
- Related: [ADR-0031](0031-no-ebics-file-import-is-the-bank-connection.md)
  (named the product, price and access unknown),
  [ADR-0032](0032-optional-fetch-of-bank-transactions-through-yaxi.md) (the
  bank fetch; all its rules hold unless this ADR says otherwise),
  [ADR-0076](0076-transfers-between-own-accounts.md) (savings accounts).

## Context

Erste Connect is an API of Erste Group Bank for its business customers. The
bank answered the owner's inquiry in December 2026: EUR 15 per month and
account, the sandbox is free, support through EAHSupport@erstegroup.com.
[mail of the bank; the product sheet is of 2020-03 and names no price and no
kinds of accounts]

Read on the developer portal on 2026-12-26 (pages rendered in a browser):

- For business customers only: "This product is exclusively for corporate
  accounts", private accounts are not reachable. It needs a contract and a
  client certificate (WAC) that the portal generates free of charge, valid a
  year. <https://developers.erstegroup.com/support/faq/bank.egb>
- The catalogue speaks of "current accounts"; **savings accounts are named
  nowhere**, neither as included nor as excluded.
  <https://developers.erstegroup.com/docs/apis/bank.egb>
- Every call uses the client certificate (mutual TLS), a `web-api-key` and a
  bearer token of one hour. The token belongs to a **wallet** that the
  application creates once (`walletId`, `walletSecret`); the wallet holds the
  accounts of all banks and people added to it.
  <https://developers.erstegroup.com/docs/tutorial/egb-tutorial-creating-wallet>,
  <https://developers.erstegroup.com/docs/tutorial/egb-tutorial-getting-access-token>
- Accounts are added with `POST /v1/banks` and the code of a bank (`EBOE` for
  Erste Bank and Sparkassen in Austria). The answer is a login address;
  afterwards "a success page will be shown": **no return to the application
  is described.** `POST /v1/reconnect` renews a consent. At most 10 accounts
  may be added in 30 days.
  <https://developers.erstegroup.com/docs/tutorial/egb-tutorial-adding-bank>
- Accounts, balances and transactions follow the Berlin Group standard
  (NextGenPSD2). `GET /v1/identities` says per person whether the bank's
  token is valid and when the consent is estimated to end. Banks of the group
  answer directly, with the newest data they have.
  <https://developers.erstegroup.com/docs/apis/bank.egb/bank.egb.v1%2Faisp>
- Without the header `PSU-IP-Address` a call counts as one without the
  person, usually four a day.
  <https://developers.erstegroup.com/docs/tutorial/egb-tutorial-aisp>
- Sandbox and production have different credentials, certificates and
  addresses. The sandbox's accounts are "predefined and static".
  <https://developers.erstegroup.com/docs/tutorial/egb-tutorial-production>

Compared with YAXI: no third party between bank and server, a contract with
the own bank; against that a monthly price per account and one banking group.

## Decision

### 1. Beside YAXI, not instead of it

An organization may enter the key of YAXI, the credentials of Erste Connect,
or both. Each bank account has one connection as before, and the connection
names its provider. The search for a bank asks every provider that is set up
and says which one a hit belongs to. All rules of ADR-0032 hold for both: one
source per booking day, two scheduled fetches a day, a fetch is a statement,
the balance is a warning, people connect and agents only fetch.

### 2. The credentials

- Environment (sandbox or production), client id, client secret, API key,
  certificate and private key (PEM). A person enters them on the page
  "Bankabruf". They are sealed together as one value, like the key of YAXI;
  no command returns them and no log names them. The end of the certificate
  is stored in clear, so that the page can warn from 30 days before.
- The environment belongs to the credentials, not to the installation. The
  sandbox is marked on the page; its accounts have invented IBANs, so its
  data reaches a bank account of MARIE only if a person gives that account
  such an IBAN.
- Saving creates the wallet and asks for a token. If either fails nothing is
  stored. Entering credentials again with the same client id and environment
  keeps the wallet (a new certificate must not lose the accounts).
- MARIE calls the account information and wallet APIs only. It has no code
  for the payment APIs, and the page advises to leave them out of the
  application.

### 3. Connecting without a way back

The step `redirect` says whether the person comes back by themselves. For
Erste Connect they do not: the web app opens the bank in a new tab and
shows the return page in its own, which asks the server until the account
is there or the time of the flow is over.

The adapter finds out by comparing the wallet's identities with those before
the start. An account that is in the wallet already with a valid consent (a
second account of the same person) is connected at once, without the bank.
The end of the consent comes from the bank where it states one, else the 180
days of ADR-0032.

### 4. Which accounts

MARIE has no list of allowed kinds of accounts: what the bank puts into the
wallet can be connected when a bank account of MARIE has its IBAN. A savings
account therefore works **if the bank delivers it**, which only the bank or a
real consent can say. If it does not, connecting ends with "account not
found", and ADR-0076 books the transfers from the business account's side.

### 5. The person's address

A fetch by a person, and adding an account, tell the bank the IPv4 address
the person's request came from, because the bank asks for it. A fetch by an
agent or the schedule sends none. An address that is not IPv4 is left out;
adding an account then sends 127.0.0.1, as the bank's tutorial does, because
the header is mandatory there.

## Consequences

- One more package (`@marie/bank-erste`), without a new dependency: Node's
  own HTTPS client does the mutual TLS.
- One more set of secrets per organization, part of backups and of the
  re-sealing after a change of `MARIE_SECRET_KEY`.
- The certificate ends after a year; a person enters the new one.
- Removing the credentials loses the wallet. The connections stay, and after
  new credentials each account is renewed at the bank once.
- The sandbox gives no `entryReference`, and whether `transactionId` is stable
  at the real bank is not known, so an entry is recognised by its content; the notice about possible duplicates of
  ADR-0032 is the safety net.

## Alternatives considered

- **Stay with YAXI:** works and is free. Stays the default; Erste Connect is
  for those who want no third party.
- **One provider per organization:** simpler, but a person with accounts at
  two banking groups needs both.
- **Loading camt.053 through the API:** the description allows XML, but
  whether the Austrian bank delivers it is not stated.

## As built (2026-12-26)

Migration 0125. Adapter and probe `packages/bank-erste`, commands
`bank_erste_connect.get | set | remove`, `provider` on
`bank_connection.search_banks | start`, `providers` on
`bank_connection.list`, `personReturns` on a step of connecting, the section
"Erste Connect" on the page "Bankabruf". One error code per reason why
credentials are refused, so that the page says it in the person's language.
Since 2026-12-30 the check of the credentials makes one call that carries the
API key (`GET /v1/identities`), because the wallet and the token are asked for
without it. Only a refusal (`KEY_*`, or a 401 or 403 without a code) counts;
any other answer lets the credentials pass, since the documentation does not
say how a wallet without a bank answers. Not tried against the sandbox.

Tested against a pretend bank that answers as the documentation says
(`packages/server/src/erste-connect-flow.db.test.ts`: credentials, two
accounts of one sign-in, fetch, end of the consent, renewal, removal) and
against a local TLS server for the client certificate. With the sandbox of
the bank on 2026-12-26: credentials, connecting an account the wallet already
held, two fetches and the balance, through the commands too. It corrected one
thing (no API key on the wallet and token calls). The login page of the bank
and production were not tried; what was found and what is open stands in
[the notes](../spikes/0047-erste-connect-notes.md).
`MARIE_ERSTE_PROBE_DIR=<directory> pnpm erste:probe` repeats it and prints
structure only.

Limits:

- A started connection lives in the memory of the server for 15 minutes; a
  restart ends it.
- A failed search does not say which provider failed.
- An invalid `MARIE_YAXI_ENVIRONMENT` switches both providers off.
- The way to the bank in a new tab was tested in component tests, not in a
  real browser.
- Nothing warns outside the page "Bankabruf" that the certificate ends; the
  fetch then fails with `credentials_refused`.
