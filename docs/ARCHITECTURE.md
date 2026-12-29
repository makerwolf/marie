# MARIE – Architecture

Status: planning draft, 2026-11-24. Decisions marked *Accepted* were taken by
the project owner; everything marked *Proposed* is a recommendation waiting
for a decision (see [adr/](adr/README.md) and
[OPEN_QUESTIONS.md](OPEN_QUESTIONS.md)).

## 1. Constraints

| Constraint | Source |
|---|---|
| Server-based web app | [ADR-0001](adr/0001-web-app-client-server.md) |
| Self-hosting first, multi-tenant-ready | [ADR-0002](adr/0002-self-hosting-first-tenant-ready.md) |
| EUPL-1.2, dependency licences must fit | [ADR-0003](adr/0003-license-eupl-1-2.md) |
| Desktop browser and mobile PWA in the MVP; native apps after | [ADR-0004](adr/0004-target-platforms.md) |
| Small-business exemption and standard VAT in the MVP | [ADR-0005](adr/0005-vat-scope-mvp.md) |
| Bank data via file import; no EBICS | [ADR-0006](adr/0006-bank-connection-ebics.md), [ADR-0031](adr/0031-no-ebics-file-import-is-the-bank-connection.md) |
| AI provider chosen by the user, none by default | [ADR-0007](adr/0007-ai-provider-no-default.md) |
| Country-specific logic in replaceable modules | project brief, [ADR-0008](adr/0008-country-modules.md) |
| Agents use the same logic as the UI | project brief, [ADR-0011](adr/0011-one-command-layer-for-ui-and-mcp.md) |
| Extensible to double-entry | project brief, [ADR-0009](adr/0009-ledger-ready-entry-model.md) |

## 2. System overview

```
┌──────────────┐ ┌──────────────┐ ┌──────────────┐ ┌───────────────────────┐
│ Web app      │ │ Native apps  │ │ MCP clients  │ │ Mail · EBICS · folder │
│ (desktop,PWA)│ │ (capture)    │ │ (agents)     │ │ (inbound channels)    │
└──────┬───────┘ └──────┬───────┘ └──────┬───────┘ └───────────┬───────────┘
       │ HTTP API       │ HTTP API       │ MCP                 │ jobs
┌──────┴────────────────┴────────────────┴─────────────────────┴───────────┐
│ Adapters: HTTP API · MCP server · OAuth server · job runner · mail intake │
├───────────────────────────────────────────────────────────────────────────┤
│ Application layer: command and query registry                             │
│   authenticate → authorize → validate → risk gate → execute → audit       │
├───────────────────────────────────────────────────────────────────────────┤
│ Domain core (country-neutral)                                             │
│   contacts · documents · receipts · bank · ledger · periods · filings     │
│   posting policies · numbering · matching · rules                         │
├──────────────────────────────┬────────────────────────────────────────────┤
│ Country module interface     │ Ports                                      │
│   AT (MVP) · DE · CH · …     │   storage · OCR · extraction · bank ·      │
│                              │   e-invoice codecs · VAT-ID check · mail   │
├──────────────────────────────┴────────────────────────────────────────────┤
│ PostgreSQL (row-level security) · file storage (disk or S3-compatible)    │
└───────────────────────────────────────────────────────────────────────────┘
```

Rules of the layering:

1. Adapters contain no business logic and no database access. They translate
   a protocol into a command or query.
2. The domain core imports neither adapters nor country modules. It sees a
   country module only through the interface in section 4.
3. Everything that talks to the outside world (bank, AI provider, mail,
   storage, tax authority) is a port with at least two implementations, one
   of which is a fake for tests.

## 3. Core building blocks

### 3.1 Command layer
Described in [ADR-0011](adr/0011-one-command-layer-for-ui-and-mcp.md). A
command definition contains: name, input and output schema, required scope,
risk class, inverse command, handler. From the registry are generated: the
HTTP API, the MCP tool list, the client types, and the reference
documentation.

### 3.2 Document engine (Estimate, Invoice)
Lifecycle `draft → issued`, numbering at issue, snapshots, links between
documents, rendering. Rendering has two outputs from one canonical model:
a PDF (template plus country-module texts) and an EN 16931 structured
invoice. What makes an invoice legally complete is asked of the country
module (`invoiceRules.validate`).

### 3.3 Receipt pipeline
Described in [AI.md](AI.md) and [ADR-0013](adr/0013-document-pipeline.md).

