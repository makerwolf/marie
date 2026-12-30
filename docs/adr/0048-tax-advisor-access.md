# ADR-0048: Tax advisor access

- Status: Accepted (2026-12-10); slices 1 to 3 built (2026-12-11)
- Decided by: the owner in an interview with the main session (2026-12-10)
- Date: 2026-12-10

Builds on [ADR-0002](0002-self-hosting-first-tenant-ready.md) (a person can belong
to several organizations), [ADR-0010](0010-immutability-and-audit-log.md)
(who did what is recorded), [ADR-0011](0011-one-command-layer-for-ui-and-mcp.md) (roles
are sets of scopes over commands) and [ADR-0012](0012-mcp-server-transport-and-auth.md)
(agents and approvals). The terms are in [CONTEXT.md](../../CONTEXT.md),
section "Organization".

## Context

A self-employed person works with a tax advisor. The advisor needs the
figures of the books, and both sides have questions about single receipts,
invoices and entries. Many self-employed people also pay the advisor's
office to keep the books.

Before this decision:

- A membership has one of three roles: `owner`, `member`,
  `accountant_readonly`. The last one gets every scope whose commands only
  read. Nothing can add a second person to an organization.
- There are no comments on anything, no notification inside the
  application and no mail to members (mail goes to customers with
  documents only).
- The only exports of the books are the asset register and the VAT return
  file.

What is known about the advisors' programs in Austria (web research by a
subagent on 2026-12-10 from vendor pages; a sample was not checked again by
the main session, so treat every line as unverified until a test file was
accepted):

- No common live interface exists. RZL publishes file interfaces only; no
  official documentation of a BMD interface for third parties was found;
  the DATEV data service is the German one and needs a partner agreement.
- DATEV announced on 2026-05-06 that its products for Austria end (use
  until the end of 2028, wind-down until the end of 2029).
- RZL reads DATEV CSV and describes its own import interface in a public
  PDF; it asks vendors for test files first. dvo reads BMD's third-party
  format ("BuErf variabel") with a public field table. No public field
  description of the BMD NTCS booking import was found.
- Account numbers and tax keys differ per receiving program and office.
- SAF-T AT is published by the ministry for tax audits; no evidence that
  advisor programs import it.

