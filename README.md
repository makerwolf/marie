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

> **Status: early foundations.** There is no usable application yet. The
> repository contains the planning documents and the first skeleton of the
> core. Nothing here has been reviewed by a tax advisor. Do not use it for
> real bookkeeping.

## Documentation

| Document | Content |
|---|---|
| [docs/VISION.md](docs/VISION.md) | vision, target group, principles |
| [docs/REQUIREMENTS_AT.md](docs/REQUIREMENTS_AT.md) | Austrian legal and functional requirements, with sources |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | architecture, country modules, tech stack |
| [docs/DATA_MODEL.md](docs/DATA_MODEL.md) | data model |
| [docs/AI.md](docs/AI.md) | MCP server, receipt pipeline, AI providers, benchmark |
| [docs/ROADMAP.md](docs/ROADMAP.md) | MVP and later phases |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | running MARIE with Docker on macOS or on Proxmox, backup and restore |
| [docs/OPEN_QUESTIONS.md](docs/OPEN_QUESTIONS.md) | decisions taken and questions still open |
| [docs/adr/](docs/adr/README.md) | architecture decision records |

## Repository layout

```
packages/
  country-api/   the interface every country module implements, and its conformance suite
  core/          country-neutral core: command layer, audit log, money
  country-at/    country module for Austria (first slice)
scripts/         repository checks
docs/            planning documents and decision records
```

## Development

Requirements: Node.js 24 and pnpm (through Corepack).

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

`pnpm check` builds all packages, runs the tests and three repository checks:

- **boundaries**: the core imports no country module and contains no
  country-specific vocabulary;
- **files**: no documents or images outside the folders for dummy data.
  Real receipts and bank files never belong in this repository;
- **licences**: every dependency has a licence that can be combined with
  EUPL-1.2.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[European Union Public Licence, version 1.2](LICENSE) (EUPL-1.2).