### 3.4 Bank and matching
`BankConnection` port (EBICS and file import), immutable transactions,
a matching engine that proposes allocations by amount, date, counterparty
IBAN, reference text and document numbers, and learns from confirmations.

### 3.5 Ledger
Balanced entries, posting policies (`cash_basis` in the MVP), periods and
locks, fixed assets. See [DATA_MODEL.md](DATA_MODEL.md).

### 3.6 Filings and reports
A generic form engine: a form is a list of lines; each line is computed from
mapped accounts and tax codes over a period, or by a hook in the country
module. The engine produces the values, the drill-down, and hands the result
to the module's exporter. The core does not know what a "UVA" is.

### 3.7 Audit and immutability
[ADR-0010](adr/0010-immutability-and-audit-log.md).

### 3.8 Internationalisation
All UI strings are message keys with ICU formatting. Launch locale `de-AT`,
with `en` kept complete from the start as the development and fallback
language. Legal terms and document texts come from the country module, per
locale, because "Rechnung" in Austria and Germany is the same word with
different mandatory contents. Dates, numbers and currency use the
organization's locale; documents use the document's language.

## 4. Country modules

### 4.1 What stays in the core and what goes into a module

| Concern | Core | Country module |
|---|---|---|
| Tax status | dated tax profile periods, generic fields | which schemes exist, their options and validation |
| Tax codes and rates | storage, snapshots on lines, arithmetic, rounding strategy hook | the list of codes, rates by date, EN 16931 categories |
| Choosing a tax code | calling the resolver, showing suggestions | the resolver: seller status, buyer country and status, kind of supply, date → code and mandatory invoice note |
| VAT timing | `tax_point_date` on lines, period aggregation | rule that sets the date; filing frequency rules |
| Thresholds | monitoring framework, warnings in UI | which thresholds exist, how turnover is measured, what a breach means |
| Invoice contents | document model, lifecycle, numbering mechanics | mandatory contents, simplified-invoice rules, correction rules, legal notes, numbering constraints |
| Input-tax check on receipts | check framework in the pipeline | which contents a receipt needs |
| Chart of categories/accounts | account model, hierarchy | templates per tax profile, default tax codes, deductibility percentages |
| Profit calculation | posting policies, queries | depreciation rules, low-value-asset rule, flat-rate schemes, special allowances |
| Official forms | form engine, drill-down, filing lifecycle, period locks | form definitions per year, line mappings, hooks, export file writers, optional submission clients |
| Retention | `retain_until`, deletion guard | periods per record type and how they start |
| E-invoices | EN 16931 model, UBL and CII codecs, PDF embedding | national formats and CIUS, which format to prefer for which recipient, national routing identifiers |
| Identifiers | fields on contact and organization | formats and check digits of VAT ID and tax number, national online checks |
| Bank formats | camt and CSV parser framework | national variants and parameters |
| Payment and dunning | reminder mechanics (later) | statutory interest and fees |
| Language | i18n framework | legal vocabulary, document texts, form labels |
| Explanations | help framework | short explanations with legal references shown next to fields |

### 4.2 The interface

Language-neutral sketch; the binding is fixed with the stack. Everything takes
a date or period, because rules change over time.

```
CountryModule
  meta            code, names, default currency, locales, module version,
                  data validity range ("rules known up to <date>")

  taxProfile
    schemes()                       -> available VAT schemes and profit methods
    optionsSchema(scheme)           -> extra settings a scheme needs
    validate(profilePeriod)         -> issues

  tax
    codes(date)                     -> tax codes valid on that date
    resolve(supplyContext)          -> ranked tax codes + required invoice notes
    taxPointDate(event, profile)    -> date deciding the VAT period
    filingPeriods(profile, year)    -> list of periods with due dates
    rounding()                      -> per line or per total, mode

  thresholds
    monitors(profile)               -> definitions (what is measured, over which window)
    evaluate(monitor, figures)      -> ok | warning | breached, with explanation and consequence

  invoiceRules
    validate(document, profile)     -> issues (error/warning, field, legal reference)
    requiredNotes(document, profile)-> texts to print
    simplifiedInvoice(document)     -> whether reduced contents are allowed
    correctionKinds()               -> allowed correction document types and their rules
    numbering()                     -> constraints on sequences

  receiptRules
    validate(receipt, profile)      -> issues affecting input-tax deduction

  chart
    template(profile)               -> accounts with keys, types, defaults
    systemAccounts()                -> mapping of system roles to template keys

  profit
    depreciation(asset)             -> schedule
    assetClassification(receiptLine)-> expense now | asset, with reason
    flatRateSchemes(profile, year)  -> available schemes and their computation
    yearEndAdjustments(profile, year)-> computed lines (allowances etc.)

  forms
    list(profile, year)             -> form keys and versions
    definition(formKey, version)    -> lines, mappings, hooks, validations
    export(filing)                  -> file(s) in the authority's format, or none
    submit(filing, credentials)     -> optional; receipt/reference

  retention
    retainUntil(recordType, date)   -> date

  eInvoice
    formats()                       -> national formats/CIUS with read/write support
    preferredFormat(recipient)      -> format choice
    endpointSchemes()               -> electronic address schemes used nationally

  identifiers
    validateVatId(value)            -> syntax result
    validateTaxNumber(value)        -> syntax result
    onlineChecks()                  -> optional national check services

  bank
    statementDialects()             -> camt variants, CSV presets of local banks
    connectionParameters(kind)      -> e.g. national EBICS parameters

  payment
    lateInterest(context, date)     -> statutory rate and fees

  texts
    messages(locale)                -> legal vocabulary, notes, form labels, help

  conformance
    fixtures()                      -> sample profiles, invoices, receipts, periods
                                       with expected results
```