Sources: rzlsoftware.at (`RZL_FIBU_Import_Schnittstelle.pdf`,
`RZL_Programme_DATEV_Schnittstelle.pdf`), dvo.at (handbook "BuErf Import
Fibu", 2021), the DATEV press release "DATEV-Portfolio" of 2026,
freefinance.at ("Export für Berater"), bmf.gv.at ("Standard Audit
File-Tax").

## Decision

### 1. A tax advisor is a member with a sign-in of their own

No link without a sign-in. Every person of the office has their own
membership and second factor, so the logs name people. An organization can
have several advisor members; an office is no object of its own.

### 2. Members come in by invitation

The owner names a person, an e-mail address and a role. MARIE makes a
link that works once and for seven days; it is mailed when mail is set
up, otherwise the owner copies it. The invited person sets the sign-in and
the second factor. This is the way in for every further member, not for
advisors only. A membership can carry an end date and can be withdrawn at
any time; what the person booked and posted stays.

### 3. Two advisor levels

The owner chooses the level with the invitation and can change it.

- *Reads*: everything of the organization in all years, including
  document files, the bank and private money; no change. Every file
  access is in the file access log (which only the owner reads).
- *Books*: also everything of bookkeeping: capturing, reviewing and
  booking receipts, matching bank transactions, reversals, assets and
  depreciation, opening values, preparing a VAT return and marking it as
  submitted, closing a year, the tax profile.

Neither level issues or sends invoices and estimates, changes the
organization's own data (IBAN, VAT id), the bank connection, mail
settings, members, agents, the import or the backup.

### 4. An advisor who books needs no approval

An agent needs a person's approval for a command that cannot be undone;
an advisor does not. The advisor is a person with professional
responsibility, and an approval per step would make the mandate
unworkable. Instead the owner sees a list of what the advisor did since
the owner's last visit.

Whether an advisor member may connect an agent of their own is a switch
per membership, off by default: the organization's data would go to the
office's model provider.

### 5. Inquiries

- An inquiry is asked by a member or by an advisor, about at most one
  thing (receipt, invoice, estimate, entry, bank transaction, asset, VAT
  return) or about none. An inquiry of the organization goes to all its
  advisor members, not to one of them. Every member may ask and read.
- It consists of posts (text only at first) and is open, answered or
  done. Only who asked sets it done.
- A post is never changed or removed. Posts are records: they often say
  why something was booked as it was. They are kept as long as their
  thing and are part of the handover package.
- An inquiry holds nothing up. Lists mark and filter things with an open
  inquiry; booking a receipt and preparing a VAT return say when
  inquiries of the period are open.
- Without an advisor member the button leads to the invitation.
- An agent reads inquiries with a scope of its own and writes a post only
  as a draft that a person sends (the advisor bills by time).

### 6. Notifications

A counter in the application. Mail is collected: once a day, or at once
when the person presses "notify now". A mail holds the number of new
posts and a link, never amounts, names or text. The same holds for the
owner about answers. Web push comes later and for all members, with the
same empty wording.

### 7. Figures go out as files, not through a live interface

- The handover package for a period: journal, balances, chart of
  accounts, asset register, VAT figures, open items and inquiries as CSV
  and PDF, and every document file with a list of the entries it belongs
  to. An advisor member or the owner downloads it; the download is
  logged. It is also the first form of the complete export.
- Booking files per advisor program come after it, RZL first (the
  owner's advisor is assumed to use it; to be confirmed), then BMD's
  format, which dvo reads too. A format ships only after the receiving
  program accepted a test file. The owner or the advisor maps MARIE's
  accounts and tax codes to the advisor's numbers and keys. (RZL: built 2026-12-30,
  see [ADR-0080](0080-booking-file-for-rzl-with-the-advisors-own-chart.md); the advisor uploads the chart.)
- Who wants to fetch automatically uses MARIE's own interface (HTTP and
  MCP) with read scopes.

### 8. Order

1. Invitations and the two advisor levels
2. Inquiries with the counter and mail
3. The handover package
4. Booking files (RZL, then BMD)
5. Web push

## Alternatives

- **The advisor only reads and proposes; the owner approves.** Rejected by
  the owner: paying the office to keep the books is ordinary practice,
  and the audit log already says who booked.
- **A live interface into the advisor's program.** No common one exists
  in Austria, and each would need a contract with a vendor.
- **Only program-specific booking files.** They serve an advisor who
  books in an own program, which makes two sets of books; the neutral
  package serves every advisor and the year-end work.
- **An inquiry blocks its receipt or the VAT return.** A deadline would
  then force people to close inquiries unanswered.
- **Mail with the question text.** Mail is not a safe place for amounts
  and names of customers.

## Consequences

- The role `accountant_readonly` becomes the level *reads*; a new role
  carries *books*. Its scopes are a fixed list, not derived from command
  risk, because it leaves out commands that write (invoicing, settings).
- Mail to members and a daily job are new; an installation without mail
  has the counter only.
- The books can now be changed by a person outside the business. The
  owner's list of the advisor's work replaces the approval.

## As built (slice 1, 2026-12-11)

Migration 0075, commands `member.*`, the page "Personen" and the page of
the invitation link; handbook page `docs/handbuch/personen.md`.

- The roles are `advisor_reads` (the former `accountant_readonly`) and
  `advisor_books`. *Books* holds what *reads* holds plus `ledger:write`,
  `ledger:post`, `filings:write`, `receipts:write`, `bank:write` and
  `contacts:write`. Two scopes were split off so that this list is right:
  `bank_connections:write` (the bank connection and its fetch) and
  `setup:write` (the guided start). A new scope never reaches an advisor
  by itself.
- A membership has an end date, an end and the agent switch. An ended or
  run-out membership does not exist for sign-in, sessions and agents; its
  row stays so that names in the history resolve. Ending it ends the
  person's sessions in the organization and revokes their agents.
- An existing read-only membership got the agent switch off.
- Only the hash of an invitation's token is stored. A new person sets a
  password and the second factor as in the first setup; a person with a
  sign-in signs in and joins.
- The audit log holds ids and roles of invitations and changes, no name
  and no address. Accepting an invitation is not a command and is not in
  it.

- The list of what a member did (section 4, migration 0076): the owner
  sees per member when they were last active and how many audited
  commands are new since the owner last opened that member's list;
  commands of the person's agents are in it and marked.

Limits: the list links to journal entries, receipts, invoices and
contacts only and has words for bookkeeping commands only; one
owner and no transfer; the agent switch is enforced by the server through
scopes, the web shows no state of its own for it; the mail with the link
was not sent through a real mail server; nothing was looked at by eye.

## As built (slice 2: inquiries, 2026-12-11)

Migration 0077, commands `inquiry.*`, the section "Rückfragen" on a
receipt, an issued invoice or estimate, an entry, a bank transaction, an
asset and a stored VAT return, the page "Rückfragen" with a counter in
the navigation; handbook page `docs/handbuch/rueckfragen.md`.

- The organization side is owner and member, the advisor side both
  advisor levels; both levels hold `inquiries:read` and `inquiries:write`,
  so an advisor who reads can ask and answer.
- The state is derived: done; otherwise answered when the newest sent
  post is from the other side than the asking one; otherwise open. A new
  post opens a done inquiry again. The asker or an owner sets it done.
- A database trigger keeps a sent post from being changed or removed and
  an inquiry from being deleted.
- A post by an agent is a draft of the person the agent acts for; only
  that person sees, sends or discards it.
- Without an advisor member in force the organization side cannot ask.
- A person counts as unread, and is mailed about, only what was sent
  since their membership began.
- The mail (once a day and on "Jetzt benachrichtigen", at most every ten
  minutes per side) names the organization, the number of new posts and
  the link. Section 6 said "never names": the organization's own name is
  in it, because an advisor with several clients must know where to
  look; no other name is.
- The audit log holds ids and states, never a post's text.

- The lists of receipts, invoices, estimates, entries, bank transactions
  and assets mark a thing with an inquiry that is not done and filter by
  it; booking a receipt and the VAT period page say when inquiries are
  open. Nothing is held up.

Limits: the VAT hint goes by the document date of a receipt, not by its
payment; text only; no web push; nothing was looked at by eye.

## As built (slice 3: the handover package, 2026-12-11)

`GET /api/handover-package?from=…&to=…` streams one ZIP; `handover.preview`
gives the counts and notes before; the page "Übergabepaket" (`/handover`),
handbook page `docs/handbuch/uebergabepaket.md`. No migration.

- The scope `handover:export` is held by owner, member and both advisor
  levels and never by an agent.
- A thing belongs to a period when it has a posted entry dated in it or
  its document date falls in it; drafts, rejected receipts and estimates
  do not. Open items are computed as of the end of the period.
- The lists are CSV in the conventions of the asset register export,
  with German file names for a German organization: journal, chart,
  balances, receipts, invoices, open items, VAT returns, assets, private
  money, inquiries, the list of documents, a list of all files with their
  hashes, and a README that states these rules. Documents are stored
  under `dokumente/`.
- The package is made on request and stored nowhere. It is one audit
  event (period and counts) and one file access log entry of kind
  `export` per document.
- The preview's notes (receipts not booked, draft entries, VAT periods
  without a submitted return, inquiries not done, depreciation not
  posted) inform and do not prevent the download.

Limits: section 7 said "CSV and PDF"; only the asset register is also a
PDF. Foreign-currency invoices carry no base amounts. Never made with
real books and never read by a tax advisor or a program.

## Open

- Which program the owner's advisor uses and whether the office reads a
  test file (the owner asks).
- The formats of section 7 are known from vendor pages only; no file was
  written or imported.
- Whether the handover package meets what an audit asks of a data export
  (§§ 131, 132 BAO) was not checked at the source.
