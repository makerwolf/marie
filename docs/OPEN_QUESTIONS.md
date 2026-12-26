# MARIE – Open Questions and Decisions

Status: 2026-11-25, after the decision round with the project owner.

Priority A blocks the start of implementation, B blocks the MVP's completion,
C can wait.

## 1. Decided

| Topic | Decision | Record |
|---|---|---|
| App form | server-based web app | [ADR-0001](adr/0001-web-app-client-server.md) |
| Operation | self-hosting first, hosted later, tenant-ready | [ADR-0002](adr/0002-self-hosting-first-tenant-ready.md) |
| Licence | EUPL-1.2 | [ADR-0003](adr/0003-license-eupl-1-2.md) |
| Contributions | Developer Certificate of Origin sign-off | [ADR-0003](adr/0003-license-eupl-1-2.md) |
| Platforms | desktop browser and mobile PWA in the MVP; native apps after | [ADR-0004](adr/0004-target-platforms.md) |
| VAT scope | Kleinunternehmer and standard VAT, with switching | [ADR-0005](adr/0005-vat-scope-mvp.md) |
| Bank | camt.053/CSV file import; no EBICS | [ADR-0006](adr/0006-bank-connection-ebics.md), [ADR-0031](adr/0031-no-ebics-file-import-is-the-bank-connection.md) |
| AI default | none; the user chooses | [ADR-0007](adr/0007-ai-provider-no-default.md) |
| First AI adapters | Ollama, and one cloud provider with an EU endpoint chosen by the benchmark | AI.md 4.6 |
| Country modules | compiled-in packages behind one interface | [ADR-0008](adr/0008-country-modules.md) |
| Entry model | balanced journal entries from day one | [ADR-0009](adr/0009-ledger-ready-entry-model.md) |
| Immutability | immutable documents and entries, audit log | [ADR-0010](adr/0010-immutability-and-audit-log.md) |
| Command layer | one layer for UI, API and MCP | [ADR-0011](adr/0011-one-command-layer-for-ui-and-mcp.md) |
| Agent confirmation | every booking confirmed by default; relaxable per agent with limits; issuing invoices, closing periods and filings always confirmed; agents never submit filings | [ADR-0011](adr/0011-one-command-layer-for-ui-and-mcp.md), AI.md 2.4 |
| MCP server | Streamable HTTP, embedded OAuth server, server-side confirmation | [ADR-0012](adr/0012-mcp-server-transport-and-auth.md) |
| MCP interop targets | Claude Code; a local agent on Ollama-served models | AI.md 2.2 |
| Receipt pipeline | structured first, separate OCR and extraction providers, own confidence | [ADR-0013](adr/0013-document-pipeline.md) |
| Benchmark | own benchmark as release gate; real set private, synthetic set public | [ADR-0014](adr/0014-receipt-benchmark.md) |
| Tech stack | TypeScript end to end plus a JVM formats service | [ADR-0015](adr/0015-tech-stack.md) |
| Team | the owner develops, with TypeScript and web experience | |
| Legal entity | the owner as a private person, for now | see Q1 |
| Users in the MVP | owner plus a read-only tax advisor role | ROADMAP.md |
| Outgoing e-invoice (MVP) | ZUGFeRD/Factur-X hybrid PDF, profile EN 16931 | REQUIREMENTS_AT.md 10.7 |
| UVA submission (MVP) | XML file for manual upload; web service in phase 2 | REQUIREMENTS_AT.md 4.4 |
| EU business customers (MVP) | reverse-charge invoices; recapitulative statement as a list | REQUIREMENTS_AT.md 3.5 |
| Invoices to federal agencies | phase 2 | REQUIREMENTS_AT.md 10.7 |
| Germany | interface spike during the MVP, full module after Austria | ROADMAP.md |
| Gamification | inbox zero, streak, period ring; no points or leaderboards | VISION.md |
| Benchmark data | the owner's own receipts, evaluated **locally only** and **never stored in the repository**; dummy receipts derived from them form the shareable set | AI.md 6.2, 6.3 |
| Tax advisor review | the owner shows the work to his tax advisor once there is something to show | ROADMAP.md, exit criterion 5 |
| Name check | trademark search for "MARIE" before publication | |
| Deployment targets | x86-64 Linux (Proxmox, TrueNAS) and macOS on Apple silicon, equally supported | ARCHITECTURE.md 7 |
| First user's VAT rate | artist rules do not apply; 20 % | REQUIREMENTS_AT.md 3.1 |