### 4.3 Data and code

A module is mostly **data**: rate tables, chart templates, form definitions,
texts, each with validity dates and a citation of its legal source. **Code**
is only for rules that cannot be a table (the tax-code resolver, threshold
logic, export writers). A yearly law change should normally be a data change
with a new `valid_from`, reviewed against the cited source.

Every rule and number in a module carries a reference to its source (law
paragraph or official page) and the date it was checked. The module reports
"rules known up to" so the UI can warn when the calendar has moved beyond the
module's knowledge.

### 4.4 Guarding the boundary

- Dependency rule in the build: `core` cannot import `country-*`.
- A text scan in CI fails if the core contains country codes, tax-rate
  literals or form line codes.
- A conformance suite runs the same scenarios against every module using the
  module's own fixtures.
- A second module is started early as a spike (Germany, see
  [ROADMAP.md](ROADMAP.md)); the interface is declared stable only after it.

### 4.5 What is European rather than national

Implemented once in the core because it is common across the EU: the EN 16931
semantic model with UBL and CII syntaxes, the VIES check, SEPA/ISO 20022
bank formats, IBAN validation, intra-EU supply concepts (reverse charge,
intra-community), GDPR mechanisms. Modules parameterise these but do not
re-implement them.

## 5. Integrations

| Port | MVP implementation | Notes |
|---|---|---|
| File storage | local disk; S3-compatible | write-once semantics, retention guard |
| Bank | camt.053/CSV file import; no EBICS | [ADR-0006](adr/0006-bank-connection-ebics.md), [ADR-0031](adr/0031-no-ebics-file-import-is-the-bank-connection.md) |
| OCR | PP-OCRv5 models in WebAssembly, in the server's child process | [ADR-0059](adr/0059-local-text-recognition-for-scans.md) |
| Extraction | Ollama adapter; cloud adapters | user's choice |
| E-invoice codecs | read: CII, UBL, ZUGFeRD/Factur-X, XRechnung, ebInterface; write: one EN 16931 format in the MVP | library situation in 6.4 |
| VAT-ID check | VIES; national service via module | results stored as evidence |
| Mail intake | IMAP polling | inbound address with hosting later |
| Tax authority | export file from the module; submission later | see REQUIREMENTS_AT.md |
| Migration | sevdesk importer (API and CSV/ZIP exports) | separate package, not part of a country module |

## 6. Tech stack options

Common to all variants: **PostgreSQL** (transactions, row-level security,
JSON columns, full-text search, and a job queue in the same database, so a
self-hoster runs one stateful service), a **TypeScript web frontend**
(React-class SPA/PWA), **Docker Compose** as the supported deployment, and
OCR/model inference as separate, optional containers.

The differences are in the server language and in how the native apps are
built. The facts about libraries come from the research of 2026-11-24
(sources in [AI.md](AI.md), [ADR-0006](adr/0006-bank-connection-ebics.md) and
the e-invoice section of [REQUIREMENTS_AT.md](REQUIREMENTS_AT.md)).

### 6.1 Variant A: TypeScript end to end

Server on Node.js (TypeScript), web in React, native apps in React Native
(Expo), shared packages for schemas and types.

