# MARIE

**M**oney · **A**ccounting · **R**eceipts · **I**nvoices · **E**stimates

Open-source bookkeeping for freelancers and sole proprietors who do not need
double-entry bookkeeping. One flow from quote to tax office:

```
Estimate → Invoice → Receipt → Accounting → Money
```

Austria first, then Germany and Switzerland, then the rest of Europe.
Operable by AI agents through an MCP server that uses the same logic as the
user interface.

> **Status: in development, not ready for real bookkeeping.** Most of the
> first phase (Austria) is built and tested with dummy data, but it was
> never run with real books. Nothing here has been reviewed by a tax
> advisor.

## What is built

For Austria, cash-basis accounting, taxation by received payments:

- **Estimates and invoices:** drafts with a live preview, issuing with
  gapless numbers and the mandatory contents checked, PDF/A-3 with embedded
  EN 16931 data, cancellation, refunds, advance and final invoices, sending
  by e-mail.
- **Receipts:** upload, a review screen with the document beside the fields,
  structured e-invoices read without OCR (CII, UBL, ebInterface), optional
  extraction by a local model through Ollama, booking with a preview.
- **Bank:** statement import (camt.053 and CSV) and matching to invoices,
  receipts and entries.
- **Accounting:** Austrian chart and tax codes, reversal instead of edit, an
  asset register with depreciation and disposal, receipts in a foreign
  currency.
- **Money:** an overview page, the VAT return (U 30) per period with
  drill-down, stored filings with a period lock, the XML file for
  FinanzOnline.
- **Agents:** an MCP server with OAuth on the same commands as the web app,
  scopes, approvals with previews, an activity view and revocable grants.
- **Migration:** import from sevdesk (closed years as booked, open years as
  ordinary years), from the command line and in the web app.
- **Operation:** web app in German (Austria) and English, sign-in with
  password and TOTP, audit log, Docker Compose deployment with backup and
  restore.

What is open, and what is deliberately left out, is in
[docs/ROADMAP.md](docs/ROADMAP.md). Not done yet, among others: a run with
real data, the review by a tax advisor, OCR for scans, submission to
FinanzOnline by web service.

## Documentation

| Document | Content |
|---|---|
| [docs/handbuch/](docs/handbuch/README.md) | the handbook (German): every area of the app page by page, and a generated reference of all commands |
| [docs/VISION.md](docs/VISION.md) | vision, target group, principles |
| [docs/REQUIREMENTS_AT.md](docs/REQUIREMENTS_AT.md) | Austrian legal and functional requirements, with sources |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | architecture, country modules, tech stack |
| [docs/DATA_MODEL.md](docs/DATA_MODEL.md) | data model |
| [docs/AI.md](docs/AI.md) | MCP server, receipt pipeline, AI providers, benchmark |
| [docs/ROADMAP.md](docs/ROADMAP.md) | MVP and later phases |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | running MARIE with Docker on macOS or on Proxmox, backup and restore |
| [docs/OPEN_QUESTIONS.md](docs/OPEN_QUESTIONS.md) | decisions taken and questions still open |
| [docs/TAX_ADVISOR_QUESTIONS.md](docs/TAX_ADVISOR_QUESTIONS.md) | questions for a tax advisor, with the state of our own research |
| [docs/adr/](docs/adr/README.md) | architecture decision records |
| [docs/spikes/](docs/spikes/) | notes per slice, with known limits |

## Repository layout

```
packages/
  core/            country-neutral core: command layer, audit log, money
  country-api/     the interface every country module implements, and its conformance suite
  country-at/      country module for Austria
  ledger/          accounts, journal entries, audit verification
  invoicing/       contacts, organization profile, estimates and invoices
  einvoice/        EN 16931 model, CII writer, hybrid PDF (ZUGFeRD/Factur-X)
  receipts/        receipt capture, review and booking
  extraction/      receipt fields from a local model (Ollama)
  bank/            statement parsers (camt.053, CSV) and transactions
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
  demo/            early spike of MCP and OAuth in one process
deploy/            Docker image, Compose file, the `marie` script, smoke test
scripts/           repository checks, API client generator
docs/              planning documents, decision records, notes
```

## Running it

On a machine of your own with Docker: see
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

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

`pnpm check` builds all packages, runs the unit tests and five repository
checks:

- **API client**: the generated client of the web app matches the command
  registry;
- **handbook**: the generated command reference under `docs/handbuch/befehle`
  matches the command registry, and the links between the handbook pages
  resolve;
- **boundaries**: the core imports no country module and contains no
  country-specific vocabulary;
- **files**: no documents or images outside the folders for dummy data.
  Real receipts and bank files never belong in this repository;
- **licences**: every dependency has a licence that can be combined with
  EUPL-1.2.

Further commands:

| Command | What it does |
|---|---|
| `pnpm db:up` | start the development PostgreSQL (port 54329) |
| `pnpm db:migrate` | apply the migrations to the development database |
| `pnpm test:db` | database tests, in throw-away databases; needs `pnpm db:up` |
| `pnpm test:e2e` | build the web app and run Playwright against a real server (`MARIE_E2E_SCREENSHOTS=1` also writes screenshots to `.data/e2e-screenshots`) |
| `pnpm test:e2e:only <file> …` | run the named end-to-end spec files without building first |
| `pnpm web:build` | build the web app to `packages/web/dist` |
| `MARIE_WEB_DIR=packages/web/dist pnpm server` | the server with the web app on port 3940 |
| `deploy/smoke-test.sh` | install, backup, restore and update in an own Compose project |

The server reads its settings from `.env`; copy `.env.example` and set
`MARIE_SECRET_KEY`. Use dummy data only.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[European Union Public Licence, version 1.2](LICENSE) (EUPL-1.2).