The first user's facts are in
[REQUIREMENTS_AT.md, section 0a](REQUIREMENTS_AT.md#0a-profile-of-the-first-user).

## 2. Still to decide

| # | Question | Why it matters | Planning's view | Priority |
|---|---|---|---|---|
| Q1 | **FinanzOnline producer ID without a company.** The web service asks for the software producer's VAT ID; the project is run by a private person | Blocks web-service submission (phase 2), not the MVP's file export | Ask the BMF what an open-source project should enter; otherwise each user enters their own | C |
| Q3 | **Business model of a later hosted offer** | Needs a legal entity; influences nothing in the MVP | Everything open; hosting is the paid service | C |
| Q4 | **Benchmark targets**: the precision at which automation is measured, and which commercial services are compared | Defines the "best on the market" claim | Set after the first baseline run | C |
| Q5 | **Push notifications for self-hosted servers** | Needed once native apps exist; web push and e-mail cover the MVP | Short investigation before the native apps | C |

## 3. Still to find out

### People

| # | Question | Priority |
|---|---|---|
| P3 | Which phone is used for PWA capture testing? | C |
| P4 | Answered 2026-12-04: the Sparkasse asks EUR 99 for activation and EUR 34 per month for EBICS; the owner declined ([ADR-0031](adr/0031-no-ebics-file-import-is-the-bank-connection.md)) | – |
| P5 | Does Erste Connect deliver a savings account of a business customer, and does each account cost EUR 15 per month? Not answered on the developer portal (read 2026-12-26). The bank is not asked (2026-12-26): the first test in production shows it ([ADR-0077](adr/0077-erste-connect-as-a-second-bank-fetch.md)) | – |

### For the tax advisor

Full list: [REQUIREMENTS_AT.md, section 12](REQUIREMENTS_AT.md#12-consolidated-list-of-unverified-points).
The ones that affect design or defaults:

| # | Question |
|---|---|
| T1 | Confirm the income type that follows from "not an artist" (planning assumes commercial income) |
| T2 | Confirm MARIE's switch logic at the Kleinunternehmer threshold (VAT guidelines Rz 995–996) |
| T3 | Does MARIE's storage meet the conditions for not keeping paper invoices (Rz 1566), also when self-hosted; what applies to receipts that are not invoices |
| T4 | Does recording occasional cash payments in MARIE touch the cash-register rules. Decree BMF-AV Nr. 175/2026, section 3.1.3.3: invoicing programs that record cash sales must meet § 131b BAO and issue receipts (§ 132a BAO) **[L]**; "MARIE is not a cash register" is no safe harbour by itself. Tax advisor: Q-36 in `docs/TAX_ADVISOR_QUESTIONS.md` |
| T5 | Invoice-number gaps |
| T6 | Complete mapping of categories to E 1a lines and of tax codes to U 30 lines, including the lines for EU services and the recapitulative statement |
| T7 | Recapitulative statement: periods and deadlines |
| T8 | A hybrid e-invoice (PDF with embedded XML) whose picture and data disagree: which of them is the invoice under Austrian law. MARIE proposes the values of the XML and shows the picture ([ADR-0029](adr/0029-structured-e-invoices-as-receipts.md)) |

### By testing (Phase 0 spikes)

| # | Question |
|---|---|
| X1 | Dropped 2026-12-04 with EBICS ([ADR-0031](adr/0031-no-ebics-file-import-is-the-bank-connection.md)). Instead: a real camt.053 statement of the Sparkasse through the import (the parser read one, version .02) |
| X2 | FinanzOnline: test transmission of a UVA file; encoding; period encoding |
| X3 | MCP: Claude Code against revision 2026-07-28 with OAuth; which MCP-capable client to use for agents on Ollama-served models |
| X4 | PDF/A-3 hybrid invoice generation that passes validation in the TypeScript stack |
| X5 | sevdesk API export completeness for the Austrian account (original files, categories, payments) |
| X6 | Local models on both deployment targets: quality on German receipts, speed, memory |
| X7 | Licence terms of candidate models and libraries not yet read (AI.md, section 8) |
| X8 | Deployment on Proxmox, TrueNAS and macOS on Apple silicon from the same Compose setup |

## 4. Known research gaps

Collected in [AI.md, section 8](AI.md#8-unverified-and-open-points) and
[REQUIREMENTS_AT.md, section 12](REQUIREMENTS_AT.md#12-consolidated-list-of-unverified-points).
The most consequential ones:

- No official Austrian source on EBICS parameters could be retrieved (no
  longer needed, ADR-0031).
- No official statement on a domestic e-invoicing mandate in Austria was
  found; this is absence of evidence.
- Forms for 2026 (E 1a, E 1a-K) were not yet published on the research date.
- The official label table of form U 30 is incomplete in our notes.
- Requirements and accepted formats for invoices to federal agencies are not
  researched (needed for phase 2).
- Competitor overview is incomplete.