| | |
|---|---|
| For | One language across server, web, mobile and country modules. Command schemas defined once and used for API, MCP tools, forms and mobile. The TypeScript MCP SDK is Tier 1 and already implements revision 2026-07-28. Largest contributor pool for an open-source web product. React Native reuses logic and some UI for the capture apps. |
| Against | The two heaviest integration libraries are not in this ecosystem: EN 16931 validation (the mature tools are Java) and EBICS (Node libraries are stale or wrappers). Both need a sidecar or own implementation. Decimal and money arithmetic needs discipline (integers only). Dependency churn is high; licence and supply-chain checks are a must. Node servers use more memory than Go, less than the JVM. |
| Risk | Medium. The gaps are known and can be isolated behind ports. |

### 6.2 Variant B: Kotlin on the JVM, TypeScript web

Server in Kotlin (Ktor or Spring Boot), web in React, native apps in React
Native or Kotlin Multiplatform.

| | |
|---|---|
| For | The best library situation for exactly MARIE's hard parts, in one process: Mustangproject (ZUGFeRD/Factur-X read, write, validate; Apache-2.0), the KoSIT validator (Apache-2.0), phase4 for Peppol (Apache-2.0), ebics-java-client (LGPL-2.1, EBICS 3.0). Strong typing and mature tooling for financial software. |
| Against | Two languages; types between server and clients must be generated. The MCP Java SDK is Tier 2, its README names an older revision and states it has no built-in authorization; the Kotlin SDK is Tier 3. MCP is a headline feature, so this matters. Higher memory use and slower start, which self-hosters on small machines notice. Smaller pool of hobby contributors. |
| Risk | Medium. Low for formats and bank, higher for MCP currency and contributor reach. |

### 6.3 Variant C: Go server, TypeScript web

Server in Go, web in React, native apps in React Native.

| | |
|---|---|
| For | A single small static binary, low memory, simple operations: the best self-hosting experience. The Go MCP SDK is Tier 1 and supports 2026-07-28 with OAuth primitives. Good standard library for HTTP, crypto and XML. |
| Against | Weakest library situation: e-invoice libraries are young, no established EBICS client; both would be written in-house or run as a JVM sidecar, which removes the single-binary advantage. Two languages, generated types. Less expressive for a rule-heavy domain; country modules as data plus Go code are more verbose. |
| Risk | Medium to high, mostly effort. |

A Python server was considered and not listed: it is closest to the AI
ecosystem and has usable e-invoice libraries, but the only capable EBICS
package has a licence that forbids bundling, and the OCR and model
components run as separate services in every variant anyway.

### 6.4 The two library gaps

| Need | JVM | TypeScript | Go | Python |
|---|---|---|---|---|
| Read ZUGFeRD/Factur-X from PDF | Mustangproject | young libraries | young | factur-x (BSD) |
| Validate against EN 16931 rules | Mustangproject, KoSIT validator | none found; delegate | own rule engine projects, young | via external Saxon service |
| Write EN 16931 invoices | Mustangproject | @e-invoice-eu/core (generation) | gobl-based converters | drafthorse, factur-x |
| EBICS 3.0 client | ebics-java-client (LGPL-2.1) | stale | none established | proprietary only |
| Peppol access (later) | phase4, Oxalis | none | none | none |

Whatever the server language, the official EN 16931 validation artefacts are
XSLT/Schematron, and the reference tooling is Java. A small **stateless JVM
"formats" service** (validate, extract from PDF, optionally EBICS download)
is therefore a reasonable component in variants A and C. It holds no data and
no secrets except, if EBICS runs there, keys passed per call.

### 6.5 Decision

**Variant A, with the JVM formats service**, accepted by the owner on
2026-11-25 ([ADR-0015](adr/0015-tech-stack.md)). Reasons: the product's defining features are the command layer
shared by UI and agents, a fast keyboard-driven web UI and native capture
apps, and all three profit from one language and shared schemas; MCP support
is most current in TypeScript; and the two gaps are narrow, stateless
problems that a sidecar solves with mature libraries. The cost is a second
runtime in the Compose file.

Choose Variant B instead if the team's experience is on the JVM or if a
single server process matters more than MCP currency and shared types.
Choose Variant C if minimal resource use for self-hosters is the top
priority and writing format and EBICS code in-house is acceptable.

### 6.6 Proposed concrete shape for Variant A

To be confirmed in a short technical spike before the first feature; library
names are candidates, versions are chosen at implementation time.

