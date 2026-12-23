# MARIE – Vision

> **M**oney · **A**ccounting · **R**eceipts · **I**nvoices · **E**stimates

Status: written in the planning phase. What is built since then is in the
[roadmap](ROADMAP.md).

## What MARIE is

MARIE is a modern, open-source bookkeeping app for freelancers and sole
proprietors who do not (yet) need double-entry bookkeeping. It covers the whole
path of a piece of work in one tool:

```
Estimate → Invoice → Receipt → Accounting → Money
   E          I         R          A          M
```

Read backwards, MARIE spells **EIRAM**, which is exactly this workflow. The name
is the product map: every screen, every MCP tool and every document in this
repository belongs to one of the five stages.

| Stage | What happens | Outcome for the user |
|---|---|---|
| **E**stimate | Write a quote, send it, get it accepted | "I know what I will earn" |
| **I**nvoice | Turn the quote into a legally correct invoice | "I asked for my money" |
| **R**eceipt | Payments come in, supplier documents come in | "Every euro has a piece of paper" |
| **A**ccounting | Receipts and payments become categorised entries | "My books are done" |
| **M**oney | Profit, VAT return, tax forms, cash outlook | "I know what is mine and what belongs to the tax office" |

## Who it is for

- **Primary:** sole proprietors and freelancers using cash-basis accounting
  (Austria: Einnahmen-Ausgaben-Rechnung), with or without VAT liability.
- **First real user:** the project owner himself, a photographer in Austria,
  sole proprietor, currently on sevdesk. If MARIE cannot replace sevdesk for this person, the MVP is not done.
- **Secondary:** their tax advisor (read access, exports) and their AI agents
  (full operation through MCP).
- **Not the target (for now):** companies obliged to keep double-entry books,
  payroll, inventory, multi-entity groups.

Countries: Austria first, then Germany and Switzerland, then the rest of
Europe. Everything country-specific lives in replaceable country modules (see
[ARCHITECTURE.md](ARCHITECTURE.md)).

## Principles

1. **Usability and flexibility before feature count.** A small number of
   features that feel finished beats a long list.
2. **Fast and keyboard-first.** Every frequent action is reachable without a
   mouse; a command palette is a first-class entry point. The UI never waits
   for the server where it can avoid it.
3. **Few, clean concepts.** One document model for estimates and invoices, one
   entry model for all bookings, one pipeline for all incoming documents. A
   special case needs a strong reason.
4. **The country is a plug-in.** The core knows nothing about Austrian tax law.
   Rates, forms, invoice rules, retention periods, e-invoice formats and
   language come from a country module.
5. **Agents are users, not an afterthought.** The MCP server and the UI call
   the same domain commands. Whatever a human can do, an agent can do with the
   right permission, and everything an agent does is logged, confirmable and
   reversible.
6. **Receipt recognition is measured, not claimed.** "Best on the market" is a
   number on a benchmark we publish (see [AI.md](AI.md)).
7. **Your data is yours.** Self-hostable, open formats in and out, a complete
   export at any time, AI provider chosen by the user (local or cloud) with
   the privacy consequences stated plainly.
8. **Correct by construction where the law is strict.** Issued invoices and
   posted entries are immutable; corrections are new records. This is a
   design property, not a setting.
9. **Not a tax advisor.** MARIE prepares and explains; it does not give tax
   advice, and says so where it matters.

## Tone and personality

Bookkeeping should feel lighter without becoming unserious.

- **Voice:** a competent friend who happens to like numbers. Short sentences,
  no jargon without explanation, never patronising. German (Austria) is the
  launch language, informal "du".
- **Microcopy:** celebrates real progress ("Quarter closed. Nothing left to
  do."), stays calm when something is wrong, and always says what to do next.
- **Gentle gamification:** an "inbox zero" state for receipts, a streak for
  weeks with nothing unbooked, a visible progress ring towards "period ready
  for the VAT return". No points, no leaderboards, no confetti on legal
  documents.
- **Hard limit:** humour never appears on anything sent to customers or
  authorities (invoices, exports, forms), and never in error states that
  involve money or deadlines.

## Brand idea

- **Name:** MARIE, a person's name rather than a product category. It should
  feel like a colleague who does the books.
- **EIRAM** is the workflow and can be used as navigation order, onboarding
  storyline and documentation structure.
- **Promise:** "From quote to tax office, in one flow."

## What success looks like

- The first user moves from sevdesk to MARIE and stays for a full tax year,
  including the VAT returns and the annual income statement.
- An AI agent can do a month of bookkeeping through MCP with the human only
  confirming, and the audit log explains every step.
- The published receipt benchmark shows MARIE's pipeline at or above the
  commercial tools we compare against, on real Austrian documents.
- A second country module (Germany) can be added without changing core code.

## Decisions already taken

| Decision | Choice | Record |
|---|---|---|
| App form | Server-based web app | [ADR-0001](adr/0001-web-app-client-server.md) |
| Operation | Self-hosting first, hosted later, multi-tenant-ready from day one | [ADR-0002](adr/0002-self-hosting-first-tenant-ready.md) |
| Licence | EUPL-1.2 | [ADR-0003](adr/0003-license-eupl-1-2.md) |
| Platforms | Desktop browser and mobile PWA in the MVP; native apps after | [ADR-0004](adr/0004-target-platforms.md) |
| VAT scope (MVP) | Small-business exemption and standard VAT, including switching | [ADR-0005](adr/0005-vat-scope-mvp.md) |
| Bank connection | camt.053/CSV file import; no EBICS | [ADR-0006](adr/0006-bank-connection-ebics.md), [ADR-0031](adr/0031-no-ebics-file-import-is-the-bank-connection.md) |
| AI default | None; the user chooses local or cloud during setup | [ADR-0007](adr/0007-ai-provider-no-default.md) |

Everything still open is listed in [OPEN_QUESTIONS.md](OPEN_QUESTIONS.md).
