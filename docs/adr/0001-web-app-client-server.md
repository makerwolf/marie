# ADR-0001: Server-based web app

- Status: Accepted
- Date: 2026-11-24
- Decided by: project owner

## Context

MARIE needs several things that only work with an always-on process: a mail
inbox for receipts, scheduled bank retrieval, background document processing,
and an MCP endpoint that agents can reach while the user's laptop is closed.
The options considered were a classic client-server web app, a local-first app
with sync, a desktop app, and a hybrid with one core in several shells.

## Decision

MARIE is a client-server web application. The server owns the data and all
domain logic. Clients (browser, PWA, native mobile apps, MCP clients) talk to
it over HTTP.

## Consequences

- One source of truth; no sync or conflict resolution in the domain model.
- Mail intake, bank retrieval, the document pipeline and MCP run server-side
  without extra infrastructure on the client.
- The app needs a reachable server and a network connection. Offline work is
  limited to what clients queue themselves (the mobile capture queue, see
  ADR-0004).
- Self-hosters must run and back up a server; this must be a single documented
  `docker compose up`.

## Alternatives considered

- **Local-first with sync:** best data ownership and speed, but sync,
  mail intake and agent access become hard problems that do not serve the
  first user.
- **Desktop app:** no server needed, but phone capture, mail intake and
  multi-device use need add-on solutions.
- **Hybrid (one core, several shells):** most flexible, at the price of build
  and release effort and a narrower stack choice.