| Concern | Candidate |
|---|---|
| Monorepo | pnpm workspaces |
| Server | Node.js LTS, a small HTTP framework, schema library for command inputs and outputs |
| Database access | PostgreSQL with a typed query builder, SQL migrations checked in |
| Jobs | Postgres-backed queue |
| Web | React, client-side router, server-state cache with optimistic updates, command palette |
| Native | iOS: Swift, native areas beside the web app in a web view ([ADR-0078](adr/0078-app-for-ios-scans-receipts-first.md)); the candidate was React Native (Expo). Android: open |
| MCP | official TypeScript SDK |
| Auth | maintained OAuth/OIDC server library; passkeys and password with second factor for humans |
| PDF rendering | HTML-to-PDF with PDF/A-3 output for hybrid invoices (needs a spike: PDF/A-3 conformance is the hard part) |
| Formats service | Kotlin/JVM with Mustangproject and the KoSIT validator, HTTP interface |
| OCR | PaddleOCR models through ONNX Runtime (WebAssembly), no service ([ADR-0059](adr/0059-local-text-recognition-for-scans.md)) |
| Model runtime | Ollama (optional container) |
| Tests | unit tests on the domain core, conformance tests per country module, end-to-end tests through the command layer, benchmark harness |

Repository layout:

```
apps/
  server/            adapters: http, mcp, oauth, jobs, mail
  web/               browser app and PWA
packages/
  core/              domain core, command registry, posting policies
  country-api/       the country module interface and conformance suite
  country-at/        Austria
  einvoice/          EN 16931 model, UBL/CII mapping
  pipeline/          receipt pipeline and provider interfaces
  providers-*/       OCR, extraction, bank, storage adapters
  import-sevdesk/    migration
  bench/             benchmark harness
apple/MarieKit/      Swift rules shared by the two apps below
ios/                 app for iPhone and iPad
macos/               app for the Mac
services/
  formats/           JVM: validation, PDF/A-3 extraction, (EBICS)
docs/
```

## 7. Deployment

Self-hosted default, one command. Two targets are supported equally and
tested in CI: x86-64 Linux (a VM or container on Proxmox, or an app on
TrueNAS) and macOS on Apple silicon. All images are therefore built for
amd64 and arm64, and local model inference must work on both (GPU or CPU on
Linux, Apple silicon on the Mac; on macOS the model runtime runs natively
outside Docker to reach the GPU).

```
docker compose up
  marie        server + web assets
  postgres     database
  formats      optional: e-invoice validation, EBICS
  ollama       optional: local models
```

- Configuration by environment variables; secrets for organizations (EBICS
  keys, provider keys, mail credentials) are encrypted in the database with a
  key supplied by the operator.
- Backups: one documented command produces a consistent database dump plus
  the file store; restore is tested in CI. Losing EBICS keys means repeating
  the paper initialisation, so the backup instructions say so prominently.
- HTTPS is required for PWA installation, camera access and remote MCP
  clients; the Compose setup includes a reverse proxy with automatic
  certificates as an option.
- Updates: migrations run on start; a release never needs manual SQL.
- Hosted later: the same images, many organizations, object storage, external
  identity provider optional, sub-processor list.

## 8. Security and privacy baseline

- Tenant isolation enforced by PostgreSQL row-level security in addition to
  application checks; tests try to cross tenants on every query.
- Human sign-in with passkeys or password plus second factor; agents only
  through OAuth grants (or scoped personal tokens for the local bridge).
- Immutable tables protected by database permissions and triggers.
- All outbound calls go through ports that log destination and purpose; an
  instance with no providers configured makes no outbound calls except those
  the user triggers (bank, VAT-ID check, mail).
- Uploaded files are treated as hostile: type sniffing, size limits, PDF and
  image parsing in the isolated services, no macros, no external entity
  resolution in XML parsers.
- Document-derived text is untrusted input for agents
  ([AI.md §2.7](AI.md#27-agent-specific-risks)).
- Dependency licence and vulnerability checks in CI.
- A complete export of an organization's data (database content as open
  formats plus all files) is a first-class command, used for backups,
  leaving MARIE, and data-subject requests.

## 9. Quality strategy

| Layer | How it is tested |
|---|---|
| Domain core | property tests on posting (entries always balance, reversals cancel exactly), unit tests |
| Country module | conformance fixtures: given profile + documents + payments, expect these form values; each fixture cites its legal source |
| Formats | official EN 16931 test files and validation artefacts; round trip write → validate → read |
| Pipeline | benchmark ([AI.md §6](AI.md#6-benchmark-marie-bench)) |
| MCP | protocol conformance tools where available; interop test against the main hosts; permission and confirmation tests per tool |
| End to end | the first user's year replayed from the sevdesk import and compared with the returns actually filed |

The last row is the acceptance test of the MVP.
