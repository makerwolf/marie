# MARIE

**M**oney · **A**ccounting · **R**eceipts · **I**nvoices · **E**stimates

[Deutsch](README.md) · **English**

Open-source bookkeeping for freelancers and sole proprietors who do not need
double-entry bookkeeping. One flow from quote to tax office:

```
Estimates → Invoices → Receipts → Accounting → Money
```

Read backwards, the initials spell the name: **MARIE**. And as MARIE comes
from Austria, the name fits twice: in colloquial Austrian German, money is
called "die Marie".

Austria first, then Germany and Switzerland, then the rest of Europe. AI
agents operate MARIE through an MCP server that uses the same commands as
the user interface.

> **Status: alpha, not ready for real bookkeeping.** Most of the first phase
> (Austria) is built and tested with dummy data. There is little experience
> with real books so far, and none over a whole tax year. Nothing here has
> been reviewed by a tax advisor. MARIE is not tax advice. Current version: see [CHANGELOG.md](CHANGELOG.md).

The handbook is German, as the first users are; the planning and technical
documents are English.

## Contents

- [Who MARIE is for](#who-marie-is-for)
- [What MARIE looks like](#what-marie-looks-like)
- [What MARIE does today](#what-marie-does-today)
- [What is missing](#what-is-missing)
- [Alpha: feedback welcome](#alpha-feedback-welcome)
- [Trying it](#trying-it)
- [Documentation](#documentation)
- [Development](#development)
- [Repository layout](#repository-layout)
- [Contributing and licence](#contributing-and-licence)

## Who MARIE is for

- Sole proprietors and freelancers in Austria with cash-basis accounting
  (Einnahmen-Ausgaben-Rechnung) and VAT by received payments
  (Istbesteuerung), the small-business scheme included.
- People who want to keep their data themselves: MARIE runs on their own
  computer or server ([DEPLOYMENT.md](docs/DEPLOYMENT.md)).
- People moving from sevdesk: the import takes closed years as booked and
  open years as ordinary years
  ([handbook: Umstieg von sevdesk](docs/handbuch/import-sevdesk.md)).
- People who work with a tax advisor: access for the advisor's office,
  inquiries and a handover package
  ([handbook: Personen](docs/handbuch/personen.md)).

Why MARIE exists and the principles it is built on: [VISION.md](docs/VISION.md).

## What MARIE looks like

All pictures show dummy data and the German interface. An invoice draft with its preview beside it:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/dark/rechnung-bearbeiten.webp">
  <img src="docs/assets/screenshots/light/rechnung-bearbeiten.webp" alt="An invoice draft with its details on the left and the preview of the document on the right" width="100%">
</picture>

<table>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/dark/beleg-pruefen.webp">
        <img src="docs/assets/screenshots/light/beleg-pruefen.webp" alt="A receipt in review: the document on the left, the values read from it on the right" width="100%">
      </picture>
      <br><b>Receipts:</b> the document beside the values read from it
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/dark/bank-vorschlag.webp">
        <img src="docs/assets/screenshots/light/bank-vorschlag.webp" alt="A bank transaction with the proposal to match it to two receipts, and the reasons" width="100%">
      </picture>
      <br><b>Bank:</b> proposals for matching, with reasons
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/dark/umsatzsteuer-zeitraum.webp">
        <img src="docs/assets/screenshots/light/umsatzsteuer-zeitraum.webp" alt="A prepared VAT period: the lines of the U 30 and the estimate of the amount payable" width="100%">
      </picture>
      <br><b>VAT:</b> the lines of the U 30 with drill-down to the booking
    </td>
    <td width="50%" valign="top">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/dark/freigabe.webp">
        <img src="docs/assets/screenshots/light/freigabe.webp" alt="An open approval: what an agent wants to do, with the entry that would be made" width="100%">
      </picture>
      <br><b>Agents:</b> approval with a preview of the entry
    </td>
  </tr>
</table>

More pictures are in the [tour](https://makerwolf.github.io/marie/rundgang) on
the website (German).

## What MARIE does today

Each item links to its page of the [handbook](docs/handbuch/README.md)
(German).

**Sales**

- [Estimates](docs/handbuch/angebote.md) and
  [invoices](docs/handbuch/rechnungen.md): drafts with a live preview,
  gapless numbers, the mandatory contents checked, PDF/A-3 with an embedded
  e-invoice (EN 16931), cancellation, refunds, reopening, a title per
  document.
- [Advance and final invoices](docs/handbuch/anzahlungs-und-schlussrechnungen.md),
  a discount on the whole document, an [items catalogue](docs/handbuch/artikel.md)
  and [contacts](docs/handbuch/kontakte.md) with a VAT id check, contact
  persons and an address for e-invoices.
- [Layouts](docs/handbuch/layouts.md) for the look of documents and
  [sending by e-mail](docs/handbuch/versand-per-e-mail.md).

**Purchases**

- [Receipts](docs/handbuch/belege.md): upload, review with the document
  beside the fields, book with a preview; expenses and income, a private
  share per line, several files per receipt, one PDF with several invoices.
- [E-invoices and extraction](docs/handbuch/e-rechnungen-und-auslesen.md):
  CII, UBL and ebInterface read without OCR, optional field proposals from a
  local model (Ollama) or, with your consent, from an external service; PDFs with text, scans and photos are also read by
  MARIE without a model (rules; for pictures with a text recognition of its own on the server).
- [Foreign currency](docs/handbuch/fremdwaehrung.md),
  [recurring receipts](docs/handbuch/wiederkehrende-belege.md) and the
  [asset register](docs/handbuch/anlagen.md) with depreciation and disposal.

**Money and accounting**

- [Bank](docs/handbuch/bank.md): statements as camt.053 or CSV, matching,
  one payment settled in several parts, charges and foreign amounts read
  from the bank's text; clear matches booked by themselves if you switch it
  on; optionally the
  [bank fetch](docs/handbuch/bankabruf.md) through YAXI or
  Erste Connect.
- [Journal and chart of accounts](docs/handbuch/journal.md): Austrian chart
  and tax codes, reversal instead of edit.
- [VAT](docs/handbuch/umsatzsteuer.md): the return (U 30) per period with
  drill-down to the booking, stored filings with a period lock, the file for
  FinanzOnline, the recapitulative statement, the tax on unpaid purchases
  from abroad.
- [Tax account](docs/handbuch/steuerkonto.md),
  [private money](docs/handbuch/privat.md) (withdrawals, deposits, income
  tax) and the [year end](docs/handbuch/jahresabschluss.md) with the E 1a
  report.
- The [overview](docs/handbuch/uebersicht.md) shows what is open, what
  came in and went out over a period, and keeps legal limits in view.

**Moving in, working together, operating**

- [Import from sevdesk](docs/handbuch/import-sevdesk.md) in the web app or
  [on the command line](docs/handbuch/import-kommandozeile.md), with
  [opening balances](docs/handbuch/eroeffnung.md); documents of closed
  years can still be found.
- [Members](docs/handbuch/personen.md),
  [inquiries to the tax advisor](docs/handbuch/rueckfragen.md), the
  [handover package](docs/handbuch/uebergabepaket.md) and the
  [booking file for RZL](docs/handbuch/buchungsdatei.md) (not read by RZL
  yet).
- [Agents](docs/handbuch/agenten.md): an MCP server with OAuth, scopes,
  approvals with previews and revocable grants. Every command is in the
  [command reference](docs/handbuch/befehle/README.md); the design is in
  [AI.md](docs/AI.md).
- [Backup](docs/handbuch/sicherung.md) and restore in the web app, with a
  backup key and a recovery sheet;
  [installation on Proxmox and updates](docs/handbuch/betrieb.md); sign-in with password and TOTP, an access log.
- The interface in German (Austria) and English.

## What is missing

Among others: a whole tax year with real books, the review by a tax advisor,
submission to FinanzOnline by web service. What is built,
what is open and what is deliberately left out is in the
[roadmap](docs/ROADMAP.md). Open decisions are collected in
[OPEN_QUESTIONS.md](docs/OPEN_QUESTIONS.md) and the
[questions for a tax advisor](docs/TAX_ADVISOR_QUESTIONS.md). Every handbook
page lists what is known not to work in its area under **Grenzen**.

## Alpha: feedback welcome

MARIE is an alpha version. It has not been tested enough to keep the real
books of a business with it: there may be faults that affect entries,
invoices or tax figures, and data formats may still change before the
first stable version. Please try it with dummy data or alongside your
current bookkeeping, and make backups.

Every piece of feedback helps: what is unclear, what is missing, what
computes wrongly or looks different from what you expected.

- Report **bugs and wishes** as an [issue](https://github.com/makerwolf/marie/issues),
  ideally with the steps that lead to the fault and without real receipts
  or personal data.
- **Pull requests** are welcome; how to contribute is in
  [CONTRIBUTING.md](CONTRIBUTING.md).
- Notes on Austrian tax law please with a source; the open questions are
  in the [questions for a tax advisor](docs/TAX_ADVISOR_QUESTIONS.md).

## Trying it

On a Mac with Apple silicon and Docker Desktop:

```bash
deploy/setup.sh
```

```bash
deploy/marie up
```

```bash
deploy/marie setup-link
```

Open the link (it leads to <http://localhost:3950> and carries the one-time
token) and create the first user. Without the link, `deploy/marie setup-token`
shows the token to type in.
Use dummy data only. Proxmox, HTTPS, updates, backup and restore:
[DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Documentation

| Document | Content |
|---|---|
| [docs/handbuch/](docs/handbuch/README.md) | the handbook (German): every page of the app, what a person does there and which commands an agent has for it |
| [Command reference](docs/handbuch/befehle/README.md) | every command with scope, risk, input and output (generated) |
| [VISION.md](docs/VISION.md) | vision, target group, principles |
| [REQUIREMENTS_AT.md](docs/REQUIREMENTS_AT.md) | Austrian legal and functional requirements, with sources |
| [ARCHITECTURE.md](docs/ARCHITECTURE.md) | architecture, country modules, tech stack |
| [DATA_MODEL.md](docs/DATA_MODEL.md) | data model |
| [AI.md](docs/AI.md) | MCP server, receipt pipeline, AI providers, benchmark |
| [ROADMAP.md](docs/ROADMAP.md) | what is built, what is open, later phases |
| [DEPLOYMENT.md](docs/DEPLOYMENT.md) | running MARIE with Docker on macOS or on Proxmox, backup and restore |
| [OPEN_QUESTIONS.md](docs/OPEN_QUESTIONS.md) | decisions taken and questions still open |
| [TAX_ADVISOR_QUESTIONS.md](docs/TAX_ADVISOR_QUESTIONS.md) | questions for a tax advisor, with the state of our own research |
| [docs/adr/](docs/adr/README.md) | architecture decision records: why it is built this way |
| [docs/spikes/](docs/spikes/) | notes per slice, with known limits |
| [site/](site/README.md) | the website (GitHub Pages): presentation, a tour in pictures, the handbook and the developer documents, built from this repository |
| [CODE_REVIEW.md](docs/CODE_REVIEW.md) | open points of the code reviews |
| [CHANGELOG.md](CHANGELOG.md) | versions and what they contain |

## Development

Requirements: Node.js 24, pnpm (through Corepack) and Docker for the
development database.

```bash
nvm use
```

```bash
corepack enable
```

```bash
pnpm install
```

```bash
pnpm check
```

`pnpm check` builds all packages, runs the unit tests and checks the
repository: the generated API client and the command reference match the
command registry, the handbook links resolve, the core knows no country, no
documents or images lie outside the folders for dummy data (real receipts
and bank files never belong here), and every dependency has a licence that
can be combined with EUPL-1.2.

| Command | What it does |
|---|---|
| `pnpm db:up` | start the development PostgreSQL (port 54329) |
| `pnpm db:migrate` | apply the migrations to the development database |
| `pnpm test:db` | database tests, in throw-away databases; needs `pnpm db:up` |
| `pnpm test:e2e` | build the web app and run Playwright against a real server |
| `pnpm test:e2e:only <file> …` | the named end-to-end spec files only, without building first |
| `pnpm web:build` | build the web app to `packages/web/dist` |
| `MARIE_WEB_DIR=packages/web/dist pnpm server` | the server with the web app on port 3940 |
| `deploy/smoke-test.sh` | install, backup, restore and update in an own Compose project |

The server reads its settings from `.env`; copy `.env.example` and set
`MARIE_SECRET_KEY`. Use dummy data only.

Versions follow the calendar, `YEAR.MONTH.N` (for example `2026.12.0`); see
[CONTRIBUTING.md](CONTRIBUTING.md#versions-and-releases).

## Repository layout

```
packages/
  core/            country-neutral core: command layer, audit log, money
  country-api/     the interface every country module implements, and its conformance suite
  country-at/      country module for Austria
  ledger/          accounts, journal entries, audit verification
  invoicing/       contacts, organization profile, estimates and invoices
  einvoice/        EN 16931 model, CII writer, hybrid PDF (ZUGFeRD/Factur-X), layouts
  receipts/        receipt capture, review and booking
  extraction/      receipt fields from rules, text recognition and a model
  isolate/         PDF parsing in a single-use child process with memory and time limits
  bank/            statement parsers (camt.053, CSV), transactions, settlements
  bank-erste/      bank fetch through Erste Connect
  bank-yaxi/       bank fetch through YAXI
  files/           file store port, type sniffing, name sanitising
  storage-disk/    file store on local disk: content-addressed, write-once
  db/              PostgreSQL: migrations, tenant isolation, repositories
  import-sevdesk/  import of a sevdesk export
  mcp-server/      MCP server (Streamable HTTP) over the command layer
  auth-server/     OAuth 2.1 authorization server for the MCP endpoint
  server/          composition root: HTTP API, sign-in, MCP, web build in one process
  web/             the browser app (React, Vite); no business logic
  shared-ui/       design tokens and wording shared by the app and the sign-in pages
  bench/           receipt benchmark: schema, metrics, synthetic receipts
deploy/            Docker image, Compose file, the `marie` script, smoke test
apple/MarieKit/    rules shared by the apps for Mac and iPhone
ios/               app for iPhone and iPad: scan receipts, the rest as the web app (not needed to operate MARIE)
macos/             app for the Mac: MARIE in its own window, server control (not needed to operate MARIE)
site/              the website (GitHub Pages)
scripts/           repository checks, generators
docs/              handbook, planning documents, decision records, notes
```

The rules behind it: one command layer for the interface and agents
([ADR-0011](docs/adr/0011-one-command-layer-for-ui-and-mcp.md)), country
modules ([ADR-0008](docs/adr/0008-country-modules.md)), immutable documents
and entries with an audit log
([ADR-0010](docs/adr/0010-immutability-and-audit-log.md)).

## Contributing and licence

See [CONTRIBUTING.md](CONTRIBUTING.md).

Licence: [European Union Public Licence, version 1.2](LICENSE) (EUPL-1.2),
see [ADR-0003](docs/adr/0003-license-eupl-1-2.md).
