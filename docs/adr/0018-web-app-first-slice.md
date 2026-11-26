# ADR-0018: Web app, HTTP API and human sign-in: shape of the first slice

- Status: Proposed
- Date: 2026-11-26
- Decided by: pending (project owner)

## Context

Everything built so far is reachable only through commands: by agents over
MCP, and by a human through a loopback stand-in with `curl`
([spike 0013](../spikes/0013-dev-server-notes.md)). There is no sign-in, no
upload from a browser, no review screen. [ADR-0001](0001-web-app-client-server.md)
and [ADR-0004](0004-target-platforms.md) fix a server-based web app with a PWA;
[ADR-0015](0015-tech-stack.md) fixes TypeScript with a React-class frontend;
[ADR-0011](0011-one-command-layer-for-ui-and-mcp.md) requires that the UI uses
the same commands as agents. What is open is the concrete shape. The library
names below are candidates; versions and licences are checked when the slice
is built.

## Decision (proposed)

### 1. HTTP API generated from the command registry

- `POST /api/commands/{name}` for every registered command, with the same
  validation, scopes, confirmation gate and audit as MCP. No hand-written
  endpoints for business logic.
- Two endpoints that are not commands, because they carry bytes: an upload
  (multipart, streamed, same sniffing and limits as `receipt.capture`) and a
  download of a stored file. Both run through the same authorization; every
  download is written to an **access log** (who, when, which file, which
  channel). The same log then covers `receipt.get_file` for agents, which
  closes the gap noted in [spike 0016](../spikes/0016-receipts-files-notes.md).
- The web app is served by the same process and origin as the API. No CORS.

### 2. Human sign-in

- First slice: **password plus a second factor (TOTP)**; the second factor is
  mandatory. Passkeys follow in the next slice as the preferred method.
  Reason for the order: passkeys need HTTPS or localhost, and a self-hoster's
  first start must work before a certificate exists.
- Passwords are stored with a memory-hard hash; sign-in is rate-limited per
  account and per address; recovery codes are shown once.
- Server-side sessions in PostgreSQL, an `HttpOnly`, `SameSite=Strict` cookie,
  idle and absolute lifetime, a list of sessions the user can end.
- Every state-changing request is checked for same origin
  (`Sec-Fetch-Site` / `Origin`) and carries a custom header; the lesson of
  the form-post bug found with a real browser applies
  ([spike 0013](../spikes/0013-dev-server-notes.md)).
- The user table gets a login lookup that does not depend on the
  organization (open since [spike 0010](../spikes/0010-persistence-notes.md)).
- The authorization server for agents uses this sign-in instead of the
  development user; grants and refresh tokens are stored (`agent_grant`),
  so an agent stays connected across restarts and the user can revoke it.
- The development stand-in (`/dev/approve`) is removed once approvals exist
  in the UI.

### 3. Frontend

- A single-page app in TypeScript with React, built with Vite, in its own
  workspace package; installable as a PWA.
- A typed client generated from the command registry (names, input and
  output types); forms are built from the same schemas the server validates
  with.
- Client-side router and a server-state cache (candidates: TanStack Router
  and TanStack Query). ICU messages (candidate: FormatJS) with `de-AT` and
  `en` complete from the first screen.
- Own design: plain CSS with design tokens and accessible headless
  primitives; no component kit that dictates the look. Keyboard first, with
  a command palette.
- The interface is MARIE's own in layout and flow. It follows no existing
  product; where another product solves something well, MARIE solves the
  problem, not copies the screen.

### 4. Screens of the first slice

1. Sign-in, second factor, first-run setup (organization, tax profile, chart
   template) — replacing the development bootstrap.
2. Receipt inbox: upload by button and drag and drop, list by status.
3. Review: the document fitted to height beside the fields; amounts entered
   as printed, one line per tax rate with a gross/net switch, tax rate and
   tax as a linked pair, totals as text — the block designed for the
   benchmark review tool ([spike 0008](../spikes/0008-bench-review.md));
   then "book" with payment date and account.
4. Approvals: what an agent asked for, with the preview, approve or decline.
5. Journal: entries with their lines, reversal.
6. VAT return: figures per period, drill-down to entries and receipts,
   prepare, export, mark as submitted, start a correction.

Not in this slice: invoices and estimates, bank, dashboard, contacts,
settings beyond the above, camera capture, the imported years' viewer.

### 5. Tests

Component tests for the review form and its arithmetic; end-to-end tests in
a real browser against the server with PostgreSQL for sign-in, upload,
review, booking, approval and the VAT return. The browser binary for these
tests is a download that needs the owner's approval once.

## Consequences

- The slice is large: API adapter, sign-in, session and grant storage, and
  six screens. It is built in steps that each end in something usable:
  API and sign-in first, then inbox and review, then approvals and VAT.
- The command layer stays the only place for business rules; the UI can be
  replaced without touching them.
- A second factor from the first day means the first run needs an
  authenticator app.
- Storing grants changes the agent flow: an agent's access survives a
  restart and must be revocable in the UI (a small "connected agents" list
  belongs to the approvals screen).
- The repository layout sketched in ARCHITECTURE.md puts applications under
  `apps/`; today the server lives in `packages/server`. Moving it is
  cosmetic and is done together with adding the web package, or not at all.

## Alternatives considered

- **Server-rendered pages with little client code:** less to build; weak for
  the review screen (document viewer beside a live form) and for offline
  capture later.
- **Passkeys only:** best security and comfort; cannot work on a first start
  without HTTPS, and needs a recovery path anyway.
- **Reuse the OAuth server's login pages for humans:** one login
  implementation; ties the human session to a library built for another
  purpose and keeps sessions in memory unless its storage is replaced too.
- **A component library with its own design:** faster first screens; the
  product would look like every other tool built with it.
- **Hand-written REST endpoints:** conventional; a second place for
  validation and permissions, which ADR-0011 rules out.

## Questions for the owner

1. Password plus TOTP first and passkeys second, or wait for passkeys?
2. Is the list of six screens the right first slice, or should invoices come
   before the VAT screens?
3. May the end-to-end tests download a browser binary?
