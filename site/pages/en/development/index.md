# Development

MARIE is free software under the [EUPL-1.2](https://github.com/makerwolf/marie/blob/main/LICENSE). The source is
on [GitHub](https://github.com/makerwolf/marie). The pages here are the documents of the repository, shown as
they are kept there.

> **Status: alpha.** Built and checked with test data. Nothing was reviewed by a tax advisor.

## The documents

| Document | Content |
|---|---|
| [Vision](vision.md) | who MARIE is for, its principles, what success looks like |
| [Architecture](architecture.md) | structure, country modules, technology |
| [Data model](data-model.md) | the data model |
| [Architecture decisions](adr/index.md) | one record per decision: why something is built the way it is |
| [Roadmap](roadmap.md) | what is built, what is open, later phases |
| [Deployment](deployment.md) | running MARIE with Docker, backup and restore |
| [Contributing](contributing.md) | rules for contributions, versions and releases |
| [Command reference](/handbuch/befehle/) | every command with scope, risk, input and output (generated; the frame is German, the descriptions are English) |

Kept on GitHub only: the notes per slice with their known limits
([spikes](https://github.com/makerwolf/marie/tree/main/docs/spikes)), the legal and functional
[requirements for Austria](https://github.com/makerwolf/marie/blob/main/docs/REQUIREMENTS_AT.md) with their
sources, and [AI, agents and receipt recognition](https://github.com/makerwolf/marie/blob/main/docs/AI.md).

## A first run

Node.js 24, pnpm (through Corepack) and Docker for the development database.

```bash
git clone https://github.com/makerwolf/marie.git
```

```bash
cd marie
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

`pnpm check` builds every package, runs the unit tests and checks the repository: the generated API client and
command reference match the command list, the handbook links hold, the core knows no country, no documents or
images lie outside the folders for test data, and every dependency has a licence that can be combined with the
EUPL-1.2. The other commands (database, end-to-end tests, server) are in the
[README](https://github.com/makerwolf/marie/blob/main/README.en.md).

## Where help is wanted

- **A second country module.** Germany and Switzerland come next; they will show whether the interface of the
  country modules holds.
- **Faults and limits.** The [issues](https://github.com/makerwolf/marie/issues) and the sections "Grenzen" of the
  handbook name what is known not to work.
- **Real formats.** Statements of other banks and e-invoices of real suppliers, always as made-up or cleaned
  examples.
- **People who know tax law**, with sources. The open questions are collected in
  [TAX_ADVISOR_QUESTIONS.md](https://github.com/makerwolf/marie/blob/main/docs/TAX_ADVISOR_QUESTIONS.md).

## This website

The website is built from the repository: the handbook from `docs/handbuch`, these documents from `docs/`, the
pages in between from `site/pages`. See
[site/README.md](https://github.com/makerwolf/marie/blob/main/site/README.md).
