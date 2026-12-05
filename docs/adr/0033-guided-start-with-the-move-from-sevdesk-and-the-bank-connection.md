# ADR-0033: A guided start: the move from sevdesk first, then the bank connection

- Status: Accepted (not built yet)
- Date: 2026-12-05
- Decided by: project owner (2026-12-05)

Adds to [ADR-0024](0024-import-in-the-web-app.md) (the import in the web
app) and to
[ADR-0032](0032-optional-fetch-of-bank-transactions-through-yaxi.md) (the
bank fetch). It changes where a person meets them, not what they do.

## Context

The owner asked how a new user starts, and what was found on 2026-12-05
(read from the code, nothing was run with real data):

- The first run is: account, authenticator, recovery codes, sign-in,
  organization (VAT scheme, start date, chart of accounts;
  `packages/web/src/features/auth/Setup.tsx`,
  `features/start/OrganizationStart.tsx`). Then the overview. Nothing
  offers the move from sevdesk.
- The import is reachable only through settings (`/settings/import`,
  `features/import/`), as is "take over from the old system" on the
  company page.
- The import's bank step maps each account of the old system to a MARIE
  bank account (name, IBAN, seam date), the cash box or nothing; the bank
  accounts are created by the import.
- A bank connection starts on the bank page per bank account and needs
  the YAXI key entered under settings first. After the person confirmed
  at the bank, the connection is bound to the MARIE account with the same
  IBAN and currency (ADR-0032, section 2). The import does not lead there.
- The proposal for "fetch from" is the day after the newest imported
  statement, else today (`proposeFetchFrom` in
  `features/bank/connectionModel.ts`); it does not know the seam date of
  the import. A fetch stores nothing before the seam date.
- The import refuses a run when tax profiles do not cover every imported
  year (`import_tax_profile_missing`), and the first run asks for the
  start date before anyone has seen the export.
- The import screens and the fetch of the export were never used with a
  real export.

## Decision

### 1. Every new organization is asked where its data comes from

- After the first sign-in the person is always asked: "move from sevdesk"
  or "start new". The question cannot be missed and can be answered later.
- "Move from sevdesk" leads into the import of ADR-0024 (token, fetch of
  the export, the mapping steps, the run). Nothing of the import itself
  changes.
- The question comes before the start date. With "start new" the first
  run asks for the VAT scheme and the start date as today. With "move
  from sevdesk" the start date is not asked for: it is proposed from the
  export and shown in the import, where the person can change it (the
  owner's decision of 2026-12-05). The first slice checks that the export
  carries what the proposal needs and how `tax_profile.set` and the
  import's check fit together; if the export cannot carry it, the date
  is asked for before the import, and this section is amended.
- A person who chooses the move is never refused later for a start date
  the first run made them pick.

### 2. A set-up list on the overview

- The overview shows a list "Einrichtung" with the state of: company
  data, import (only after "move from sevdesk"), bank account, bank
  fetch, mail. Each item links to its page.
- The list stays until every item is done or the person dismisses it.
  Who skipped the first question finds the move there.
- The states are read from what exists (a company record, a completed
  import run, a bank account, a key, a connection, mail settings); no
  new state of its own beyond "dismissed" and the answer to the first
  question.

### 3. From the import to the bank connection

- The last step of the import (after the run) lists the imported bank
  accounts with their IBAN, each with "connect to the bank".
- Without a YAXI key the step says so and leads to the page "Bankabruf"
  and back.
- With a key it opens the connect dialog of ADR-0032. The binding stays
  by IBAN, as built.
- "Fetch from" proposes the seam date of the account. Where that lies
  more than 90 days back, the dialog says that the days before can come
  as files only (ADR-0032, section 4).
- Connecting stays optional and a person's step; the import never calls
  the bank provider.

### 4. The same way for "start new"

- The set-up list leads to "add a bank account" (name, IBAN) and then
  offers the same connection.

### 5. Order of work

1. The first question and the set-up list (sections 1 and 2); first the
   check whether the start date can be proposed from the export.
2. The import's last step and the proposal for "fetch from" (section 3).
3. The path for "start new" (section 4).

The first real import of the owner runs after these are built (the
owner's decision of 2026-12-05), not before.

## Consequences

- The guided start puts a path first that no real export has passed.
  Until the owner's real run, what the screens say about a real export
  is unproven.
- The first run gets one more decision; a person who only wants to try
  MARIE answers "start new" and loses nothing.
- The overview gains a block that most people see for a few days only.
- The seam date becomes visible to the person a second time (import,
  then connect dialog), which is wanted: it is the line between the old
  system, files and the fetch.

## Alternatives considered

- **Leave the import in settings and document it:** nothing to build,
  but a person who moves has to know that it exists; the owner wants it
  offered always.
- **Connect the bank inside the import run:** one flow, but the run is a
  background job and the connection ends in the person's online banking;
  a failed or cancelled confirmation would have to leave the run intact.
  A step after the run keeps both simple.
- **Create bank accounts from the bank's answer (IBAN from YAXI):** no
  typing of the IBAN, but with the move the accounts come from the old
  system with their seam date; the bank's list would be a second source
  for the same accounts.
